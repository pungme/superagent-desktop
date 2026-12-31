import { randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { agentOf } from '../shared/app-catalog'
import { jobState, openItems, pickedPlace, type GivenJob, type JobEvent } from '../shared/app-job'
import type { AppGiven, AppJobState, AppOpenItem, AppStarted } from '../shared/user-apps'
import { handIn, waiting } from './user-app-hand'
import { readData, type AppPaths } from './user-app-files'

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
  /** An app of ours that does something itself first: what its agent is told, and `done` once that is on its way. Undefined: as for every app. */
  begin?: (a: { id: string; catalogId: string | null }, given: AppGiven) => Promise<{ what: string; text: string; done?: () => void } | { why: string } | undefined>
  /** The button of an entry whose work belongs in a conversation of its own (AppStart.open.apart). */
  apart?: (id: string, item: string) => Promise<AppStarted>
  get: (key: string) => string | undefined
  set: (key: string, value: string) => void
  now: () => number
}
const keyOf = (id: string): string => `appJob:${id}`

/** One app's entries, read again only when they changed on disk. */
const seen = new Map<string, { at: number; size: number; data: Record<string, string> }>()
type Kept = { lists: (list: string) => Record<string, unknown>[]; picked: unknown; next: unknown; shown: unknown; blank: boolean }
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
    shown: one('check'),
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
  if (!a || !agent) return { ok: false, why: 'That app is gone.' }
  // Return pressed twice is one job.
  if (starting.has(id) || d.working(a.chatId)) return { ok: false, why: 'It is still on the last one. Stop it first, or wait.' }
  if (!d.online()) return { ok: false, why: 'No internet connection. Your agent needs one.', offline: true }
  starting.add(id)
  try {
    if (given.item && agent.start.open?.apart) return d.apart ? await d.apart(id, given.item) : { ok: false, why: 'That cannot be started from here.' }
    const { lists } = keptIn(d.paths(id))
    const own = given.again ? undefined : await d.begin?.(a, given)
    const job = given.again ? givenJob(id, d.get) : (own ?? prepare(a, given, d, lists))
    if (!job) return { ok: false, why: 'There is nothing to start on yet.' }
    if ('why' in job) return { ok: false, why: job.why }
    const { what, text, item } = job as GivenJob
    const now: GivenJob = { what, text, ...(item ? { item } : {}), at: d.now(), had: lists(agent.start.found.list).length }
    const before = d.get(keyOf(id))
    d.set(keyOf(id), JSON.stringify(now))
    const sent = await d.send(a.chatId, now.text)
    if (sent.ok) {
      if (own && 'done' in own) own.done?.()
      return { ok: true }
    }
    // Never said to be running when it is not; what was typed is kept by the field.
    d.set(keyOf(id), before ?? '')
    return { ok: false, why: `Your agent could not start: ${sent.error}` }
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
    return x && { what: x.text, text: `${open?.say ?? say}\n\n${x.text}\n\n(It is in the app already, with the id ${x.id}.)`, item: x.id }
  }
  const words = (g.words ?? '').trim()
  const paths = (g.paths ?? []).slice(0, 50)
  const pages = choose?.includes('pages') ? (g.pages ?? []).filter((p) => /^https?:\/\/[^\s]{3,1500}$/i.test(p)).slice(0, 20) : []
  const given = [...paths, ...pages].join('\n')
  const action = g.action === undefined ? undefined : agent.actions?.find((x) => x.label === g.action)
  if (g.action !== undefined && !action) return undefined
  if (paths.length && !(action ? action.choose : choose) ) return { why: 'This app takes no files.' }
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
    note = `\n\n(It is in the app already, with the id ${item}.)`
  }
  return { what, text: [say, words, given].filter(Boolean).join('\n\n') + note, ...(item ? { item } : {}) }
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
  if (!agentOf(a)) return {}
  const { lists, picked, next, blank } = keptIn(p)
  const given = givenJob(a.id, get)
  const job = given && jobState(a, given, events(), lists, { ...o, stopped: o.stoppedAt >= given.at })
  // The one it is on, or that just stopped, has its own line.
  const open = openItems(a, lists, picked).filter((x) => !(job?.item === x.id && (o.working || job.trouble)))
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
