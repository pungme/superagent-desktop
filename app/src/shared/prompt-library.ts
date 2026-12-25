/**
 * The prompt library: prompts a person keeps to use again and again, in every project. Not "Save
 * for later" (shared/saved-prompts.ts), which is a draft of one chat that is used once.
 *
 * Main owns the list (main/prompt-library.ts, one kv row per prompt), so a phone can later read and
 * change it over the same functions the window uses: every prompt has its own id and `updatedAt`.
 */

export interface LibraryPrompt {
  id: string
  name: string
  text: string
  createdAt: number
  updatedAt: number
  /** When it was last put into a message box. */
  usedAt?: number
  /** One of ours, not changed by the person yet ("Remove the examples" takes these away). */
  example?: true
}

/** What a save sends: with an id it changes that prompt, without one it makes a new one. */
export interface PromptInput {
  id?: string
  name: string
  text: string
}

/** `existed`: that text was in the library already; `prompt` is the one that holds it. */
export type SaveResult =
  | { ok: true; prompt: LibraryPrompt; list: LibraryPrompt[]; existed?: true }
  | { ok: false; error: string }

export const LIBRARY_PREFIX = 'promptLibrary.item:'
export const LIBRARY_SEEDED = 'promptLibrary.seeded'
export const MAX_NAME = 120
/** Far past any prompt a person writes; a paste of a whole log is refused, never cut. */
export const MAX_TEXT = 200_000

export function parsePrompt(json: string | null | undefined): LibraryPrompt | null {
  try {
    const p = JSON.parse(json ?? 'null') as LibraryPrompt | null
    if (!p || typeof p.id !== 'string' || typeof p.text !== 'string') return null
    if (typeof p.name !== 'string' || !p.name.trim()) p.name = suggestName(p.text)
    return p
  } catch {
    return null
  }
}

/** Last used or added first, so the ones in daily use are at the top; examples follow. */
export function sortLibrary(list: readonly LibraryPrompt[]): LibraryPrompt[] {
  const at = (p: LibraryPrompt): number => p.usedAt ?? (p.example ? 0 : p.createdAt)
  return [...list].sort((a, b) => at(b) - at(a) || a.createdAt - b.createdAt)
}

