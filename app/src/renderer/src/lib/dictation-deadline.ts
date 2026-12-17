/** Longest the "polishing" shimmer may last: the cleanup itself gives up after
 *  a few seconds, this only covers a call that never answers at all. */
export const POLISH_DEADLINE_MS = 10_000

/** `work`'s answer, or `fallback` if it has not come after `ms` (or it threw). */
export function withDeadline<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    work.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}
