import { powerMonitor } from 'electron'
import { z } from 'zod'
import type { RpcResult } from './rpc'
import { hasPendingGate, hookBus } from '../hooks'
import { conductorOfMain, conductorOfWorker } from '../conductor-store'
import { getChat, getDb, isIncognitoChat, kvDel, kvGet, kvSet } from '../store'
import { approvals } from '../pending-approvals'
import { conductorChangedStamp } from '../util'
import { freshBattery, latestBattery } from './battery'
import { connLog } from './conn-log'
import { AgentCpu } from './agent-cpu'
import { macCpu } from './cpu'
import { listDevices } from './devices'
import { protect, unprotect } from './identity'
import { generatingChats, logBus } from './log'
import { watchForSuspend } from './suspend-watch'
import {
  byProject,
  forPhone,
  short,
  WORK,
  WorkActivity,
  type WorkCount,
  type WorkCounts,
  type WorkItem,
  type WorkNeed,
  type WorkPush,
  type WorkRegistration,
  type WorkStandby
} from './work-activity'

/** work-activity.ts on this Mac: what is counted, and when it is looked at. */

/** Under `companion.`, which main alone writes (shared/kv-owned.ts) and test copies leave out. */
const KEY = 'companion.workActivity'
/** The phones that want a card when work begins. The same kind of name: it holds a key as well. */
const START_KEY = 'companion.workActivityStart'
/** Its first name. The window copied that one and wrote dropped card keys back. */
const OLD_KEY = 'cove.companion.workActivity'
/** A look is cheap when nothing changed, and only happens while a phone shows a card. */
const LOOK_MS = 5_000
const SURE_MS = 60_000
/** An open app draws its own card and asks again within this: until then the CPU is followed for it too. */
const ASKED_MS = 90_000
let askedAt = -Infinity

/** Every chat with a process of its own. */
let roots: () => Map<string, number[]> = () => new Map()
const agentCpu = new AgentCpu(() => roots())
/** What a project's Conductor and its agents use together. Undefined as long as one that works cannot be told. */
function projectCpu(working: WorkItem[]): (project: string) => number | undefined {
  const all = new Map<string, number | undefined>()
  const add = (project: string, chat: string, needed: boolean): void => {
    const c = agentCpu.percent(chat)
    if (c === undefined && !needed) return
    const sum = all.has(project) ? all.get(project) : 0
    all.set(project, c === undefined || sum === undefined ? undefined : sum + c)
  }
  const done = new Set<string>()
  for (const i of working) {
    if (i.state !== 'work' || done.has(i.chat)) continue
    done.add(i.chat)
    add(i.project, i.chat, true)
  }
  // Between two turns an agent's processes may run on. Of an incognito chat nothing is said.
  for (const chatId of roots().keys()) {
    if (done.has(chatId) || isIncognitoChat(chatId)) continue
    done.add(chatId)
    const project = conductorOfWorker(getDb(), chatId)?.workspaceId ?? getChat(chatId)?.workspaceId ?? ''
    add(project, chatId, false)
  }
  return (project) => {
    const c = all.get(project)
    return c === undefined ? undefined : Math.min(100, Math.round(c * 10) / 10)
  }
}

type ConductorTools = typeof import('../conductor-tools')
/** Large, and it imports the companion: loaded once, after it. Nothing is counted before. */
let conductor: Promise<ConductorTools> | null = null
let tools: ConductorTools | null = null
let work: WorkActivity | null = null

/** Since when each chat works, card or not: a card that starts later still knows. */
const started = new Map<string, { at: number; gone?: number }>()
function noteStarted(now: number): void {
  const busy = new Set(generatingChats().map(([chat]) => chat))
  for (const [chat, s] of started) {
    if (busy.has(chat)) continue
    s.gone ??= now
    if (now - s.gone >= WORK.settleMs) started.delete(chat)
  }
  for (const chat of busy) {
    const s = started.get(chat)
    if (s && (s.gone === undefined || now - s.gone < WORK.settleMs)) delete s.gone
    else started.set(chat, { at: now })
  }
}

/**
 * What the phone's list of decisions holds, the Conductors' agents at work, and every other chat with a
 * turn running (a project's own chat, the Conductor itself) or with a key's or a login's request still open
 * after it. An incognito chat is never spoken of.
 */
