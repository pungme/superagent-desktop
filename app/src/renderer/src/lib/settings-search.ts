import {
  SECTIONS,
  SETTINGS,
  settingDef,
  sectionLabel,
  type SettingId,
  type SettingsSection
} from './settings-index'

/** The search in Settings: finds the settings themselves, and the pages (lib/settings-index.ts). */

export interface SearchHit {
  /** 'look.accent', or 'page:about' for a page. */
  key: string
  section: SettingsSection
  /** The setting to land on; none for a page. */
  setting?: SettingId
  title: string
  desc: string
  /** "General · Look", or "Page". */
  place: string
}

/** What this Mac has: settings that do not exist here are not found. */
export interface SearchHas {
  control: boolean
  mac: boolean
  lid: boolean
}

/** Words of a question that say nothing about which setting ("how do I turn off the sounds"). */
const FILLER = new Set(
  'a an and are be can do does for from how i in is it its me my of off on or set setting settings the this to turn what when where with you your'.split(
    ' '
  )
)

/** Lower case, accents and curly quotes gone, one-to-one per character so positions still fit. */
function flat(s: string): string {
  let out = ''
  for (const c of s) {
    const d = c
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
    out += d.length === c.length ? d : c
  }
  return out.replace(/[’‘]/g, "'")
}

