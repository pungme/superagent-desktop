/** One look at the main process's live timers, file watchers and child processes. */
export interface ResourceSample {
  timers: number
  watchers: number
  children: number
}

/** Over this many of a kind at once is worth a look whatever the trend. */
export const LIMITS: ResourceSample = { timers: 200, watchers: 20, children: 40 }

/**
 * A warning when a count keeps growing (it rose in each of the last five looks, a minute apart) or is
 * past its limit; null when all is well. For development builds: a leak of timers or watchers is how
 * an app ends up busy while doing nothing.
 */
export function resourceGrowth(samples: ResourceSample[]): string | null {
  const last = samples[samples.length - 1]
  if (!last) return null
  for (const k of Object.keys(LIMITS) as (keyof ResourceSample)[]) {
    if (last[k] > LIMITS[k]) return `${last[k]} live ${k} in the main process (limit ${LIMITS[k]})`
    const tail = samples.slice(-6).map((s) => s[k])
    if (tail.length === 6 && tail.every((v, i) => i === 0 || v > tail[i - 1]))
      return `live ${k} keep growing: ${tail.join(' → ')} over five minutes`
  }
  return null
}