export function countWork(
  tools: Pick<ConductorTools, 'conductorOverview' | 'agentsAtWork' | 'needsThePerson'> &
    Partial<Pick<ConductorTools, 'promptSince' | 'promptsOf' | 'waitsForChecks'>>,
  /** Filled with who they are, for the taller card. */
  items: WorkItem[] = [],
  /** Filled with everything that waits for the person: as many as `needsYou` says, and what a tap opens. */
  needs: WorkNeed[] = [],
  /** Filled with both numbers by project ('' for chats outside any). */
  by: WorkCounts = new Map()
): WorkCount {
  const c: WorkCount = { needsYou: 0, working: 0, ready: 0 }
  const add = (project: string, n: number, q: number): void => {
    const c = by.get(project) ?? { n: 0, q: 0 }
    by.set(project, { ...c, n: c.n + n, q: c.q + q })
  }
  /** One agent's own list. Without one it adds nothing: no step is made up. */
  const addSteps = (project: string, done?: number, total?: number): void => {
    if (!total || done === undefined || done < 0 || done > total) return
    const c = by.get(project) ?? { n: 0, q: 0 }
    by.set(project, { ...c, d: (c.d ?? 0) + done, t: (c.t ?? 0) + total })
  }
  /** Who waits for the person keeps its list too. */
  const lists = new Map<string, { done?: number; total?: number }>()
  let waits = 0
  let checks = true
  let busy: { chat: string } | undefined
  let steps: { done: number; total: number } | undefined
  // Chats whose requests the list holds already: the Conductor's own is held inside its running turn.
  const listed = new Set<string>()
  for (const p of tools.conductorOverview()) {
    for (const { chatId, ...n } of tools.needsThePerson(p.workspaceId)) {
      listed.add(chatId)
      needs.push({ chat: chatId, project: p.workspaceId, ...n })
    }
    c.working += p.working
    add(p.workspaceId, p.working, 0)
    c.ready += p.ready ?? 0
    if (p.waiting) {
      waits += p.waiting
      checks &&= !!tools.waitsForChecks?.(p.workspaceId)
    }
    for (const a of tools.agentsAtWork(p.workspaceId)) {
      addSteps(p.workspaceId, a.done, a.total)
      lists.set(a.chatId, { done: a.done, total: a.total })
      if (a.state !== 'working') continue
      items.push({
        chat: a.chatId,
        project: p.workspaceId,
        title: a.title,
        state: 'work',
        at: started.get(a.chatId)?.at,
        done: a.done,
        total: a.total
      })
      busy ??= { chat: a.chatId }
      const { done, total } = a
      if (total && done !== undefined && done >= 0 && done <= total) steps ??= { done, total }
    }
  }
  const conductors: string[] = []
  const running = generatingChats()
  const staying = new Set(approvals.staying())
  const quiet = [...staying].filter((c) => !running.some(([r]) => r === c))
  for (const [chat, workspace] of [...running, ...quiet.map((c) => [c, getChat(c)?.workspaceId] as const)]) {
    // What the list holds of it is there already: the Conductor's own request is held inside its running turn.
    if (listed.has(chat) || isIncognitoChat(chat) || conductorOfWorker(getDb(), chat)) continue
    const main = !!conductorOfMain(getDb(), chat)
    const who = {
      chat,
      project: workspace ?? '',
      title: main ? 'Conductor' : getChat(chat)?.title || 'Chat',
      ...(main ? { main: true as const } : {})
    }
    if (staying.has(chat) || hasPendingGate(chat)) {
      const open = tools.promptsOf?.(chat) ?? []
      for (const p of open.length ? open : [{ at: tools.promptSince?.(chat) }])
        needs.push({ ...who, kind: 'permission', plain: true, ...p })
      continue
    }
    items.push({ ...who, state: 'work', at: started.get(chat)?.at })
    busy ??= { chat }
    if (main) conductors.push(who.project)
    else {
      c.working++
      add(who.project, 1, 0)
    }
  }
  // The app counts a Conductor's agents without the Conductor, so the card does too. Alone at work, it is the one.
  if (!c.working) {
    c.working = conductors.length
    for (const p of conductors) add(p, 1, 0)
  }
  c.needsYou = needs.length
  for (const n of needs) add(n.project, 0, 1)
  // One line for each who asks, with the first thing it waits for.
  const asks = new Map<string, WorkItem>()
  for (const { chat, project, title, kind, at, main } of needs) {
    const old = asks.get(chat)
    if (old && !(at !== undefined && (old.at === undefined || at < old.at))) continue
    asks.set(chat, {
      chat,
      project,
      title,
      state: 'ask',
      ...lists.get(chat),
      ...(kind && kind !== 'signIn' ? { kind } : {}),
      at,
      ...(main ? { main } : {})
    })
  }
  items.push(...asks.values())
  const open = needs[0] ?? busy
  return {
    ...c,
    waits: { waits, ...(waits && checks ? { checks: true as const } : {}) },
    ...(c.working === 1 && steps ? steps : {}),
    ...(open ? { chat: open.chat } : {}),
    ...(needs[0]?.request ? { request: needs[0].request } : {})
  }
}

