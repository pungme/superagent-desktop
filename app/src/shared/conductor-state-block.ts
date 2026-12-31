import { agentChanges, lineChanges, shortPromises, unitsOf, type Units } from './state-changes'
import { STALE_TITLES_HEADER } from './stale-title'
/**
 * The [Conductor state] block that goes in front of every message to Main, as a pure function so it
 * can be tested and replayed on real history (token audit, 2026-11-30: the block averaged 15 KB, 87 %
 * of its lines repeated the previous message's, and every copy stays in Main's conversation, so old
 * blocks were about half of Main's 470k-token context on every call).
 *
 * What it keeps whole on EVERY message (routing, verifying, promises and asks depend on them): the
 * session list (every open agent with its state, branch, hand note, ask), the Mac's lines, open
 * promises, open watches, recent decisions, and the saved entries that match the message. What it
 * shortens, losing nothing the Conductor cannot fetch with a tool:
 * - each memory entry once (the matching ones in full, the rest as one index line; an agent's own
 *   session record only when that agent is not in the list, and as its title);
 * - the person's pictures once, the last few;
 * - to-dos, the memory index and the picture list say "unchanged" when they are the same as in the
 *   previous message, with a full copy at least every REFRESH_EVERY messages or REFRESH_MS.
 *
 * `changesOnly` (2026-12-28; a Claude Main, whose compactions Superagent hears of): the agent list, promises,
 * watches, decisions and groups too say only what changed (state-changes.ts). Whole again after a compaction,
 * in a new run, and every CHANGES_REFRESH_EVERY messages or CHANGES_REFRESH_MS.
 *
 * Measured on the real one the day after (2026-12-29): still 9 KB a message, half of it word for word in an
 * earlier one, and full again after five busy minutes. So there too: the index names only new entries, a
 * stale wait is told once and then named, the Mac's lines go when they change, and everything else that
 * is the same shares one line. And "status?" gets the agent list whole, not all of it: a whole block is
 * 30 KB and went out two or three times between two compactions.
 */

export interface MemoryRow {
  key: string
  kind: string
  text: string
  updatedAt: number
}

/** What was last sent to one Main chat, to say "unchanged" instead of repeating a section. */
export interface SentState {
  /** Signature per elidable section as last sent in full. */
  sig: Record<string, string>
  /** When the last full copy of the elidable sections went. */
  fullAt: number
  /** Messages since that full copy. */
  sinceFull: number
  /** The agent conversation the block went to; a new one gets everything in full again. */
  session?: string
  /** What the lists held, line by line (state-changes.ts). */
  units?: { agents: Units; promises: Units; watches: Units }
  /** Saved entries shown in full since the last whole block. */
  shown?: Record<string, string>
  /** Index lines by entry, stale waits and the Mac's lines by subject, as last said. */
  index?: Record<string, string>
  stale?: string[]
  load?: Record<string, string>
  /** The sections that had something, and the decisions in the list. */
  here?: string[]
  decided?: string[]
}

export interface StateBlockInput {
  /** Send the lists as changes against `prev`. */
  changesOnly?: boolean
  /** The agent list whole, the rest still as changes: the person asks where things stand. */
  wholeAgents?: boolean
  /** The list as compared with the next message, when `manifest` has shortened lines in it. */
  manifestWhole?: string
  /** The session list (buildManifest). */
  manifest: string
  /** Mac load / heavy-job lines. */
  load?: string[]
  /** One line per custom group (describeGroups in shared/agent-groups.ts). */
  groups?: string[]
  /** The project's git line. */
  git?: string
  /** The person's other projects that have a Conductor: a message about one is handed to it. */
  otherConductors?: string[]
  todos?: string[]
  /** What the person (or Superagent) wrote: picks the matching memory entries. */
  message?: string
  /** All saved entries, newest first. */
  memory?: MemoryRow[]
  /** Keys of the session records whose agent is in the list ("session 1a2b3c4d"). */
  liveRecordKeys?: Set<string>
  promises?: string
  watches?: string
  /** What is on main but in no build yet (shared/release-overview.ts `unreleasedBlock`); '' for none. */
  unreleased?: string
  /** Waits that already happened or can no longer happen (main/conductor-waits.ts), one line each. */
  staleWaits?: string[]
  /** Agents whose title no longer names their work (shared/stale-title.ts), one line each. */
  staleTitles?: string[]
  /** Saved picture lines that still exist, newest last. */
  pictures?: string[]
  /**
   * The person's rules, only when they changed after this Main conversation started (its system
   * prompt has the old ones). Whole when new or due, else one line.
   */
  rules?: string
  prev?: SentState | null
  session?: string
  now?: number
}

