/**
 * The job a person gave an app with one action (Return, a folder, a file), read back from the app's
 * chat and its entries: what it is on, what it has found, why it stopped. Pure, for main and the tests.
 */
import { agentOf, type AppStart } from './app-catalog'
import { authFailureIn } from './auth-expired'
import { stepWords } from './app-agent-words'
import { isMonth, monthWords } from './months'
import { friendlyFailure, isNetworkFailure, isOfflineBubble } from './network-failure'
import type { AppJobState, AppOpenItem, AppTrouble } from './user-apps'

/** What was started, kept with the app (main/user-app-start.ts). */
export interface GivenJob {
  /** Short, for the person: the question, the folder's name, the button they pressed. */
  what: string
  /** The whole message, to start it again just as it was. */
  text: string
  at: number
  /** How many of what it finds were there before. */
  had: number
  /** The entry of the app it is about. */
  item?: string
  /** The entries that waited already when it began. */
  open?: string[]
}
export type JobEvent = { ts: number; kind: string; data: string }
type Lists = (list: string) => Record<string, unknown>[]

const read = (e: JobEvent): Record<string, unknown> => {
  try {
    return JSON.parse(e.data) as Record<string, unknown>
  } catch {
    return {}
  }
}
const LIMIT = /\b(usage limit|hit your [\w-]* ?limit|limit reached|quota|out of allowance)\b/i

/** Why it stopped without finishing, and the one thing that helps. Undefined: it finished. */
export function troubleOf(
  after: JobEvent[],
  o: { online: boolean; stopped: boolean; stoppedAt?: number; signIn?: { accountId: string; who: string } }
): AppTrouble | undefined {
  if (o.signIn) return { why: 'signin', text: `${o.signIn.who} is signed out.`, accountId: o.signIn.accountId }
  const end = after.findLast((e) => e.kind === 'turn_end')
  // Stopped before a word came back, or in the middle: some runs still end that turn as a good one, a moment later.
  const cut = o.stopped && (!after.some((e) => e.kind === 'assistant') || (!!o.stoppedAt && !!end && end.ts >= o.stoppedAt))
  const ended = !!end && read(end).ok !== false && !cut
  if (o.stopped && !ended) return { why: 'stopped', text: 'You stopped it.' }
  const said = after
    .filter((e) => e.kind === 'notice')
    .map((e) => String(read(e).text ?? ''))
    .join('\n')
  // A limit may also come as the agent's own last words, in a turn that ends well.
  const last = after.findLast((e) => e.kind === 'assistant')
  const words = last ? String(read(last).text ?? '') : ''
  const limit = [said, words.length < 300 ? words : ''].find((t) => LIMIT.test(t))
  if (limit) {
    const until = /resets?\s+([^\n.·⚠]{3,80})/i.exec(limit.replace(/\s*Your message is still[\s\S]*/, ''))?.[1]?.trim()
    return { why: 'limit', text: `Your agent has used up its allowance${until ? `. It resets ${until}` : ''}.` }
  }
  if (ended) return undefined
  if (authFailureIn(said)) return { why: 'signin', text: 'Your agent is not signed in.' }
  if (!o.online || OFFLINE.test(said) || said.split('\n').some(isNetworkFailure)) return { why: 'offline', text: 'No internet connection.' }
  if (/^(⚠\s*)?Provider disconnected/m.test(said)) return { why: 'failed', text: 'Your agent stopped before it was done.' }
  const error = said.split('\n').find((l) => l.startsWith('⚠') || / Paused /.test(l))
  const short = error?.replace(/^⚠\s*/, '').replace(/\s*(Your message is still| Paused ).*$/, '')
  return { why: 'failed', text: short ? (friendlyFailure(short) ?? short).slice(0, 160) : 'It stopped before it was done.' }
}

const OFFLINE = /^(⚠\s*)?(Connection recovery paused|API Error: Connection error)/m
/** Superagent brings a cut-off agent back by itself (main/model-recovery.ts): said while that goes on. */
function waitsFor(after: JobEvent[], online: boolean): string | undefined {
  if (!online) return 'No internet connection. It goes on by itself when you are back online.'
  const cut = after.findLastIndex((e) => e.kind === 'notice')
  if (cut < 0 || after.slice(cut).some((e) => e.kind === 'tool' || e.kind === 'assistant')) return undefined
  const said = String(read(after[cut]).text ?? '')
  if (isOfflineBubble(said) || OFFLINE.test(said)) return 'It could not reach the internet. Trying again by itself.'
  return /Reconnecting automatically/.test(said) ? 'Your agent was cut off. Trying again by itself.' : undefined
}

