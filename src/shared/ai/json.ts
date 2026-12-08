// Result type for the small hand-written validators (design.md §5.2: no Ajv).

export interface Validation<T> {
  ok: boolean;
  value?: T;
  errors: string[];
}

/** Parses JSON safely. */
export function parseJson(text: string): Validation<unknown> {
  try {
    return { ok: true, value: JSON.parse(text), errors: [] };
  } catch (e) {
    return { ok: false, errors: [`invalid JSON: ${(e as Error).message}`] };
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const isString = (v: unknown): v is string => typeof v === 'string';
