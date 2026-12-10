// Test-only helpers for the core generation tests (imported from *.test.ts files only).

/** Small seeded PRNG so shuffles are reproducible in tests. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type SchemaKind = 'passage' | 'continuation' | 'questions' | 'answers' | 'unknown';

/** Which generation step a prompt belongs to, judged from its responseConstraint. */
export function schemaKind(options?: LanguageModelPromptOptions): SchemaKind {
  const props = (
    options?.responseConstraint as { properties?: Record<string, unknown> } | undefined
  )?.properties;
  if (!props) return 'unknown';
  if ('title' in props) return 'passage';
  if ('questions' in props) return 'questions';
  if ('answers' in props) return 'answers';
  if ('paragraphs' in props) return 'continuation';
  return 'unknown';
}