/** The words of a text with where each starts. "Wi-Fi" is also "wifi", so both spellings are found. */
function wordsOf(text: string): { w: string; at: number; end: number }[] {
  const out: { w: string; at: number; end: number }[] = []
  for (const m of flat(text).matchAll(/[\p{L}\p{N}]+(?:[-'.][\p{L}\p{N}]+)*/gu)) {
    const whole = m[0]
    if (/[-'.]/.test(whole)) {
      out.push({ w: whole.replace(/[-'.]/g, ''), at: m.index, end: m.index + whole.length })
      for (const p of whole.matchAll(/[\p{L}\p{N}]+/gu))
        out.push({ w: p[0], at: m.index + p.index, end: m.index + p.index + p[0].length })
    } else out.push({ w: whole, at: m.index, end: m.index + whole.length })
  }
  return out
}

function queryWords(query: string): string[] {
  const all = flat(query)
    .split(/[^\p{L}\p{N}'.-]+/u)
    .map((w) => w.replace(/[-'.]/g, ''))
    .filter(Boolean)
  const telling = all.filter((w) => !FILLER.has(w))
  return telling.length ? telling : all
}

/** "sounds" also looks for "sound", "closing" for "clos": what is left still starts a word. */
function stem(w: string): string {
  if (w.length >= 6 && w.endsWith('ing')) return w.slice(0, -3)
  if (w.length >= 5 && /(ies|ied)$/.test(w)) return w.slice(0, -3)
  if (w.length >= 5 && /(es|ed)$/.test(w)) return w.slice(0, -2)
  if (w.length >= 4 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1)
  return w
}

/** One letter wrong, missing, extra or swapped with its neighbour. */
function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const ra = a.slice(i)
  const rb = b.slice(i)
  if (ra.length === rb.length)
    return (
      ra.slice(1) === rb.slice(1) ||
      (ra.length > 1 && ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2))
    )
  return ra.length > rb.length ? ra.slice(1) === rb : rb.slice(1) === ra
}

type Match = 0 | 1 | 2 | 3
/** 3 the whole word, 2 its beginning, 1 the same word in another form or (loose) one letter off. */
function matches(q: string, w: string, loose: boolean): Match {
  if (w === q) return 3
  if (w.startsWith(q)) return 2
  const s = stem(q)
  if (s !== q && s.length >= 3 && w.startsWith(s) && w.length <= q.length + 3) return 1
  if (!loose || q.length < 4 || q[0] !== w[0]) return 0
  // A typo in a word still being typed counts too: compare with the word's beginning.
  return near(q, w) || (w.length > q.length && q.length >= 5 && near(q, w.slice(0, q.length)))
    ? 1
    : 0
}

interface Doc {
  hit: SearchHit
  order: number
  only?: 'control' | 'control-mac' | 'lid'
  /** Each field's words and how much a match in it says. */
  fields: { words: string[]; weight: number }[]
  title: string
}

const plain = (s: string): string[] => wordsOf(s).map((x) => x.w)

const DOCS: Doc[] = [
  ...(Object.keys(SETTINGS) as SettingId[]).map((id, i): Doc => {
    const d = settingDef(id)
    const page = sectionLabel(d.section)
    const group = d.group && d.group !== d.title ? d.group : ''
    return {
      hit: {
        key: id,
        section: d.section,
        setting: id,
        title: d.title,
        desc: d.desc,
        place: group ? `${page} · ${group}` : page
      },
      order: i,
      only: d.only,
      title: flat(d.title),
      fields: [
        { words: plain(d.title), weight: 10 },
        { words: plain(d.aka ?? ''), weight: 10 },
        { words: plain(d.words), weight: 5 },
        { words: plain(group), weight: 4 },
        { words: plain(d.desc), weight: 3 },
        { words: plain(page), weight: 2 }
      ]
    }
  }),
  ...SECTIONS.map((s, i): Doc => ({
    hit: { key: `page:${s.id}`, section: s.id, title: s.label, desc: s.blurb, place: 'Page' },
    order: 1000 + i,
    title: flat(s.label),
    fields: [
      { words: plain(s.label), weight: 12 },
      { words: plain(s.aka ?? ''), weight: 12 },
      { words: plain(s.keywords), weight: 2 }
    ]
  }))
]

function score(doc: Doc, words: string[], phrase: string, loose: boolean): number {
  let total = 0
  for (const q of words) {
    let best = 0
    for (const f of doc.fields)
      for (const w of f.words) {
        const m = matches(q, w, loose)
        if (m) best = Math.max(best, f.weight * (1 + m / 10))
      }
    if (!best) return 0
    total += best
  }
  total /= words.length
  if (doc.title === phrase) total += 6
  else if (doc.title.startsWith(phrase)) total += 3
  else if (phrase.includes(' ') && doc.title.includes(phrase)) total += 2
  return total
}

export function searchSettings(
  query: string,
  has: SearchHas = { control: true, mac: true, lid: true }
): SearchHit[] {
  const words = queryWords(query)
  if (!words.length) return []
  const phrase = flat(query).trim().replace(/\s+/g, ' ')
  const here = DOCS.filter(
    (d) =>
      !d.only || (d.only === 'lid' ? has.lid : has.control && (d.only === 'control' || has.mac))
  )
  const run = (loose: boolean): SearchHit[] => {
    const found = here.map((d) => ({ d, n: score(d, words, phrase, loose) })).filter((x) => x.n > 0)
    // A page found only by its other words adds nothing beside a setting on it that was found.
    const pages = new Set(found.filter((x) => x.d.hit.setting).map((x) => x.d.hit.section))
    return found
      .filter((x) => x.d.hit.setting || x.n >= 10 || !pages.has(x.d.hit.section))
      .sort((a, b) => b.n - a.n || a.d.order - b.d.order)
      .map((x) => x.d.hit)
  }
  const exact = run(false)
  // Only when nothing fits as typed: one letter off is forgiven.
  return exact.length ? exact : run(true)
}

/** A text cut into pieces, the ones the search matched marked. */
export function markMatches(text: string, query: string): { text: string; hit: boolean }[] {
  const ranges: [number, number][] = []
  const qs = queryWords(query)
  for (const { w, at, end } of wordsOf(text)) {
    let len = 0
    for (const q of qs) {
      const m = matches(q, w, false)
      if (!m) continue
      // A joined word ("wifi" for "Wi-Fi") is marked whole: its letters do not line up with the text.
      const joined = end - at !== w.length
      len = Math.max(len, m === 2 && !joined ? q.length : end - at)
    }
    if (len) ranges.push([at, at + len])
  }
  ranges.sort((a, b) => a[0] - b[0])
  const out: { text: string; hit: boolean }[] = []
  let pos = 0
  for (const [from, to] of ranges) {
    if (to <= pos) continue
    const start = Math.max(from, pos)
    if (start > pos) out.push({ text: text.slice(pos, start), hit: false })
    out.push({ text: text.slice(start, to), hit: true })
    pos = to
  }
  if (pos < text.length) out.push({ text: text.slice(pos), hit: false })
  return out
}

/** The one line a result shows: the sentence that matched, else the first. */
export function matchingLine(desc: string, query: string): string {
  const sentences = desc.split(/(?<=[.!?])\s+/)
  const hit = sentences.find((s) => markMatches(s, query).some((p) => p.hit))
  return (hit ?? sentences[0]).trim()
}

/** The results list and each result in it, for the box to point at (aria-activedescendant). */
export const RESULTS_ID = 'settings-results'
export const resultId = (key: string): string => `settings-result-${key.replace(/\W/g, '-')}`
