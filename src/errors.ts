/**
 * One place to turn an unknown thrown value into a sentence.
 *
 * Four modules had grown their own identical copy of this. That is harmless
 * until someone teaches one copy a new trick — unwrapping an `AggregateError`,
 * say — and the other three quietly keep printing `[object Object]`.
 */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