/** What it did for this job, in plain words: the same thing twice running is one line; its hand-ins show in the app. */
function stepsOf(after: JobEvent[]): { text: string; done: boolean }[] {
  const ended = new Set(after.filter((e) => e.kind === 'tool_result').map((e) => read(e).toolId))
  const steps: { text: string; done: boolean }[] = []
  for (const e of after) {
    if (e.kind !== 'tool') continue
    const text = stepWords(e.data)
    if (/^(Working on it|Putting its work|Looking at what is in)/.test(text)) continue
    const done = ended.has(read(e).id)
    const have = steps.findIndex((s) => s.text === text)
    if (have >= 0) steps.splice(have, 1)
    steps.push({ text, done })
  }
  return steps.slice(-4)
}

/** How many of what it finds are there. */
export const countFound = ({ found: { list, having } }: AppStart, lists: Lists): number =>
  having ? lists(list).filter((x) => x[having]).length : lists(list).length

/** The job as the person sees it. Nothing once the chat has gone on to something else. */
export function jobState(
  a: { origin: string; catalogId: string | null },
  job: GivenJob,
  events: JobEvent[],
  lists: Lists,
  o: { working: boolean } & Parameters<typeof troubleOf>[1]
): AppJobState | undefined {
  const start = agentOf(a)?.start
  const after = events.filter((e) => e.ts >= job.at)
  const asked = after.filter((e) => e.kind === 'user' && !String(read(e).text ?? '').startsWith('[Superagent]'))
  if (!start || asked.length > 1) return undefined
  const n = Math.max(0, countFound(start, lists) - job.had)
  const last = start.over && lists(start.over.list).filter((x) => Math.abs(Number(x.at) - job.at) < 10_000).sort((x, y) => Number(y.at) - Number(x.at))[0]
  const cut = last?.[start.over!.field] === start.over?.is && last ? { why: 'stopped' as const, text: o.stopped ? 'You stopped it.' : 'It stopped before the end.' } : undefined
  const trouble = o.working ? undefined : (troubleOf(after, o) ?? cut)
  const steps = o.working ? stepsOf(after) : []
  const waits = o.working ? waitsFor(after, o.online) : undefined
  return {
    what: job.what,
    at: job.at,
    ...(n ? { found: `${n} ${n === 1 ? start.found.one : start.found.many}` } : {}),
    ...(job.item ? { item: job.item } : {}),
    ...(steps.length ? { steps } : {}),
    ...(waits ? { waits } : {}),
    ...(trouble ? { trouble } : {})
  }
}

/** Entries that wait for the agent, such as a question typed in an older version that never ran. The one picked in the page first, then the newest. */
export function openItems(a: { origin: string; catalogId: string | null }, lists: Lists, picked?: unknown): AppOpenItem[] {
  const open = agentOf(a)?.start.open
  if (!open) return []
  return lists(open.list)
    .filter((x) => x && typeof x.id === 'string' && !x[open.done] && String(x[open.text] ?? '').trim())
    .map((x) => ({ id: x.id as string, text: `${String(x[open.text]).replace(/\s+/g, ' ').trim().slice(0, 300)}${open.month && isMonth(x[open.month]) ? `, ${monthWords(x[open.month] as string).split(' ')[0]}` : ''}` }))
    .reverse()
    .sort((a, b) => Number(b.id === picked) - Number(a.id === picked))
}

/**
 * How far an entry with no result is. `begun`: the last job was about it, or it came in since that job began, so an
 * agent had it. `new`: nothing was ever done in this app. Otherwise only that there is no result is known.
 */
export function howFar(id: string, given: GivenJob | undefined, answered: boolean): AppOpenItem['how'] {
  if (!given) return answered ? 'open' : 'new'
  return given.item === id || (given.open && !given.open.includes(id)) ? 'begun' : 'open'
}

/** `//server/…` or `\\server\…`: only looking whether it is there would call that server, on Windows with the person's sign-in. */
export const onServer = (path: string): boolean => /^[\\/]{2}/.test(path)

/** Where the entry picked in the page is: a web address or a file on this Mac, nothing else. */
export function pickedPlace(a: { origin: string; catalogId: string | null }, lists: Lists, picked: unknown): { text: string; where: string } | undefined {
  const o = agentOf(a)?.opens
  const x = o && picked ? lists(o.list).find((x) => x.id === picked) : undefined
  const where = String((o && x?.[o.where]) ?? '').trim()
  return o && x && /^(https?:\/\/[^\s/]|~?\/)/i.test(where) && !onServer(where) && where.length < 2000 ? { text: String(x[o.text] ?? '').slice(0, 200), where } : undefined
}
