/** What a scroll looked like, judged from where every row was after each frame. Pure: _scroll-judge.test.ts. */

export type Span = [top: number, bottom: number]

export type ScrollFrame = {
  t: number
  /** What the page heard the wheel ask for since the frame before, px. */
  wheel: number
  top: number
  /** scrollHeight and clientHeight. */
  height: number
  view: number
  /** Where the list of messages says it is, against the view's top; null: no list on the page. */
  list: Span | null
  /** What else the scroller holds (a header, a "Working" line), against the view's top. */
  other: Span[]
  /** row → [top against the view, height]. A row is its element: indexes shift when history arrives. */
  rows: Record<string, [number, number]>
}

/** Room between two rows, or a margin, is not a hole. */
const HOLE = 40
/** The empty room a chat may have before its first and after its last line. */
const EDGE = 160

/**
 * Pixels of the view with nothing in them that should have something: inside the list every hole over 40 px,
 * the one after the last drawn row and a list with no row at all included; outside it what is more than the
 * room a chat has at its two ends.
 */
export function blankOf(f: Pick<ScrollFrame, 'view' | 'list' | 'other' | 'rows'>): number {
  const drawn: Span[] = [...Object.values(f.rows).map(([t, h]): Span => [t, t + h]), ...f.other]
  const uncovered = (from: number, to: number, allowed: number): number => {
    const a = Math.max(0, from)
    const b = Math.min(f.view, to)
    let at = a
    let sum = 0
    for (const [s, e] of drawn.filter(([s, e]) => e > a && s < b).sort((x, y) => x[0] - y[0])) {
      if (s - at > allowed) sum += s - at
      at = Math.max(at, e)
    }
    if (b - at > allowed) sum += b - at
    return sum
  }
  if (!f.list) return Math.round(uncovered(0, f.view, EDGE))
  const [from, to] = f.list
  return Math.round(uncovered(-Infinity, from, EDGE) + uncovered(from, to, HOLE) + uncovered(to, Infinity, EDGE))
}

/** A wheel step not drawn after this many frames AND this long was not drawn at all (the end of the list). */
const LATE_FRAMES = 4
const LATE_MS = 120
/** The compositor may draw a step this many frames before the page hears of it. */
const EARLY_FRAMES = 2

export type ScrollJump = {
  t: number
  /** How far the text went in this frame, and what of it no wheel step explains. */
  text: number
  wrong: number
  top: number
  grew: string
}

export type ScrollVerdict = {
  frames: number
  /** Gaps between frames over 1.5 times the usual one, in ms the longest. */
  late: number
  maxGap: number
  asked: number
  moved: number
  wrong: number
  jumps: ScrollJump[]
  /** Frames in which rows both in view went different ways, by how much at most. */
  apart: number
  maxApart: number
  /** Frames that share no row with the one before them. */
  lost: number
  blank: number
  maxBlank: number
  /** The longest a wheel step waited to be drawn, ms. */
  wait: number
  /** Wheel px never drawn (the list was at its end). */
  undrawn: number
}

/**
 * Every wheel step is used once: a movement takes from the steps heard before it and not drawn yet, or from
 * one the page hears of in the next two frames. What is left over is a jump. (It used to be allowed whatever
 * the wheel asked for in the eleven frames around it, again in each: 300 px too much passed unseen.)
 */