function saved<T>(name: string): T[] {
  try {
    const raw = kvGet(name)
    return raw ? JSON.parse(unprotect(Buffer.from(raw, 'base64')).toString('utf8')) : []
  } catch {
    return [] // the keychain said no: the phone registers again when it is opened
  }
}

function keep(name: string, regs: unknown[]): void {
  kvSet(
    name,
    regs.length ? protect(Buffer.from(JSON.stringify(regs), 'utf8')).toString('base64') : ''
  )
}

export function startWorkActivity(
  push: (p: WorkPush) => boolean,
  onLink: (f: () => void) => void = () => undefined,
  /** The app is on that phone's screen. */
  open: (device: string) => boolean = () => false,
  /** Every chat with an agent of its own running, and that agent's processes. */
  processes?: () => Map<string, number[]>
): void {
  if (processes) roots = processes
  if (work) return
  kvDel(OLD_KEY)
  conductor = import('../conductor-tools')
  conductor.then(
    (t) => (tools = t),
    (e: Error) => connLog(`live activity: ${e.message}`)
  )
  let items: WorkItem[] = []
  let needs: WorkNeed[] = []
  let by: WorkCounts = new Map()
  noteStarted(Date.now())
  const w = (work = new WorkActivity(
    {
      count: () => countWork(tools!, (items = []), (needs = []), (by = new Map())),
      items: () => items,
      needs: () => needs,
      by: () => byProject(by, projectCpu(items)),
      finished: (chat, at) => tools!.finishedAt(chat, at),
      push,
      battery: latestBattery,
      cpu: () => macCpu.percent(),
      cpuOf: (chat) => agentCpu.percent(chat),
      paired: (id) => listDevices().some((d) => d.id === id),
      open,
      save: (regs) => keep(KEY, regs),
      saveStandby: (regs) => keep(START_KEY, regs)
    },
    saved<WorkRegistration>(KEY),
    saved<WorkStandby>(START_KEY)
  ))
  let stamp = -1
  let sure = 0
  let dirty = true
  let wasDue = false
  const look = (): void => {
    if (!tools) return
    // Asked each time, also with a card up: it notes that an app is open.
    const due = w.startDue()
    if (due && !wasDue) dirty = true
    wasDue = due
    if (w.active || due || Math.abs(Date.now() - askedAt) < ASKED_MS) {
      macCpu.look()
      void agentCpu.look()
    }
    if (!w.active && !due) return
    const s = conductorChangedStamp()
    const now = Date.now()
    if (!dirty && s === stamp && now - sure < SURE_MS) return
    stamp = s
    sure = now
    try {
      dirty = w.look()
    } catch {
      dirty = true // the store is busy or going: the next look says it
    }
  }
  logBus.on('busy', () => {
    noteStarted(Date.now())
    // An incognito chat is not counted, so it moves no time either.
    w.note(generatingChats().some(([chat]) => !isIncognitoChat(chat)))
    dirty = true
  })
  hookBus.on('approval', () => (dirty = true))
  // An answer moves nothing else when no turn runs in that chat.
  hookBus.on('approval-end', () => (dirty = true))
  setInterval(look, LOOK_MS).unref?.()
  powerMonitor.on('suspend', () => workActivityLeaving())
  powerMonitor.on('resume', () => {
    // The battery from before the sleep is not today's: read it, then speak.
    void freshBattery(true)
      .catch(() => undefined)
      .then(() => {
        dirty = true
        dirty = w.back()
      })
      .catch(() => undefined) // the next look says it
  })
  // The charger went in or out: known now, not at the next minute.
  const plug = (): void => {
    if (w.active)
      void freshBattery(true).then(
        () => (dirty = true),
        () => undefined
      )
  }
  powerMonitor.on('on-ac', plug)
  powerMonitor.on('on-battery', plug)
  onLink(() => {
    w.linked()
    dirty = true
  })
  watchForSuspend(() => w.jumped())
}