export const ATTACH_KEY = 'recent attachments'
/** Elided sections are sent whole again at least this often. */
export const REFRESH_EVERY = 6
export const REFRESH_MS = 15 * 60_000
/** The same where a compaction is heard of: a whole block stays in sight until then. */
export const CHANGES_REFRESH_EVERY = 25
export const CHANGES_REFRESH_MS = 2 * 3_600_000
const DECISIONS = 8
const INDEX_MAX = 30
const MATCH_MAX = 3
const PICTURES = 4
const DECIDED_KINDS = new Set(['decision', 'preference', 'plan'])

const STOP = new Set(
  (
    'that this with from have what when where which will would could should there their they them ' +
    'then than your yours about into just like also only some more most very much make made does ' +
    'done doing been being were here please thanks thank okay sure want need know think look looks ' +
    'still again after before because while each every other these those over under onto down ' +
    'superagent conductor agent agents session sessions message messages said says show tell asks ' +
    'finished report reports turn turns state status work working wait waiting check really first ' +
    'last next time today good great right well take give used using user person'
  ).split(/\s+/)
)

/** The words of a message worth matching memory on (4+ letters, not filler; ticket ids always). */
export function matchWords(message: string): string[] {
  const out = new Set<string>()
  for (const m of message.matchAll(/#\d{2,}|\b[A-Z]{2,6}-\d+\b/g)) out.add(m[0].toLowerCase())
  for (const w of message.toLowerCase().split(/[^a-z0-9äöüß]+/)) {
    if (w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)) out.add(w)
  }
  return [...out]
}

/**
 * The saved entries that match a message, best first: at least two distinct words in common, or
 * one in its key. The old rule (any word of two letters) matched every entry, so it always showed
 * the five newest, mostly agents' own session records.
 */
export function matchMemory(rows: MemoryRow[], message: string, max = MATCH_MAX): MemoryRow[] {
  const words = matchWords(message)
  if (!words.length) return []
  const scored: { r: MemoryRow; score: number; i: number }[] = []
  rows.forEach((r, i) => {
    if (r.key === ATTACH_KEY) return
    const key = r.key.toLowerCase()
    const hay = `${key}\n${r.text.toLowerCase()}`
    let score = 0
    let inKey = false
    for (const w of words)
      if (hay.includes(w)) {
        score++
        if (key.includes(w)) inKey = true
      }
    if (score >= 2 || inKey) scored.push({ r, score: score + (inKey ? 1 : 0), i })
  })
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, max)
    .map((s) => s.r)
}

