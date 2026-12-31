import { randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute } from 'node:path'
import { agentOf, runsItself } from '../shared/app-catalog'
import { isMonth, monthWords } from '../shared/months'
import { countFound, howFar, jobState, onServer, openItems, pickedPlace, type GivenJob, type JobEvent } from '../shared/app-job'
import type { AppGiven, AppJobState, AppOpenItem, AppStarted } from '../shared/user-apps'
import { handIn, waiting } from './user-app-hand'
import { readData, type AppPaths } from './user-app-files'
import type { AppSteps } from './user-app-steps'

/**
 * The one action that puts an app's agent to work. It comes from Superagent's own field above the
 * app (AppStart.tsx), through this window's own channel; the app's page has no way here, and
 * nothing in a page, a hand-in or an agent's tool calls it. The agent gets the job as a message in
 * the app's chat, with that chat's agent and permissions: no new power.
 */
export interface StartDeps {
  app: (id: string) => { id: string; origin: string; catalogId: string | null; chatId: string } | undefined
  paths: (id: string) => AppPaths
  working: (chatId: string) => boolean
  online: () => boolean
  send: (chatId: string, text: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /** What this app does itself around a start. */
  steps?: (a: { origin: string; catalogId: string | null }) => AppSteps | undefined
  get: (key: string) => string | undefined
  set: (key: string, value: string) => void
  now: () => number
}
const keyOf = (id: string): string => `appJob:${id}`

/** One app's entries, read again only when they changed on disk. */
const seen = new Map<string, { at: number; size: number; data: Record<string, string> }>()
export type Kept = { lists: (list: string) => Record<string, unknown>[]; picked: unknown; next: unknown; month: unknown; blank: boolean }
export function keptIn(p: AppPaths): Kept {
  let data: Record<string, string> = {}
  try {
    const { mtimeMs: at, size } = statSync(p.data)
    const have = seen.get(p.data)
    data = have?.at === at && have.size === size ? have.data : readData(p)
    seen.set(p.data, { at, size, data })
  } catch {
    // Nothing kept yet.
  }
  const one = (key: string): unknown => {
    try {
      return JSON.parse(data[`d:${key}`] ?? 'null')
    } catch {
      return null
    }
  }
  return {
    lists: (list) => {
      const v = one(list)
      return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []
    },
    picked: one('picked'),
    next: one('next'),
    month: one('month'),
    blank: !Object.keys(data).some((k) => k.startsWith('d:') && !/^d:(taken|came|aside)$/.test(k) && Array.isArray(one(k.slice(2))) && (one(k.slice(2)) as unknown[]).length)
  }
}

export function givenJob(id: string, get: StartDeps['get']): GivenJob | undefined {
  try {
    const j = JSON.parse(get(keyOf(id)) ?? 'null') as GivenJob | null
    return j && typeof j.text === 'string' && typeof j.at === 'number' ? j : undefined
  } catch {
    return undefined
  }
}

const starting = new Set<string>()
export async function startApp(id: string, given: AppGiven, d: StartDeps): Promise<AppStarted> {
  const a = d.app(id)
  const agent = a && agentOf(a)
  if (!a || !agent) return { ok: false, why: 'That agent is gone.' }
  if (runsItself(a)) return { ok: false, why: 'It starts from its own button.' }
  // Return pressed twice is one job.
  if (starting.has(id) || d.working(a.chatId)) return { ok: false, why: 'It is still on the last one. Stop it first, or wait.' }
  if (!d.online()) return { ok: false, why: 'No internet connection. Your agent needs one.', offline: true }
  starting.add(id)
  const steps = d.steps?.(a)
  let ready = false
  /** It did not start: what `ready` set is put back. */
  const not = (r: AppStarted): AppStarted => {
    if (ready) steps?.over?.(id)
    return r
  }
  try {
    if (given.item && agent.start.open?.apart) return (await steps?.apart?.(id, given.item)) ?? { ok: false, why: 'That cannot be started from here.' }
    const kept = keptIn(d.paths(id))
    const { lists } = kept
    const no = steps?.ready && (await steps.ready(a, given, kept))
    if (no) return { ok: false, ...no }
    ready = true
    const own = !given.again && steps?.begin ? await steps.begin(a, given, kept) : undefined
    const job = given.again ? givenJob(id, d.get) : (own ?? prepare(a, given, d, lists))
    if (!job) return not({ ok: false, why: 'There is nothing to start on yet.' })
    if ('why' in job) return not({ ok: false, why: job.why })
    const { what, text, item } = job as GivenJob
    // "Try again" goes on with the same job: what came in during it was begun by it.
    const open = given.again ? (job as GivenJob).open : agent.start.open && openItems(a, lists).map((x) => x.id)
    const now: GivenJob = { what, text, ...(item ? { item } : {}), at: d.now(), had: countFound(agent.start, lists), ...(open ? { open } : {}) }
    const before = d.get(keyOf(id))
    d.set(keyOf(id), JSON.stringify(now))
    const sent = await d.send(a.chatId, now.text)
    if (sent.ok) {
      if (own && 'done' in own) own.done?.()
      return { ok: true }
    }
    // Never said to be running when it is not; what was typed is kept by the field.
    d.set(keyOf(id), before ?? '')
    return not({ ok: false, why: `Your agent could not start: ${sent.error}` })
  } catch (e) {
    console.error('[user-apps] could not start', a.catalogId, e)
    return not({ ok: false, why: 'It could not be started. Try again.' })
  } finally {
    starting.delete(id)
  }
}

function prepare(
  a: { id: string; origin: string; catalogId: string | null },
  g: AppGiven,
  d: StartDeps,
  lists: (list: string) => Record<string, unknown>[]
): Pick<GivenJob, 'what' | 'text' | 'item'> | { why: string } | undefined {
  const agent = agentOf(a)!
  const { say, open, choose } = agent.start
  if (g.item) {
    const x = open && openItems(a, lists).find((i) => i.id === g.item)
    return x && { what: x.text, text: `${open?.say ?? say}\n\n${x.text}\n\n(It is on your page already, with the id ${x.id}.)`, item: x.id }
  }
  if (agent.start.month && !g.follow && g.action === undefined) {
    const [folder] = g.paths ?? []
    if (!isMonth(g.month) || !folder || !isAbsolute(folder)) return { why: 'Choose a month and a folder first.' }
    if (!existsSync(folder)) return { why: `${basename(folder)} is not there any more.` }
    return { what: monthWords(g.month), text: `${say}\n\n${monthWords(g.month)}\n${folder}` }
  }
  const words = (g.words ?? '').trim()
  const paths = (g.paths ?? []).slice(0, 50)
  const pages = choose?.includes('pages') ? (g.pages ?? []).filter((p) => /^https?:\/\/[^\s]{3,1500}$/i.test(p)).slice(0, 20) : []
  const given = [...paths, ...pages].join('\n')
  const action = g.action === undefined ? undefined : agent.actions?.find((x) => x.label === g.action)
  if (g.action !== undefined && !action) return undefined
  if (paths.length && !(action ? action.choose : choose) ) return { why: 'This agent takes no files.' }
  const lost = paths.find((p) => !isAbsolute(p) || !existsSync(p))
  if (lost) return { why: `${basename(lost)} is not there any more.` }
  if (action) {
    if (!action.say) return undefined
    if (action.choose && !paths.length) return undefined
    return { what: action.label.replace(/…$/, ''), text: [action.say, paths.join('\n')].filter(Boolean).join('\n\n') }
  }
  if (!words && !given) return undefined
  if (words.length > 100_000) return { why: 'That is too long. Put it in a file and drop that here.' }
  const what = ((!(agent.start.many && given) && words.replace(/\s+/g, ' ')) || [...paths.map((p) => basename(p)), ...pages.map((p) => new URL(p).hostname.replace(/^www\./, ''))].join(', ')).slice(0, 300)
  if (g.follow) return { what, text: [words, given].filter(Boolean).join('\n\n') }
  let note = ''
  let item: string | undefined
  if (open?.typed && words) {
    item = `q-${randomBytes(4).toString('hex')}`
    const kept = handIn(d.paths(a.id), { say: 'Yours', mine: true, put: { [open.list]: [{ id: item, [open.text]: words }] } })
    if (!kept.ok) return kept
    note = `\n\n(It is on your page already, with the id ${item}.)`
  }
  return { what, text: [say, words, given].filter(Boolean).join('\n\n') + note, ...(item ? { item } : {}) }
}

/** The newest file the app keeps for this button (`AppAction.show`), if one is still there: only to be shown in its folder. */
export function shownFile(a: { origin: string; catalogId: string | null }, label: string, p: AppPaths): string | undefined {
  const show = agentOf(a)?.actions?.find((x) => x.label === label)?.show
  if (!show) return undefined
  return keptIn(p)
    .lists(show.list)
    .map((x) => String(x[show.where] ?? '').trim().replace(/^~(?=\/)/, homedir()))
    .reverse()
    .find((f) => isAbsolute(f) && !onServer(f) && existsSync(f))
}

/** What the agent says it is on (apps_hand_in's `doing`): better words than its last tool call. */
const doing = new Map<string, { text: string; at: number }>()
export function sayDoing(id: string, text: string, now = Date.now()): void {
  doing.set(id, { text: text.replace(/\s+/g, ' ').trim().slice(0, 100), at: now })
}

/** What the field above the app shows of it. */
export function startState(
  a: { id: string; origin: string; catalogId: string | null },
  events: () => JobEvent[],
  p: AppPaths,
  o: { working: boolean; online: boolean; stoppedAt: number; signIn?: { accountId: string; who: string } },
  get: StartDeps['get']
): { blank?: true; next?: string; job?: AppJobState; open?: AppOpenItem[]; picked?: { text: string; where: string }; now?: string } {
  if (!agentOf(a) || runsItself(a)) return {}
  const { lists, picked, next, blank } = keptIn(p)
  const given = givenJob(a.id, get)
  const job = given && jobState(a, given, events(), lists, { ...o, stopped: o.stoppedAt >= given.at })
  // The one it is on, or that just stopped, has its own line.
  const waits = openItems(a, lists, picked).filter((x) => !(job?.item === x.id && (o.working || job.trouble)))
  const answered = !given && waits.length > 0 && events().some((e) => e.kind === 'assistant')
  const open = waits.map((x) => ({ ...x, how: howFar(x.id, given, answered) }))
  const place = pickedPlace(a, lists, picked)
  const say = doing.get(a.id)
  return {
    // What waits to be taken in shows once the page is there.
    ...(blank && !waiting(p).length ? { blank: true as const } : {}),
    ...(agentOf(a)?.actions?.some((x) => x.label === next) ? { next: next as string } : {}),
    ...(job ? { job } : {}),
    ...(open.length ? { open } : {}),
    ...(place ? { picked: place } : {}),
    ...(o.working && say && given && say.at >= given.at ? { now: say.text } : {})
  }
}
