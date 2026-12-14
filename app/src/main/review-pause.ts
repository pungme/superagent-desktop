import { randomUUID } from 'crypto'
import { clampPauseMs } from '../shared/computer-pause'

/**
 * The timed review pause: what is about to happen is put on screen with a
 * countdown. Cancel (or Stop, or ⌥Esc) means it does not happen; "Do now" or
 * the end of the countdown lets it. Nothing here posts an event: the caller
 * does the action only after `review` says 'go'.
 */

export type ReviewResult = 'go' | 'cancel' | 'stopped'

export interface PauseUi {
  /** Put the countdown up. */
  show(p: { id: string; what: string; ms: number }): void
  /** Take it down. */
  hide(id: string): void
}

interface Open {
  id: string
  done: (r: ReviewResult) => void
}

export function createPauseController(
  ui: PauseUi,
  timers: {
    setTimeout: (fn: () => void, ms: number) => unknown
    clearTimeout: (t: unknown) => void
  } = { setTimeout: (f, m) => setTimeout(f, m), clearTimeout: (t) => clearTimeout(t as never) }
): {
  review(what: string, ms: number): Promise<ReviewResult>
  answer(id: string, choice: 'cancel' | 'now'): boolean
  stopAll(): void
  openCount(): number
} {
  const open = new Map<string, Open>()
  return {
    review(what, ms) {
      const id = randomUUID()
      const len = clampPauseMs(ms)
      return new Promise<ReviewResult>((resolve) => {
        let timer: unknown = null
        const done = (r: ReviewResult): void => {
          if (!open.delete(id)) return
          if (timer) timers.clearTimeout(timer)
          ui.hide(id)
          resolve(r)
        }
        open.set(id, { id, done })
        ui.show({ id, what, ms: len })
        timer = timers.setTimeout(() => done('go'), len)
      })
    },
    answer(id, choice) {
      const o = open.get(id)
      if (!o) return false
      o.done(choice === 'now' ? 'go' : 'cancel')
      return true
    },
    stopAll() {
      for (const o of [...open.values()]) o.done('stopped')
    },
    openCount: () => open.size
  }
}
