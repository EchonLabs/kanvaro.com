/**
 * Small statistics helpers for the F12 estimate assistant.
 *
 * Percentiles use the nearest-rank method: the value at position
 * ceil(p × n) in the sorted list. It always returns a value that really
 * occurred, which keeps every suggestion explainable ("8 in 10 past tasks
 * took up to this long"). With 5, 6 and 8 hours it gives 6 for the median
 * and 8 for the 80th percentile, the example in the feature definition.
 */

/** Nearest-rank percentile of `values`, or `undefined` for an empty list. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (!(p > 0 && p <= 1)) {
    throw new RangeError(`percentile p must be in (0, 1], got ${p}`)
  }
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]
}

/** Median by the same nearest-rank rule, so it is always a real value. */
export function median(values: readonly number[]): number | undefined {
  return percentile(values, 0.5)
}