/** Is there a phone that shows a card? Then the battery is looked at, connected or not. */
export function workActivityCards(): number {
  return work?.active ? 1 : 0
}

/** This phone was removed on the Mac: its tokens and keys go now. */
export function workActivityRevoked(device: string): void {
  work?.forget(device, undefined, true)
}

/** Superagent quits: said while the relay link is still up. */
export function workActivityLeaving(): void {
  try {
    if (tools) work?.leaving()
  } catch {
    // the card says "Last seen" by itself
  }
}

const registerParams = z.object({
  token: z.string().regex(/^[0-9a-fA-F]{32,512}$/),
  env: z.enum(['production', 'sandbox']),
  key: z.string().refine((k) => Buffer.from(k, 'base64').length === 32),
  startedAt: z.number().positive().optional(),
  titles: z.boolean().optional()
})

const standbyParams = registerParams.pick({ token: true, env: true, key: true }).extend({
  id: z.string().regex(/^[0-9A-Za-z-]{1,64}$/),
  card: z.number().positive().optional(),
  hold: z.number().positive().optional()
})

/** `activity.*` (`workActivity` in WireMachine): the phone's Live Activity. */
export async function workActivityRpc(
  method: string,
  params: unknown,
  phone: string
): Promise<RpcResult | null> {
  if (!method.startsWith('activity.')) return null
  await conductor?.catch(() => undefined)
  if (!work || !tools)
    return { ok: false, error: { code: 'unavailable', message: 'not ready yet' } }
  if (!['activity.forget', 'activity.standby', 'activity.needs', 'activity.sessions'].includes(method)) await freshBattery().catch(() => undefined)
  switch (method) {
    case 'activity.facts':
      askedAt = Date.now()
      await Promise.all([macCpu.fresh(), agentCpu.fresh()])
      return {
        ok: true,
        result: forPhone(
          work.facts(),
          z.object({ titles: z.boolean() }).safeParse(params).data?.titles
        )
      }
    // What a tap on the card opens: the very things its number counted, as they are now. Over the encrypted link.
    case 'activity.needs': {
      const needs: WorkNeed[] = []
      countWork(tools, [], needs)
      return { ok: true, result: { needs } }
    }
    // Every session behind the card's rows, with its steps and its share of the Mac. Over the encrypted link too.
    case 'activity.sessions': {
      askedAt = Date.now()
      await Promise.all([macCpu.fresh(), agentCpu.fresh()])
      const items: WorkItem[] = []
      const by: WorkCounts = new Map()
      const { needsYou, working } = countWork(tools, items, [], by)
      const cpuOf = projectCpu(items)
      const mac = macCpu.percent()
      return {
        ok: true,
        result: {
          at: Date.now(),
          needsYou,
          working,
          ...(mac !== undefined ? { cpu: mac } : {}),
          projects: [...by].filter(([, c]) => c.n || c.q).map(([id, c]) => ({ id, ...c, c: cpuOf(id) })),
          sessions: items.map(({ chat, project, title, state, at, done, total, main }) => ({
            chat,
            project,
            title: short(title, 200),
            state,
            at,
            ...(total && done !== undefined && done >= 0 && done <= total ? { done, total } : {}),
            c: agentCpu.percent(chat),
            ...(main ? { main } : {})
          }))
        }
      }
    }
    case 'activity.register': {
      const p = registerParams.safeParse(params)
      if (!p.success || !phone)
        return { ok: false, error: { code: 'bad-params', message: 'bad activity' } }
      work.register({ device: phone, ...p.data })
      return { ok: true }
    }
    case 'activity.standby': {
      const p = standbyParams.safeParse(params)
      if (!p.success || !phone)
        return { ok: false, error: { code: 'bad-params', message: 'bad standby' } }
      work.standby({ device: phone, ...p.data })
      return { ok: true }
    }
    case 'activity.forget':
      work.forget(
        phone,
        z.object({ token: z.string() }).safeParse(params).data?.token,
        z.object({ all: z.literal(true) }).safeParse(params).success
      )
      return { ok: true }
    default:
      return null
  }
}
