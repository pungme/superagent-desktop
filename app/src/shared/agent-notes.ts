/**
 * Lean instruction files (token savings round 3, 2026-12-19, "Should this be done automatically by
 * conductor? To save tokens? It should be our feature!").
 *
 * Claude Code puts a project's CLAUDE.md (and AGENTS.md) into every agent's context and pays for it on
 * every call: on the real week, wepush-backend's 103 KB file cost ~$112 and Superagent's own 288 KB
 * file ~$71 (the CLI even cut it off, so agents never saw its last quarter). Split, the file keeps
 * its short working rules and gets one index line per topic; each topic moves VERBATIM into
 * `docs/agent-notes/<slug>.md`, which an agent reads when it touches the files that topic names.
 * Nothing is reworded or dropped: `verifySplit` checks that every line of the old file is in the new
 * set. A topic over `SUB_SPLIT_OVER` (Superagent's Conductor section, 158 KB) becomes a folder with
 * one file per titled bullet and an index of its own.
 *
 * Pure: no fs, so the app (main/agent-notes.ts), tests and the one-shot script share it.
 */

/** A notes file over this many bytes is worth splitting (about 10k tokens on every agent call). */
export const NOTES_MAX_BYTES = 40_000
/** A section this small stays in the main file: its index line would save next to nothing. */
export const KEEP_UNDER = 1_500
/** A topic file bigger than this is split again, by titled bullet. */
export const SUB_SPLIT_OVER = 20_000
export const NOTES_DIR = 'docs/agent-notes'
/** An untitled bullet longer than this gets a topic file of its own when its section is split again. */
export const LONG_PLAIN = 2_000
/** Headings that are working rules every agent needs at once (releases, checks), kept whatever their size. */
export const KEEP_HEADINGS =
  /^(releas|checks?\b|tests?\b|testing|setup|setting up|getting started|working in|conventions|rules|safety|security|naming|commands|build|deploy)/i

export interface NotesFile {
  path: string
  text: string
}

export interface NotesSplit {
  /** The new main file: preamble, how to find notes, the kept sections and the index. */
  index: string
  /** The topic files, paths relative to the repo root. */
  files: NotesFile[]
  /** How many sections moved out. */
  moved: number
}

interface Section {
  heading: string
  body: string
}

/** The marker the split leaves in the main file; a file that has it was split before. */
export const SPLIT_MARKER = '## Where the rest of the notes are'

export function wasSplit(text: string): boolean {
  return text.includes(SPLIT_MARKER)
}

/** Splits markdown into the text before the first `## ` heading and its `## ` sections (code fences respected). */
export function sections(text: string): { preamble: string; sections: Section[] } {
  const lines = text.split('\n')
  const out: Section[] = []
  const pre: string[] = []
  let cur: { heading: string; lines: string[] } | null = null
  let fence = false
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (!fence && /^## /.test(line)) {
      if (cur) out.push({ heading: cur.heading, body: cur.lines.join('\n') })
      cur = { heading: line.slice(3).trim(), lines: [] }
      continue
    }
    if (cur) cur.lines.push(line)
    else pre.push(line)
  }
  if (cur) out.push({ heading: cur.heading, body: cur.lines.join('\n') })
  return { preamble: pre.join('\n'), sections: out }
}

/** A file name from a heading: lower case words, at most 6 of them. */
export function slugOf(heading: string, taken: Set<string> = new Set()): string {
  const base =
    shortTitle(heading)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .split('-')
      .filter(Boolean)
      .slice(0, 6)
      .join('-') || 'notes'
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
  taken.add(slug)
  return slug
}

