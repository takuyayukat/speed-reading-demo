// LanguageModel mock for Vitest (design.md §5.3 shared/testing).
import type { LMSession, LMStatic } from '../ai/lm';

export interface MockLMOptions {
  /** availability per call; default 'available' */
  availability?: (options?: LanguageModelCreateCoreOptions) => Availability | Promise<Availability>;
  /**
   * Response for prompt()/promptStreaming(). May return a promise (e.g. one that never resolves,
   * to simulate a hang) or throw. The prompt's AbortSignal is honoured like Chrome does.
   */
  respond?: (
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions,
    createOptions?: LanguageModelCreateOptions,
  ) => string | Promise<string>;
  /** throw from create() */
  createError?: Error;
  /** chunks for promptStreaming(); default: the text split in two */
  chunk?: (text: string) => string[];
  /**
   * true: create() / prompt() / promptStreaming() ignore their AbortSignal (a call that keeps
   * running after the abort)
   */
  ignoreSignal?: boolean;
  /** `loaded` values (0..1) dispatched as downloadprogress events to create()'s monitor */
  downloadProgress?: number[];
}

export interface MockLM extends LMStatic {
  calls: {
    availability: number;
    create: LanguageModelCreateOptions[];
    prompts: LanguageModelPrompt[];
    destroy: number;
  };
}

/** Rejects with the signal's reason when it aborts (TimeoutError / AbortError). */
function withSignal<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function createMockLM(opts: MockLMOptions = {}): MockLM {
  const calls: MockLM['calls'] = { availability: 0, create: [], prompts: [], destroy: 0 };
  const respond = opts.respond ?? (() => 'ok');
  const promptSignal = (options?: LanguageModelPromptOptions) =>
    opts.ignoreSignal ? undefined : options?.signal;
  const chunk =
    opts.chunk ??
    ((text: string) => {
      const mid = Math.ceil(text.length / 2);
      return [text.slice(0, mid), text.slice(mid)];
    });
  return {
    calls,
    async availability(options) {
      calls.availability += 1;
      return opts.availability ? opts.availability(options) : 'available';
    },
    async create(createOptions = {}) {
      calls.create.push(createOptions);
      // like Chrome, create() rejects with the signal's reason once it aborts (unless ignoreSignal)
      const createSignal = opts.ignoreSignal ? undefined : createOptions.signal;
      createSignal?.throwIfAborted();
      if (createOptions.monitor) {
        const target = new EventTarget();
        createOptions.monitor(target as CreateMonitor);
        for (const loaded of opts.downloadProgress ?? []) {
          // Node has no ProgressEvent; an Event with `loaded` is enough for listeners
          target.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
          createSignal?.throwIfAborted();
        }
      }
      if (opts.createError) throw opts.createError;
      const session: LMSession = {
        contextWindow: 4096,
        contextUsage: 10,
        prompt(input, options) {
          calls.prompts.push(input);
          return withSignal(
            (async () => respond(input, options, createOptions))(),
            promptSignal(options),
          );
        },
        promptStreaming(input, options) {
          calls.prompts.push(input);
          const text = withSignal(
            (async () => respond(input, options, createOptions))(),
            promptSignal(options),
          );
          return new ReadableStream<string>({
            async start(controller) {
              try {
                for (const c of chunk(await text)) controller.enqueue(c);
                controller.close();
              } catch (e) {
                controller.error(e);
              }
            },
          });
        },
        destroy() {
          calls.destroy += 1;
        },
      };
      return session;
    },
  };
}

/** Returns the text of the last user message of a prompt. */
export function promptText(input: LanguageModelPrompt): string {
  if (typeof input === 'string') return input;
  const last = input[input.length - 1];
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  return last.content.map((c) => (typeof c.value === 'string' ? c.value : '')).join('');
}

/** Clock that advances by `step` ms per call. */
export function steppingClock(step = 10): () => number {
  let t = 0;
  return () => {
    t += step;
    return t;
  };
}
