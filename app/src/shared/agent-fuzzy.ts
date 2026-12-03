/**
 * Fuzzy words for the agents search (2026-12-03, the person on "Search agents, #142 or WD-299":
 * "is search here good? fuzzy?" … "Make it fuzzy"). Used by `agentMatch` / `orderAgents` (the
 * Conductor's list), ⌘K (`palette-conductor.ts`) and, ported line for line, the phone
 * (iOS `AgentFuzzy.swift`); both run `fixtures/agent-search.json`.
 *
 * - Every query word must match somewhere, in any order, as the start of a word ("login fix" finds
 *   "Fix login", "stat ic" finds "Statistics: project icons"). A word of 3+ letters may also sit
 *   inside a word ("payment" in "Downpayment"), ranked lower.
 * - Typos: one edit (insert, delete, change, swap two neighbours) from 4 letters, two from 8, at the
 *   start of a word whose first letter is right ("statstics", "fuzy"). Never inside a word, and
 *   never in a word with a digit ("beta94" is not "beta.93").
 * - Separators do not count: letters and digits only, so "cmdk" finds "Cmd-K", "beta94" "beta.94";
 *   case does not either ("ipad", "iPad"). A word starts after a separator, at a capital after a
 *   small letter (iPad → i|Pad) and where letters and digits meet (beta94 → beta|94).
 * - Rank: the field (title 3, summary 2, branch 1) of the weakest word first, then start of a word
 *   over inside one, then fewer edits.
 */

/** A text ready to search: its letters and digits lower-cased, where each came from, word starts. */
export interface Prepared {
  /** Letters and digits only, lower case. */
  c: string
  /** For each letter of `c`, its first UTF-16 index in the original text and one past its end. */
  from: number[]
  to: number[]
  /** 1 where a word starts in `c`. */
  start: Uint8Array
}

const LETTER = /\p{L}/u
const DIGIT = /\p{N}/u
type Kind = 0 | 1 | 2 | 3 // other, lower, upper or uncased letter, digit

function kindOf(ch: string): Kind {
  if (DIGIT.test(ch)) return 3
  if (!LETTER.test(ch)) return 0
  const lo = ch.toLowerCase()
  const up = ch.toUpperCase()
  if (lo === up) return 2
  return ch === lo ? 1 : 2
}

const cache = new Map<string, Prepared>()

/** `text` prepared for searching; cached, since the same titles are searched on every key. */
export function prepare(text: string): Prepared {
  const hit = cache.get(text)
  if (hit) return hit
  let c = ''
  const from: number[] = []
  const to: number[] = []
  const starts: number[] = []
  let prev: Kind = 0
  let i = 0
  for (const ch of text) {
    const k = kindOf(ch)
    if (k) {
      const isStart =
        prev === 0 || (prev === 1 && k === 2) || (prev === 3) !== (k === 3)
      const lo = ch.toLowerCase()
      let first = true
      for (const l of lo) {
        if (!LETTER.test(l) && !DIGIT.test(l)) continue
        if (first && isStart) starts.push(c.length)
        first = false
        c += l
        from.push(i)
        to.push(i + ch.length)
      }
    }
    prev = k
    i += ch.length
  }
  const start = new Uint8Array(c.length)
  for (const s of starts) start[s] = 1
  const p: Prepared = { c, from, to, start }
  if (cache.size > 5000) cache.clear()
  cache.set(text, p)
  return p
}

/** The query's words: split on spaces, then letters and digits only, lower case. */
export function queryWords(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .map((w) => prepare(w).c)
    .filter(Boolean)
}

/** How a word was found: `pos` 2 = start of a word, 1 = inside one; `edits` typos; [s, e) in `c`. */
export interface WordHit {
  pos: 1 | 2
  edits: number
  s: number
  e: number
}

/**
 * Edits allowed for a query word: none under 4 letters, one from 4, two from 8, and none for a word
 * with a digit in it ("beta94" is not a typo of "beta.93": a number is exact).
 */
export const typosFor = (w: string): number =>
  /\p{N}/u.test(w) ? 0 : w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0

/** Mid-word matches need this many letters (shorter ones only match a word's start). */
const MID_MIN = 3

/**
 * Fewest edits turning `w` into a prefix of `c` from `s` (insert, delete, change, swap two
 * neighbours), and where that prefix ends; null when it takes more than `k`.
 */
