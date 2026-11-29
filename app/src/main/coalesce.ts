/**
 * One run at a time per key, shared by everyone who asks meanwhile.
 *
 * The window asks for each project's worktrees on every `projects:changed`, and a burst of those
 * (agents cutting copies, turns ending) made 13 `git worktree list` runs a second on main
 * (2026-11-29). A caller never gets an answer from a run that started before it asked: whoever asks
 * while a run is going waits for ONE follow-up run, shared by all of them, so a worktree made just
 * before the ask is always in the answer.
 */
export function coalesce<T>(run: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const slots = new Map<string, { waiters: ((next: Promise<T>) => void)[] | null }>()
  const go = (key: string): Promise<T> => {
    const slot: { waiters: ((next: Promise<T>) => void)[] | null } = { waiters: null }
    slots.set(key, slot)
    const p = Promise.resolve().then(() => run(key))
    const after = (): void => {
      const waiting = slot.waiters
      if (!waiting) {
        slots.delete(key)
        return
      }
      const next = go(key)
      for (const w of waiting) w(next)
    }
    p.then(after, after)
    return p
  }
  return (key) => {
    const slot = slots.get(key)
    if (!slot) return go(key)
    return new Promise<T>((resolve, reject) => {
      ;(slot.waiters ??= []).push((next) => next.then(resolve, reject))
    })
  }
}