const oneLine = (t: string, n: number): string => {
  const s = t.replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** An agent's session record names its title on its first line; that is what an index line needs. */
function recordTitle(r: MemoryRow): string {
  const m = r.text.match(/^Title:\s*(.+?)(?:\s+Task:|$)/m)
  return oneLine(m ? m[1] : r.text, 90)
}

function sig(s: string): string {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return `${s.length}:${h}`
}

/** Whether the next block goes out whole. */
export function wholeDue(prev: SentState | null | undefined, o: { session?: string; now: number; changesOnly?: boolean }): boolean {
  if (!prev || (prev.session ?? '') !== (o.session ?? '')) return true
  if (o.changesOnly && !prev.units) return true
  return (
    prev.sinceFull + 1 >= (o.changesOnly ? CHANGES_REFRESH_EVERY : REFRESH_EVERY) ||
    o.now - prev.fullAt >= (o.changesOnly ? CHANGES_REFRESH_MS : REFRESH_MS)
  )
}

/** Who a stale wait is about: "- #720 "goes silent" waits on …" → "#720". */
const waiterOf = (l: string): string | null => l.match(/^- (#\d+|[A-Z]{2,6}-\d+)\b/)?.[1] ?? null

/** What a line about the Mac is about: its words up to the first number, colon or bracket. */
const subjectOf = (l: string): string => l.split(/[:(\d]/)[0].trim() || l

export function buildStateBlock(input: StateBlockInput): { text: string; sent: SentState } {
  const now = input.now ?? Date.now()
  const prev =
    input.prev && (input.prev.session ?? '') === (input.session ?? '') ? input.prev : null
  // A full copy of the elidable sections is due: first message, a new conversation, or enough time
  // or messages since the last one (the conversation may have been compacted in between).
  const fullDue = wholeDue(prev, { session: input.session, now, changesOnly: input.changesOnly })
  /** What the lists held in the message before; null: they go whole. */
  const units = input.changesOnly && !fullDue ? (prev?.units ?? null) : null
  const message = input.message ?? ''
  const sentSig: Record<string, string> = {}
  /** The whole section, or its "unchanged" line when the previous message carried the same. */
  /** Sections that are the same, for one line together (`units`). */
  const same: string[] = []
  const maybe = (name: string, whole: string, short: string, word = short.split(':')[0]): string => {
    const s = sig(whole)
    sentSig[name] = s
    if (!fullDue && prev?.sig[name] === s) {
      if (!units) return short
      same.push(word)
      return ''
    }
    return whole
  }

  const parts: string[] = []
  const memory = input.memory ?? []
  // "What is not named here stands": so a section that was there and has nothing now says so.
  const load = input.load ?? []
  const here: Record<string, boolean> = {
    "Changes to your person's rules": !!input.rules,
    'Recent decisions and directions': memory.some((r) => DECIDED_KINDS.has(r.kind)),
    'Open to-dos': !!input.todos?.length,
    'Pictures the person sent earlier': !!input.pictures?.length,
    'Other projects with a Conductor': !!input.otherConductors?.length,
    'Project git': !!input.git,
    'Not released yet': !!input.unreleased,
    'Groups in the agents list': !!input.groups?.length,
    'Open promises': /^Open promises/m.test(input.promises ?? ''),
    'Open watches': !!input.watches,
    'Stale waits': !!input.staleWaits?.length,
    'Stale titles': !!input.staleTitles?.length
  }
  // The Mac's lines are sent as they are each time: one whose subject is not among them any more is over.
  for (const l of load) here[subjectOf(l)] = true
  const ended = units ? (prev?.here ?? []).filter((k) => !here[k]) : []
  if (ended.length) parts.push(`None any more: ${ended.join('; ')}.`)

  // Rules changed since this conversation began: they replace the system prompt's, so first.
  if (input.rules)
    parts.push(
      maybe(
        'rules',
        input.rules,
        "Your person's rules: changed since this conversation started, as in the full list an earlier block gave (unchanged since your last message; conductor_rules_list has them)."
      )
    )

  // Decisions first: always, they are what the person settled.
  const decided = memory.filter((r) => DECIDED_KINDS.has(r.kind)).slice(0, DECISIONS)
  const kept = new Set(memory.map((r) => r.key))
  const withdrawn = units ? (prev?.decided ?? []).filter((k) => !kept.has(k)) : []
  if (withdrawn.length) parts.push(`Withdrawn or deleted, do not follow these any more: ${withdrawn.join('; ')}.`)
  if (decided.length) {
    const whole = `Recent decisions and directions (conductor_recall has the full text):\n${decided
      .map((r) => `- ${r.key}: ${oneLine(r.text, 160)}`)
      .join('\n')}`
    parts.push(
      input.changesOnly
        ? maybe('decisions', whole, `Recent decisions and directions: unchanged since your last message (${decided.length}).`)
        : whole
    )
  }

  // Saved memory, each entry once.
  const decidedKeys = new Set(decided.map((r) => r.key))
  const matched = input.message?.trim()
    ? matchMemory(
        memory.filter((r) => !decidedKeys.has(r.key)),
        input.message
      )
    : []
  const shown = new Set([...decided, ...matched].map((r) => r.key))
  const live = input.liveRecordKeys ?? new Set<string>()
  const indexRows = memory
    .filter((r) => r.key !== ATTACH_KEY && !shown.has(r.key) && !live.has(r.key))
    .slice(0, INDEX_MAX)
  const memLines: string[] = []
  // An entry this conversation got in full since the last whole block is only named again.
  const had = units ? (prev?.shown ?? {}) : {}
  const nowShown: Record<string, string> = { ...had }
  if (matched.length)
    memLines.push(
      `Matching this message:\n${matched
        .map((r) =>
          r.kind === 'history'
            ? `- [history] ${r.key}: ${recordTitle(r)} (conductor_recall has the record)`
            : had[r.key] === sig(r.text)
              ? `- [${r.kind}] ${r.key}: in full further up (conductor_recall has it)`
              : ((nowShown[r.key] = sig(r.text)), `[${r.kind}] ${r.key}\n${r.text.slice(0, 1200)}`)
        )
        .join('\n')}`
    )
  const indexLine = (r: MemoryRow): string =>
    r.kind === 'history' ? `- [history] ${r.key}: ${recordTitle(r)}` : `- [${r.kind}] ${r.key}: ${oneLine(r.text, 90)}`
  /** Every index line said since the last whole block: an entry leaves the thirty when others match, and comes back. */
  const index: Record<string, string> = units ? { ...(prev?.index ?? {}) } : {}
  if (units) {
    const deleted = Object.keys(index).filter((k) => !kept.has(k))
    for (const k of deleted) delete index[k]
    if (deleted.length) memLines.push(`Deleted from your memory: ${deleted.join('; ')}.`)
    const fresh = indexRows.filter((r) => index[r.key] !== indexLine(r))
    if (fresh.length) memLines.push(`Index, new or changed:\n${fresh.map(indexLine).join('\n')}`)
  }
  for (const r of indexRows) index[r.key] = indexLine(r)
  if (indexRows.length && !units) {
    const whole = indexRows.map(indexLine).join('\n')
    memLines.push(
      maybe(
        'memory',
        `Index:\n${whole}`,
        `Index: unchanged since your last message (${indexRows.length} entries).`
      )
    )
  }
  if (units && memory.length && !memLines.length) same.push('Your saved memory')
  else if (memLines.length || memory.length)
    parts.push(
      memLines.length
        ? `Your saved memory (conductor_recall reads an entry in full; the agents in the list below have their own records too):\n${memLines.join('\n')}`
        : 'Your saved memory: only the decisions above and the records of the agents below.'
    )
  else
    parts.push(
      'Your saved memory is empty. Save decisions, facts, preferences and data structures with conductor_remember.'
    )

  const todos = input.todos ?? []
  if (todos.length) {
    const head = `Open to-dos (${todos.length})`
    parts.push(
      maybe(
        'todos',
        `${head}: ${todos.slice(0, 6).join('; ')}${todos.length > 6 ? ' …' : ''}`,
        `${head}: unchanged since your last message.`
      )
    )
  }

  // The person's pictures, once and only the newest few. Always whole for a message with no words
  // (it is about them) and when they changed.
  const pics = (input.pictures ?? []).slice(-PICTURES)
  if (pics.length) {
    const whole = `Pictures the person sent earlier (Read the path to see one; a message with no text, or a reply quoting one, is about these):\n${pics.join('\n')}`
    parts.push(
      input.message?.trim()
        ? maybe(
            'pictures',
            whole,
            `Pictures the person sent earlier: unchanged since your last message; newest: ${pics[pics.length - 1]}`
          )
        : ((sentSig.pictures = sig(whole)), whole)
    )
  }

  if (input.otherConductors?.length) {
    const whole = `Other projects with a Conductor (a message about one of these goes there with conductor_hand_to_project): ${[...input.otherConductors].sort().join(', ')}`
    parts.push(maybe('others', whole, 'Other projects with a Conductor: unchanged since your last message.'))
  }
  if (input.git) parts.push(input.git)
  // Not released yet: whole when new or changed, else one line (it was asked about already).
  if (input.unreleased)
    parts.push(
      maybe(
        'unreleased',
        input.unreleased,
        'Not released yet: unchanged since your last message (already raised; ask again only when the list changes).',
        'Not released yet (already raised; ask again only when the list changes)'
      )
    )
  // What changes from message to message comes last, nearest the message itself.
  parts.push(units && !input.wholeAgents ? agentChanges(input.manifestWhole ?? input.manifest, units.agents, message) : input.manifest)
  // Custom groups in the agents list (shared/agent-groups.ts): small, so always whole.
  if (input.groups?.length) {
    const whole = `Groups in the agents list (conductor_group):\n${input.groups.map((l) => `- ${l}`).join('\n')}`
    parts.push(input.changesOnly ? maybe('groups', whole, 'Groups in the agents list: unchanged since your last message.') : whole)
  }
  // Lines on one subject (two iPhone simulators) belong together: one that changed sends them all.
  const macLines: Record<string, string> = {}
  for (const l of load) macLines[subjectOf(l)] = macLines[subjectOf(l)] ? `${macLines[subjectOf(l)]}\n${l}` : l
  const macSame = units ? Object.keys(macLines).filter((k) => prev?.load?.[k] === macLines[k]) : []
  same.push(...macSame)
  parts.push(...Object.keys(macLines).filter((k) => !macSame.includes(k)).map((k) => macLines[k]))
  const promises = !units && input.changesOnly && input.promises ? shortPromises(input.promises, message) : units ? lineChanges(input.promises ?? '', units.promises, message, 'conductor_recall, kind "promise", has them', 'Promises no longer open') : input.promises
  if (promises) parts.push(promises)
  const watches = units ? lineChanges(input.watches ?? '', units.watches, message, 'Superagent checks them', 'Watches that are gone (fired, replaced or removed)') : input.watches
  if (watches) parts.push(watches)
  // On every message and last: Main must never relay one of these as a wait. Said in full once, then by name.
  const stale = input.staleWaits ?? []
  const told = units ? stale.filter((l) => prev?.stale?.includes(l) && waiterOf(l)) : []
  if (stale.length) {
    const head = 'STALE WAITS (what these agents wait on already happened or can no longer happen; never call them waiting on it, check where they stand and move them on):'
    const names = told.map(waiterOf).join(', ')
    const fresh = stale.filter((l) => !told.includes(l))
    parts.push(!told.length ? [head, ...stale].join('\n') : fresh.length ? [head, ...fresh, `- as said before: ${names}`].join('\n') : `${head} ${names}, as said before.`)
  }

  if (input.staleTitles?.length) parts.push(`${STALE_TITLES_HEADER}\n${input.staleTitles.join('\n')}`)

  if (same.length) parts.push(`Unchanged since your last message: ${same.join('; ')}.`)

  const sent: SentState = {
    // Said to be gone: when it comes back it is new, not "unchanged".
    sig: input.changesOnly ? sentSig : { ...(prev?.sig ?? {}), ...sentSig },
    fullAt: fullDue || !prev ? now : prev.fullAt,
    sinceFull: fullDue || !prev ? 0 : prev.sinceFull + 1,
    session: input.session,
    ...(input.changesOnly
      ? {
          units: {
            agents: unitsOf(input.manifestWhole ?? input.manifest, 'agents'),
            promises: unitsOf(input.promises ?? '', 'lines'),
            watches: unitsOf(input.watches ?? '', 'lines')
          },
          shown: nowShown,
          index,
          stale,
          load: macLines,
          here: Object.keys(here).filter((k) => here[k]),
          decided: decided.map((r) => r.key)
        }
      : {})
  }
  const head = units
    ? '[Conductor state, as of this message: what changed]\nWhat is not named here stands as the last whole block said. If you do not have that any more, read it: conductor_list_sessions, conductor_recall.'
    : '[Conductor state, as of this message]'
  return {
    text: `${head}\n${parts.filter(Boolean).join('\n')}\n[End of Conductor state]\n\n`,
    sent
  }
}
