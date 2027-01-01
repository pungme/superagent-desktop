/**
 * The line above a Ship check: Superagent's own result, in the words and counts of the page, worked out by the
 * very code of the page (`verdictOf`, `lineOf` in catalog/ship-check.html) from the entries. Nothing its agent
 * wrote and no word of the checked app gets into it, at no stage: what the agent says stays in the chat.
 */
import type { AppAgentState } from '../shared/user-apps'
import { sure, type ShipRecord } from './ship-record'
import page from './catalog/ship-check.html?raw'

type Row = Record<string, unknown>
type Lists = (list: string) => Row[]
const { verdictOf, lineOf, nextOf } = new Function('plural', `${/\/\* verdict \*\/([\s\S]*?)\/\* end \*\//.exec(page)![1]}; return { verdictOf, lineOf, nextOf }`)(
  (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
) as { verdictOf: (c: Row, screens: Row[], problems: Row[], skipped: Row[]) => object; lineOf: (v: object, c: Row) => string; nextOf: (v: object, noted: boolean) => string }

export interface ShipResult {
  text: string
  /** The check ended: without it there is no verdict. */
  over: boolean
  /** The newest check, and when it ended: what was asked of its agent later is not when. */
  id: string
  at?: number
  /** The button that stands out. */
  next: string
}
const REMOVED = 'The newest check was removed'
/**
 * Of the newest check, whichever one the person looks at on the page: an older result above the app would read as the one
 * that just came (sixth review).
 * `came`: hand-ins the page has not taken in yet, because it is not open.
 * `record`: what main measured itself, whatever the page has made of its store (ship-record.ts).
 */
export function shipResult(lists: Lists, came: { put: Record<string, unknown> }[] = [], record?: ShipRecord): ShipResult | undefined {
  const all = sure((list: string): Row[] => {
    const rows = new Map(lists(list).map((x) => [String(x.id), x]))
    for (const { put } of came) for (const x of (Array.isArray(put[list]) ? put[list] : []) as Row[]) if (x?.id) rows.set(String(x.id), { ...rows.get(String(x.id)), ...x })
    return [...rows.values()]
  }, record)
  const c = all('checks').at(-1)
  // The newest one that began is not in the app any more: an older result alone would read as the newest.
  const newest = Object.keys(record?.checks ?? {}).at(-1)
  const gone = !!newest && !all('checks').some((x) => x.id === newest)
  if (!c) return gone ? { text: REMOVED, over: true, id: newest, next: 'Check it again' } : undefined
  const mine = (list: string): Row[] => all(list).filter((x) => x.check === c.id)
  const v = verdictOf(c, mine('screens'), mine('problems'), mine('skipped'))
  return { text: gone ? `${REMOVED}. The last one kept: ${lineOf(v, c)}` : lineOf(v, c), over: !!c.ended, id: String(c.id), next: nextOf(v, !!mine('notes').length), ...(c.ended && typeof c.over === 'number' ? { at: c.over } : {}) }
}

/** What it is on, by the tool alone: never what it reads there, nor its own words for it. */
export function shipStep(event: { kind: string; data: string } | undefined): string {
  let name = ''
  try {
    if (event?.kind === 'tool') name = String((JSON.parse(event.data) as { name?: string }).name ?? '').replace(/^mcp__[^_]+(?:-[^_]+)*__/, '')
  } catch {
    // Nothing to say of it, then.
  }
  if (name === 'ship_look') return 'Opening the screens'
  if (/^(browser_(click|type|press_key|select_option|drag)|sim_(tap|type|swipe|press))$/.test(name)) return 'Trying it out'
  if (/^(browser_|sim_|ship_picture)/.test(name)) return 'Looking at a screen'
  if (/^(Read|Grep|Glob|Bash)$/.test(name)) return 'Looking at the project'
  return 'On the check'
}

/** The message that began a check, or its release notes, names the check: anything else was a question. */
const BEGAN = /with the id (c-[0-9a-f]{8})\b/

/** The whole state above the app, rebuilt from what is ours: a field that is not named here does not get there. */
export function shipWords(g: AppAgentState, r: ShipResult | undefined, step: string, asked: string | undefined): AppAgentState {
  const { needs, since, blank, open, job } = g
  const next = r?.next ?? g.next
  // The check that was stopped was removed since: what an earlier one said is not its result.
  const about = asked?.match(BEGAN)?.[1]
  const mine = r && (!about || about === r.id)
  const working = g.now !== undefined
  const at = g.last?.at ?? g.stopped
  const trouble = job?.trouble && { ...job.trouble, ...(job.trouble.why === 'limit' ? { text: 'Your agent has used up its allowance.' } : {}) }
  return {
    ...(needs ? { needs } : {}),
    ...(working ? { now: step } : {}),
    ...(since ? { since } : {}),
    ...(blank ? { blank } : {}),
    ...(next ? { next } : {}),
    ...(open ? { open } : {}),
    ...(job
      ? {
          job: {
            what: job.what,
            at: job.at,
            ...(job.item ? { item: job.item } : {}),
            ...(job.waits ? { waits: job.waits } : {}),
            ...(working && job.found ? { found: job.found } : {}),
            ...(trouble ? { trouble, ...(mine ? { result: r.text } : {}) } : {})
          }
        }
      : {}),
    // The last thing that was asked was a question of the person's: its answer is in the chat, and this says so.
    ...(!needs && !working && at
      ? { last: { text: r?.text ?? 'No check is kept here', at: r?.at ?? at, ...(r?.over === false ? { open: true as const } : {}), ...(!job || !asked || !BEGAN.test(asked) ? { answer: true as const } : {}) } }
      : {})
  }
}
