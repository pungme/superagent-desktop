/**
 * Small pictures for the Files panel's rows. Asked only for rows on screen, two at a time (the
 * chat's own pictures are made in the same place and must not wait), the last few hundred kept.
 * Main answers a file it already scaled from its own cache, so asking again after a change is cheap.
 */
const KEEP = 300
const AT_ONCE = 2

type Load = (path: string) => Promise<string | null>

export function createThumbQueue(load: Load): {
  get: (path: string) => string | undefined
  /** Calls back with the picture, or null. Returns how to give up before its turn. */
  request: (path: string, done: (url: string | null) => void) => () => void
} {
  const kept = new Map<string, string>()
  const waiting: { path: string; done: (url: string | null) => void }[] = []
  let running = 0

  const next = (): void => {
    while (running < AT_ONCE) {
      // Newest first: what has just been scrolled to is what is looked at.
      const job = waiting.pop()
      if (!job) return
      running++
      void load(job.path)
        .catch(() => null)
        .then((url) => {
          running--
          kept.delete(job.path)
          if (url) kept.set(job.path, url)
          if (kept.size > KEEP) kept.delete(kept.keys().next().value!)
          job.done(url)
          next()
        })
    }
  }

  return {
    get: (path) => kept.get(path),
    request: (path, done) => {
      const job = { path, done }
      waiting.push(job)
      next()
      return () => {
        const i = waiting.indexOf(job)
        if (i >= 0) waiting.splice(i, 1)
      }
    }
  }
}

export const rowThumbs = createThumbQueue(
  async (path) => (await window.cove.filesThumb(path)) ?? null
)