function prefixEdits(w: string, c: string, s: number, k: number): { d: number; end: number } | null {
  const m = w.length
  const n = Math.min(c.length - s, m + k)
  if (n <= 0) return null
  // Rows of the (optimal string alignment) distance table; columns 0..n of c from s.
  let prev2: number[] = []
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const row = new Array<number>(n + 1)
    row[0] = i
    let low = i
    for (let j = 1; j <= n; j++) {
      const cost = w[i - 1] === c[s + j - 1] ? 0 : 1
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && w[i - 1] === c[s + j - 2] && w[i - 2] === c[s + j - 1])
        v = Math.min(v, prev2[j - 2] + 1)
      row[j] = v
      if (v < low) low = v
    }
    if (low > k) return null
    prev2 = prev
    prev = row
  }
  let best = -1
  for (let j = 0; j <= n; j++) if (best < 0 || prev[j] < prev[best] || (prev[j] === prev[best] && Math.abs(j - m) < Math.abs(best - m))) best = j
  return prev[best] <= k ? { d: prev[best], end: s + best } : null
}

/** The best place `w` is found in `p`, or null: start of a word, then a typo at one, then inside. */
export function findWord(w: string, p: Prepared): WordHit | null {
  const { c, start } = p
  if (!w || !c) return null
  // Exact, at the start of a word.
  for (let s = c.indexOf(w); s >= 0; s = c.indexOf(w, s + 1))
    if (start[s]) return { pos: 2, edits: 0, s, e: s + w.length }
  const firstAt = c.indexOf(w)
  // A typo, at the start of a word whose first letter is right.
  const k = typosFor(w)
  if (k) {
    let best: WordHit | null = null
    for (let s = 0; s < c.length; s++) {
      if (!start[s] || c[s] !== w[0]) continue
      const r = prefixEdits(w, c, s, best ? best.edits - 1 : k)
      if (r && r.d > 0 && (!best || r.d < best.edits)) {
        best = { pos: 2, edits: r.d, s, e: r.end }
        if (r.d === 1) break
      }
    }
    if (best) return best
  }
  // Exact, inside a word.
  if (firstAt >= 0 && w.length >= MID_MIN) return { pos: 1, edits: 0, s: firstAt, e: firstAt + w.length }
  return null
}

/** The fields searched, strongest first: title, summary, branch. */
export type Fields = [title: string, summary?: string | null, branch?: string | null]

/**
 * How well the words find these fields: 0 = not all of them match; else a number where a higher
 * one ranks first (1111..3299): weakest field × 1000 + weakest position × 100 + (99 − 10 × edits
 * − the title's first match, capped).
 */
export function wordsScore(words: string[], fields: Fields): number {
  if (!words.length) return 0
  const prepared = fields.map((f) => (f ? prepare(f) : null))
  let minField = 3
  let minPos = 2
  let edits = 0
  let firstInTitle = 99
  for (const w of words) {
    let got: { f: number; h: WordHit } | null = null
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i]
      if (!p) continue
      const h = findWord(w, p)
      if (!h) continue
      const f = 3 - i
      if (
        !got ||
        f > got.f ||
        (f === got.f && (h.pos > got.h.pos || (h.pos === got.h.pos && h.edits < got.h.edits)))
      )
        got = { f, h }
      if (f === 3 && h.pos === 2 && h.edits === 0) break
    }
    if (!got) return 0
    minField = Math.min(minField, got.f)
    minPos = Math.min(minPos, got.h.pos)
    edits += got.h.edits
    if (got.f === 3) firstInTitle = Math.min(firstInTitle, got.h.s)
  }
  const tail = Math.max(1, 99 - edits * 10 - Math.min(firstInTitle, 40))
  return minField * 1000 + minPos * 100 + tail
}

/**
 * Where the words are in `text` (UTF-16 [start, end) ranges, merged, in order), to draw them in
 * the title. Only the letters and digits found, never the separators between them.
 */
export function matchRanges(text: string, query: string): [number, number][] {
  const words = queryWords(query)
  if (!words.length || !text) return []
  const p = prepare(text)
  const spans: [number, number][] = []
  for (const w of words) {
    const h = findWord(w, p)
    if (!h) continue
    for (let k = h.s; k < h.e; k++) spans.push([p.from[k], p.to[k]])
  }
  spans.sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const [s, e] of spans) {
    const last = out[out.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}
