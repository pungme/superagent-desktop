/**
 * The person taking the Mac back while an agent uses it. keywatch (a
 * listen-only helper) reports a person's Esc, other keys and mouse moves, one
 * per line; this decides what each means:
 *
 *   - Esc twice within DOUBLE_ESC_MS: stop everything (same as ⌥Esc).
 *   - Any key, an Esc, or a real mouse move WHILE an action is being carried
 *     out: halt it ("You took over"), nothing further is posted until the
 *     agent has looked at the screen again.
 *   - The same keys while nothing is being done are the person's own business.
 */

export const DOUBLE_ESC_MS = 500
/** Points of mouse travel, within MOUSE_WINDOW_MS, that count as a hand on the mouse. */
export const MOUSE_SLOP = 8
export const MOUSE_WINDOW_MS = 300

export type TakeoverVerdict = 'stop' | 'halt' | null

export function createTakeover(opts: { acting: () => boolean }): {
  feed(line: string, now: number): TakeoverVerdict
  reset(): void
} {
  let lastEsc = -Infinity
  let travel: { at: number; d: number }[] = []
  return {
    reset() {
      lastEsc = -Infinity
      travel = []
    },
    feed(line, now) {
      const text = line.trim()
      if (text === 'esc') {
        const twice = now - lastEsc <= DOUBLE_ESC_MS
        lastEsc = twice ? -Infinity : now
        if (twice) return 'stop'
        return opts.acting() ? 'halt' : null
      }
      if (text === 'key') return opts.acting() ? 'halt' : null
      const m = /^mouse (-?\d+) (-?\d+)$/.exec(text)
      if (m) {
        if (!opts.acting()) {
          travel = []
          return null
        }
        travel.push({ at: now, d: Math.abs(Number(m[1])) + Math.abs(Number(m[2])) })
        travel = travel.filter((t) => now - t.at <= MOUSE_WINDOW_MS)
        return travel.reduce((n, t) => n + t.d, 0) >= MOUSE_SLOP ? 'halt' : null
      }
      return null
    }
  }
}