/** The heading without its "(date, "quote")" tail and markdown. */
export function shortTitle(heading: string): string {
  const t = heading.replace(/\*\*/g, '').replace(/`/g, '').trim()
  const cut = t.search(/\s[(:]|:\s|;\s/)
  const s = (cut > 2 ? t.slice(0, cut) : t).replace(/[.:;,\s]+$/, '').trim()
  return s || t
}

const FILE_RE =
  /`([A-Za-z0-9_@./-]*[A-Za-z0-9_-]\.(?:tsx?|mjs|cjs|js|css|swift|m|c|py|sh|json|ya?ml|md|html|kt|go|sql))\b[^`]*`/g

/** The code files a topic names (its `backticked` paths), most mentioned first. */
export function filesNamed(body: string, max = 6): string[] {
  const count = new Map<string, number>()
  for (const m of body.matchAll(FILE_RE)) {
    const f = m[1].replace(/^\.?\//, '')
    count.set(f, (count.get(f) ?? 0) + 1)
  }
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([f]) => f)
}

/** The first sentence of a topic, in plain text, at most `max` characters. */
export function firstSentence(body: string, max = 160): string {
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*|`/g, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  const m = plain.match(/^(.{20,}?[.!?])(\s|$)/)
  const s = (m ? m[1] : plain).trim()
  return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : s
}

function indexLine(title: string, path: string, body: string, note?: string): string {
  const kb = Math.max(1, Math.round(Buffer.byteLength(body, 'utf8') / 1024))
  const files = filesNamed(body)
  const what = firstSentence(body)
  return `- **${title}** → \`${path}\` (${kb} KB)${note ? ` ${note}` : ''}.${what ? ` ${what}` : ''}${
    files.length ? ` Files: ${files.join(', ')}.` : ''
  }`
}

/** Top-level bullets of a section: a titled one (`- **Title**…`) starts a topic; plain ones are basics. */
function bullets(body: string): { intro: string; titled: Section[]; plain: string[] } {
  const lines = body.split('\n')
  const items: string[][] = []
  const intro: string[] = []
  for (const line of lines) {
    if (/^- /.test(line)) items.push([line])
    else if (items.length) items[items.length - 1].push(line)
    else intro.push(line)
  }
  const titled: Section[] = []
  const plain: string[] = []
  for (const it of items) {
    const text = it.join('\n')
    const m = it[0].match(/^- \*\*(.+?)\*\*/)
    if (m) titled.push({ heading: m[1], body: text })
    else if (Buffer.byteLength(text, 'utf8') > LONG_PLAIN) {
      // A long untitled bullet is a topic too, named by its opening words ("The Conductor view").
      const head = it[0].slice(2).replace(/[`*]/g, '').split(/[:;(]|\.\s/)[0].split(/\s+/).slice(0, 8).join(' ')
      titled.push({ heading: head || 'More', body: text })
    } else plain.push(text)
  }
  return { intro: intro.join('\n'), titled, plain }
}

const FIND_RULE = (dir: string): string =>
  `${SPLIT_MARKER}\n\n` +
  `Most notes live in \`${dir}/\`, one file per topic, moved there word for word to keep this file short: Claude Code ` +
  `sends this file with every request an agent makes, so every line here is paid for again and again. ` +
  `Before you change a file, look up its notes: \`rg -l '<file name>' ${dir}\` (or the index below) and read what it finds. ` +
  `When you add notes, put them in the topic's file (or a new one) and add or update its one line below; keep this ` +
  `file to the working rules everyone needs at once.\n`

/**
 * Splits a notes file. `keep` decides which sections stay (default: working-rule headings and small
 * sections). Returns null when there is nothing worth moving.
 */
export function splitNotes(
  text: string,
  opts: {
    dir?: string
    keep?: (s: { heading: string; body: string; bytes: number }) => boolean
    /** Topic names already used in the notes folder (a file split before), so nothing is overwritten. */
    taken?: string[]
  } = {}
): NotesSplit | null {
  const dir = opts.dir ?? NOTES_DIR
  const keep =
    opts.keep ??
    ((s: { heading: string; bytes: number }) => s.bytes <= KEEP_UNDER || KEEP_HEADINGS.test(s.heading))
  const { preamble, sections: secs } = sections(text)
  const taken = new Set<string>(opts.taken ?? [])
  const kept: string[] = []
  // Split before: its index section stays, and the new topics' lines are added to it.
  let marker: string | null = null
  const lines: string[] = []
  const files: NotesFile[] = []
  for (const s of secs) {
    const whole = `## ${s.heading}\n${s.body}`
    const bytes = Buffer.byteLength(whole, 'utf8')
    if (`## ${s.heading}` === SPLIT_MARKER) {
      marker = whole.replace(/\n+$/, '')
      continue
    }
    if (keep({ heading: s.heading, body: s.body, bytes })) {
      kept.push(whole.replace(/\n+$/, ''))
      continue
    }
    const slug = slugOf(s.heading, taken)
    const title = shortTitle(s.heading)
    const b = bytes > SUB_SPLIT_OVER ? bullets(s.body) : null
    if (b && b.titled.length >= 4) {
      // A big topic of many titled bullets: a folder, one file per bullet, and an index of its own.
      const sub = new Set<string>()
      const subLines: string[] = []
      for (const t of b.titled) {
        const p = `${dir}/${slug}/${slugOf(t.heading, sub)}.md`
        files.push({ path: p, text: `# ${s.heading}: ${shortTitle(t.heading)}\n\n${t.body.replace(/\n+$/, '')}\n` })
        subLines.push(indexLine(shortTitle(t.heading), p, t.body))
      }
      const basics = [b.intro.trim(), ...b.plain].filter(Boolean).join('\n')
      const readme =
        `# ${s.heading}\n\n` +
        (basics ? `## Basics\n\n${basics.replace(/\n+$/, '')}\n\n` : '') +
        `## Topics (one file each)\n\n${subLines.join('\n')}\n`
      const p = `${dir}/${slug}/README.md`
      files.push({ path: p, text: readme })
      lines.push(indexLine(title, p, s.body, `the basics and an index of ${b.titled.length} topic files`))
    } else {
      const p = `${dir}/${slug}.md`
      files.push({ path: p, text: `# ${s.heading}\n${s.body.replace(/\n+$/, '')}\n` })
      lines.push(indexLine(title, p, s.body))
    }
  }
  if (!files.length) return null
  // The working rules first (releases, checks), then where everything else is.
  const index =
    `${preamble.replace(/\n+$/, '')}\n\n` +
    (kept.length ? `${kept.join('\n\n')}\n\n` : '') +
    (marker ? `${marker}\n${lines.join('\n')}\n` : `${FIND_RULE(dir)}\n${lines.join('\n')}\n`)
  return { index, files, moved: lines.length }
}

/** Lines of the old file (non-blank) that are in neither the new main file nor any topic file. */
export function verifySplit(old: string, split: Pick<NotesSplit, 'index' | 'files'>): string[] {
  const have = new Set<string>()
  for (const t of [split.index, ...split.files.map((f) => f.text)])
    for (const l of t.split('\n')) have.add(l)
  const missing: string[] = []
  for (const l of old.split('\n')) {
    if (!l.trim()) continue
    // A moved `## Heading` line becomes the topic file's `# Heading` title.
    if (/^## /.test(l) && (have.has(`#${l.slice(2)}`) || have.has(l))) continue
    if (/^- \*\*/.test(l) && [...have].some((h) => h.endsWith(l) || h === l)) continue
    if (!have.has(l)) missing.push(l)
  }
  return missing
}

// ---------------------------------------------------------------------------------------------
// The Conductor keeps them lean by itself (Settings → Conductor → "Keep instruction files lean").

/** kv: '0' turns the automatic split off. Main-owned. */
export const LEAN_NOTES_KEY = 'conductor.leanNotes'
/** kv prefix: when a file was last handed to the Conductor, and at what size. Main-owned. */
export const LEAN_OFFERED_PREFIX = 'agentNotes.offered:'
/** A file offered before is offered again only once it grew this much, or after this long. */
export const REOFFER_GROWTH = 1.5
export const REOFFER_MS = 14 * 24 * 3600_000
export const NOTES_NAMES = ['CLAUDE.md', 'AGENTS.md']

export interface FoundNotes {
  /** Absolute path of the notes file. */
  path: string
  bytes: number
  /** Someone other than this Mac's git user edited it (a file shared with colleagues). */
  shared?: boolean
}

export interface Offered {
  bytes: number
  at: number
}

/** The notes files to hand to the Conductor now: over the size, and new, grown, or not seen for two weeks. */
export function notesDue(found: FoundNotes[], offered: (path: string) => Offered | null, now: number): FoundNotes[] {
  return found.filter((f) => {
    if (f.bytes <= NOTES_MAX_BYTES) return false
    const o = offered(f.path)
    if (!o) return true
    return f.bytes >= o.bytes * REOFFER_GROWTH || now - o.at >= REOFFER_MS
  })
}

const kb = (n: number): string => `${Math.round(n / 1024)} KB`
const ktok = (n: number): string => `~${Math.round(n / 3600)}k tokens`

/** What the builder is told: apply the prepared split, check it, land it like any other change. */
export function leanNotesBrief(input: { rel: string; repoDir: string; prepared: string; bytes: number; after: number; moved: number }): string {
  return [
    `Split ${input.rel} into a short index plus topic files, to cut what every agent call re-sends (it is ${kb(input.bytes)}, ${ktok(input.bytes)}, in every agent's context; after the split ${kb(input.after)}).`,
    `Superagent already prepared the split, word for word, and checked that every line of the old file is kept: ${input.prepared} (a new CLAUDE.md or AGENTS.md and docs/agent-notes/, ${input.moved} topics moved).`,
    `1. In your own copy of ${input.repoDir}, start from the latest main and copy everything under ${input.prepared} over the repository's folder (the notes file and docs/agent-notes/). If the notes file changed on main since it was prepared, say so and stop: it needs preparing again.`,
    `2. Read the new index. You may fix an index line that misdescribes its topic; never reword, shorten or drop the moved text itself.`,
    `3. Check that agents still find their notes: pick three files the index names, run the lookup the new file tells agents to run, and confirm each finds its topic.`,
    `4. Commit ("Split ${input.rel} into topic notes") and land it the way this project lands work. Report the old and new size and the three lookups.`
  ].join('\n')
}

/** The one notice Main gets for a file: start the builder itself, or ask once when colleagues edit the file too. */
export function leanNotesNotice(f: { rel: string; bytes: number; shared?: boolean }, brief: string): string {
  if (f.shared)
    return (
      `[Superagent] Lean notes: ${f.rel} is ${kb(f.bytes)} (${ktok(f.bytes)}) and is sent with every request your agents make in it, but other people edit it too. ` +
      `Ask the person once, with an ask block, whether to split it into a short index plus topic files (Split it / Leave it); if they already said to leave it, do nothing. ` +
      `On a yes, start one builder agent (conductor_spawn_session, role builder) with this brief:\n${brief}`
    )
  return (
    `[Superagent] Lean notes: ${f.rel} is ${kb(f.bytes)} (${ktok(f.bytes)}) and is sent with every request your agents make in it. ` +
    `Start one builder agent now (conductor_spawn_session, role builder, title "Split ${f.rel} into topic notes") with the brief below; do not ask the person, tell them in one line that you started it.\n${brief}`
  )
}