export function judgeScroll(f: ScrollFrame[]): ScrollVerdict {
  const owed = f.map((x) => x.wheel)
  const jumps: ScrollJump[] = []
  const v: ScrollVerdict = { frames: f.length, late: 0, maxGap: 0, asked: 0, moved: 0, wrong: 0, jumps, apart: 0, maxApart: 0, lost: 0, blank: 0, maxBlank: 0, wait: 0, undrawn: 0 }
  const gaps = f.slice(1).map((b, i) => b.t - f[i].t)
  const usual = Math.max(4, [...gaps].sort((a, b) => a - b)[gaps.length >> 1] ?? 16.7)
  v.late = gaps.filter((g) => g > usual * 1.5).length
  v.maxGap = Math.round(Math.max(0, ...gaps) * 10) / 10
  for (const x of f) {
    v.asked += x.wheel
    const hole = blankOf(x)
    if (hole > 0) v.blank++
    v.maxBlank = Math.max(v.maxBlank, hole)
  }
  let last = 0
  for (let i = 1; i < f.length; i++) {
    const b = f[i]
    // A frame with no row at all is a blank one, counted above; the next is held against the last with any.
    if (!Object.keys(b.rows).length) continue
    const a = f[last]
    last = i
    if (!Object.keys(a.rows).length) continue
    const seen: { text: number; inView: number; grew: boolean }[] = []
    const grew: string[] = []
    for (const [k, [top, h]] of Object.entries(a.rows)) {
      const now = b.rows[k]
      if (!now) continue
      // Changed height: the edge that moved less is the one the words in view hang on.
      const [up, end] = [top - now[0], top + h - now[0] - now[1]]
      const grown = Math.abs(now[1] - h) > 1
      if (grown) grew.push(`${k}@${Math.round(top)}:${h}→${now[1]}`)
      const visible = (t: number, hh: number, view: number): number => Math.min(t + hh, view) - Math.max(t, 0)
      seen.push({ text: Math.abs(end) < Math.abs(up) ? end : up, grew: grown, inView: Math.max(visible(top, h, a.view), visible(now[0], now[1], b.view)) })
    }
    // Rows in view first; the ones drawn beyond it still say how far a long way was.
    const best = seen.sort((x, y) => y.inView - x.inView)[0]
    const steps = (dir: number, need: number): number => {
      let left = need
      for (let j = 0; j < Math.min(f.length, i + EARLY_FRAMES + 1) && left > 0.5; j++) {
        if (Math.sign(owed[j]) !== dir) continue
        const take = Math.min(left, Math.abs(owed[j]))
        owed[j] -= dir * take
        left -= take
        v.wait = Math.max(v.wait, Math.round(b.t - f[j].t))
      }
      return left
    }
    if (!best) {
      // Nothing in common: at least a view's worth and the rows drawn around it.
      v.lost++
      const left = steps(Math.sign(b.top - a.top) || 1, b.view)
      if (left > 1) jumps.push({ t: Math.round(b.t - f[0].t), text: NaN, wrong: Math.round(left), top: Math.round(b.top), grew: 'no row in common' })
      v.wrong = Math.max(v.wrong, Math.round(left))
    } else {
      const text = best.text
      v.moved += text
      let left = Math.abs(text) > 0.5 ? steps(Math.sign(text), Math.abs(text)) : 0
      // Held at the end of the list: it goes with what is written, or taken away, there. No further.
      const before = a.height - a.view - a.top
      const after = b.height - b.view - b.top
      if (after <= 2 && before < 80)
        left = Math.max(0, left - Math.max(0, before) - Math.max(0, (b.height - a.height) * Math.sign(text)))
      if (left > 1.5) {
        v.wrong = Math.max(v.wrong, Math.round(left))
        jumps.push({ t: Math.round(b.t - f[0].t), text: Math.round(text), wrong: Math.round(left), top: Math.round(b.top), grew: grew.join(' ') })
      }
      const both = seen.filter((x) => x.inView > 8).map((x) => x.text)
      const apart = Math.round(Math.max(...both, -Infinity) - Math.min(...both, Infinity))
      if (apart > 2) {
        v.apart++
        v.maxApart = Math.max(v.maxApart, apart)
      }
    }
    for (let j = 0; j < i; j++)
      if (owed[j] && i - j > LATE_FRAMES && b.t - f[j].t > LATE_MS) {
        v.undrawn += Math.abs(owed[j])
        owed[j] = 0
      }
  }
  v.moved = Math.round(v.moved)
  v.undrawn = Math.round(v.undrawn)
  return v
}
