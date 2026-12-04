// LanguageModel mock for Vitest (moves to src/shared/testing in P1-a).
import type { LMSession, LMStatic } from '../ai';

export interface MockLMOptions {
  /** availability per call; default 'available' */
  availability?: (options?: LanguageModelCreateCoreOptions) => Availability | Promise<Availability>;
  /** response generator for prompt()/promptStreaming() */
  respond?: (
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions,
    createOptions?: LanguageModelCreateOptions,
  ) => string;
  /** throw from create() */
  createError?: Error;
}

export interface MockLM extends LMStatic {
  calls: {
    availability: number;
    create: LanguageModelCreateOptions[];
    prompts: LanguageModelPrompt[];
  };
}

export function createMockLM(opts: MockLMOptions = {}): MockLM {
  const calls: MockLM['calls'] = { availability: 0, create: [], prompts: [] };
  const respond = opts.respond ?? (() => 'ok');
  return {
    calls,
    async availability(options) {
      calls.availability += 1;
      return opts.availability ? opts.availability(options) : 'available';
    },
    async create(createOptions = {}) {
      calls.create.push(createOptions);
      if (opts.createError) throw opts.createError;
      const session: LMSession = {
        contextWindow: 4096,
        contextUsage: 10,
        async prompt(input, options) {
          calls.prompts.push(input);
          return respond(input, options, createOptions);
        },
        promptStreaming(input, options) {
          calls.prompts.push(input);
          const text = respond(input, options, createOptions);
          const mid = Math.ceil(text.length / 2);
          return new ReadableStream<string>({
            start(controller) {
              controller.enqueue(text.slice(0, mid));
              controller.enqueue(text.slice(mid));
              controller.close();
            },
          });
        },
        destroy() {},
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