/** A name from the text itself: its first line without markup, cut at a sentence or a word. */
export function suggestName(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) =>
        l
          .replace(/^[\s#>*\-–—•]+/, '')
          .replace(/^\d+[.)]\s+/, '')
          .replace(/[*_`]+/g, '')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .find((l) => /[\p{L}\p{N}]/u.test(l)) ?? ''
  const sentence = /^.{8,}?[.!?:](?=\s|$)/u.exec(line)?.[0] ?? line
  const clean = sentence.replace(/[.:,;\s]+$/, '')
  if (clean.length <= 60) return clean || 'Untitled prompt'
  const cut = clean.slice(0, 60).replace(/\s+\S*$/, '')
  return (cut || clean.slice(0, 60)).replace(/[.,;:\s]+$/, '') + '…'
}

/** The text as it is kept: no empty lines round it, the first line's own indentation as written. */
export function tidyText(text: string): string {
  return text.replace(/^(?:[^\S\n]*\n)+/, '').trimEnd()
}

/** Why this cannot be saved, in words for the person, or null. */
export function promptProblem(p: PromptInput): string | null {
  if (!p.text.trim()) return 'Write the prompt first.'
  if (p.text.length > MAX_TEXT)
    return `This is too long for a prompt (${p.text.length.toLocaleString('en-US')} characters, the most is ${MAX_TEXT.toLocaleString('en-US')}).`
  return null
}

/**
 * Prompts that hold every word of the query, in the name or the text: best name match first, then
 * the ones that only have it in the text. Whole words' letters, not a loose fuzzy match: a long
 * prompt holds the letters of almost anything in order.
 */
export function searchLibrary(list: readonly LibraryPrompt[], query: string): LibraryPrompt[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...list]
  const words = q.split(/\s+/)
  const hits: { p: LibraryPrompt; s: number }[] = []
  for (const p of list) {
    const name = p.name.toLowerCase()
    let text: string | null = null
    let s = name.startsWith(q) ? 40 : name.includes(q) ? 30 : 0
    let all = true
    for (const w of words) {
      if (name.includes(w)) s += 5
      else if (!(text ??= p.text.toLowerCase()).includes(w)) {
        all = false
        break
      }
    }
    if (all) hits.push({ p, s })
  }
  return hits.sort((a, b) => b.s - a.s).map((h) => h.p)
}

/**
 * A blank to fill in: [subject]. Not a markdown link ([text](url), [text][ref], [ref]: url), a
 * checkbox ([ ], [x]), a number ([1]) or a wiki link ([[note]]): it starts with a letter and is at
 * least two characters. Brackets that belong to code are left out too (`isCode`): a prompt with a
 * piece of code or a log in it must not take Tab. When in doubt it is not a blank, except for the
 * ways people do write them ([name], [COMPANY NAME], [city, country or region]).
 */
const BLANK = /(?<![\]\w!)}$\\&<[])\[(\p{L}[^[\]\n]{1,59})\](?![([:\]])/gu
/** ``` or ~~~ blocks and `inline` code. */
const CODE = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1|`[^`\n]+`/gm
/** Log levels, type names and marks, as they are written; "[error]" in small letters may be a blank. */
const NOT_BLANK = new Set([
  ...(
    'ERROR ERR WARN WARNING INFO DEBUG TRACE FATAL CRITICAL NOTICE VERBOSE OK FAIL FAILED PASS PASSED SKIP SKIPPED ' +
    'TODO FIXME WIP String Int Integer Bool Boolean Float Double Character Any Void ' +
    'string str int bool boolean void null nil undefined true false sic y/n Y/n y/N yes/no ' +
    'dependencies devDependencies dev-dependencies build-dependencies'
  ).split(' '),
  'skip ci',
  'ci skip',
  'no ci'
])
/** A line of code: a declaration, or one that ends the way only code does. */
const CODE_LINE =
  /^\s*(?:(?:export|public|private|static|async) )*(?:const|let|var|val|func|function|def|fn)\s+(?:[\w$]+\s*[=(:<]|[[{].*=)|^\s*return\b.*;\s*$|[=(].*;\s*$|\)\s*=>/
/** A line of a log: it starts with a time. */
const LOG_LINE = /^\W{0,2}(?:\d{4}-\d\d-\d\d[T ])?\d{1,2}:\d\d:\d\d/

/** `name` in brackets, on `line`, with `next` the line under it: code, a log or config, not a blank. */
function isCode(name: string, line: string, next: string): boolean {
  if (NOT_BLANK.has(name)) return true
  if (/^(?:data|aria)-[\w-]+$/.test(name)) return true
  // [count, setCount] is a list in code; [city, country or region] is a person's words.
  if (/^[\w$]+(?:\s*,\s*[\w$.]+)+,?$/.test(name)) return true
  // A section of a config file: alone on its line, with "key = value" under it.
  if (
    line.trim() === `[${name}]` &&
    (/^\w+(?:\.[\w-]+)+$/.test(name) || /^\s*["\w.-]+\s*=/.test(next))
  )
    return true
  return CODE_LINE.test(line) || LOG_LINE.test(line)
}

export interface Blank {
  start: number
  end: number
  /** With its brackets, as it stands in the text. */
  raw: string
  name: string
}

export function blanksIn(text: string): Blank[] {
  if (!text.includes('[')) return []
  const code = [...text.matchAll(CODE)].map((m) => [m.index, m.index + m[0].length])
  const out: Blank[] = []
  for (const m of text.matchAll(BLANK)) {
    const start = m.index
    const end = start + m[0].length
    const name = m[1].trim()
    if (code.some(([a, b]) => start >= a && end <= b)) continue
    const from = text.lastIndexOf('\n', start) + 1
    const stop = text.indexOf('\n', end)
    const line = text.slice(from, stop < 0 ? undefined : stop)
    const after = stop < 0 ? '' : text.slice(stop + 1, stop + 200).split('\n', 1)[0]
    if (!isCode(name, line, after)) out.push({ start, end, raw: m[0], name })
  }
  return out
}

/** The different blanks' names, in order. */
export function blankNames(text: string): string[] {
  return [...new Set(blanksIn(text).map((b) => b.name))]
}

/** The next (or previous) blank still standing in the text, round the end; null when none is left. */
export function nextBlank(
  value: string,
  from: { start: number; end: number },
  raws: ReadonlySet<string>,
  dir: 1 | -1 = 1
): Blank | null {
  const left = blanksIn(value).filter((b) => raws.has(b.raw))
  if (!left.length) return null
  if (dir > 0) return left.find((b) => b.start >= from.end) ?? left[0]
  return left.filter((b) => b.end <= from.start).pop() ?? left[left.length - 1]
}

/**
 * The prompt put into what is already typed, at the caret, as its own paragraph. Nothing typed is
 * ever replaced: with a selection it goes after it. `add` is what goes in at `at`.
 */
export function placePrompt(
  value: string,
  caret: number,
  text: string
): { at: number; add: string; start: number } {
  const at = Math.max(0, Math.min(caret, value.length))
  const gap = (near: string): string =>
    near.endsWith('\n\n') ? '' : near.endsWith('\n') ? '\n' : '\n\n'
  const before = value.slice(0, at)
  const after = value.slice(at)
  const lead = before.trim() ? gap(before) : ''
  const tail = after.trim() ? gap([...after.slice(0, 2)].reverse().join('')) : ''
  return { at, add: lead + text + tail, start: at + lead.length }
}

/**
 * A sent message as a prompt to keep: without the attached files' line, and without the lines that
 * name attached agents, which belong to that one message.
 */
export function promptFromMessage(text: string): string {
  return tidyText(text.replace(/(^|\n)📎 [^\n]*\s*$/u, ''))
}

/** Ours, to start from. Plain, useful in any project, and two show what a blank is. */
export const EXAMPLES: readonly { id: string; name: string; text: string }[] = [
  {
    id: 'example-passes',
    name: 'Several careful passes',
    text: `Do this job in passes instead of stopping at the first version that works.

The job: [what you want made]

1. Before you start, find three to five strong examples of the same kind of work. Say in one line each what makes them good.
2. Make a complete first version.
3. Look at the real result the way a demanding stranger would: open it, use it, read it. List the five weakest points, the worst first.
4. Fix all five, then look again from the start.
5. Repeat steps 3 and 4 until a pass finds nothing worth changing.

Finish with the result, what changed in each pass, and anything you are still unsure about.`
  },
  {
    id: 'example-plan',
    name: 'Plan it before you build it',
    text: `Do not change anything yet. Read what is already there, then write me a short plan:

- what you will change, and where
- what you will leave alone
- what could go wrong, and how you will notice
- how you will check that it works

If something is unclear, ask me now rather than guessing. Start once I say go.`
  },
  {
    id: 'example-review',
    name: 'Review the last change',
    text: `Review the last change in this project as if someone else wrote it.

Look for things that break, cases nobody handled, and anything that is more complicated than it needs to be. Run it where you can instead of only reading it.

Give me the problems in order of how much they matter, each with where it is and how to see it happen. If it is fine, say so and stop.`
  },
  {
    id: 'example-cause',
    name: 'Find the real cause',
    text: `Something is wrong: [what happens]
I expected: [what should happen]

Make it happen yourself first. Then find the cause, not only a way to hide it, and show me the evidence. Fix it in the smallest way that solves it, and check that it no longer happens.`
  },
  {
    id: 'example-explain',
    name: 'Explain it simply',
    text: `Explain [subject] to me as if I am smart but new to it. Start with why it matters, use one everyday example, and keep it under a page. End with the one thing people most often get wrong.`
  }
]
