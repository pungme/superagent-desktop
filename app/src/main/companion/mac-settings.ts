import { app } from 'electron'
import { cpus } from 'os'
import { z } from 'zod'
import type {
  MacSettingsMethod,
  RpcErrorCode,
  WireAccountsOrder,
  WireAwake,
  WireConnections,
  WireLimits,
  WireUpdate
} from '../../shared/companion-protocol'
import { AGENT_PROVIDERS, type AgentProvider } from '../../shared/agent-provider'
import { BATTERY_FLOORS } from '../../shared/battery-floor'
import { CLOUD_NAME, type CloudState } from '../../shared/cloud-cli'
import { SLOT_CHOICES } from '../../shared/heavy-jobs'
import { AGENT_CEILING_CHOICES, defaultSlots } from '../../shared/load-policy'
import {
  accountOrder,
  listAccounts,
  priorityList,
  reorderAccounts,
  setAccountOrder,
  setPriority,
  usesOwnPriority
} from '../accounts'
import { cloudStatus } from '../cloud-cli'
import { knownConnectors, listConnectors } from '../connectors'
import { governorSettings, saveGovernorSettings } from '../governor'
import {
  batteryFloor,
  LID_AT_THE_MAC,
  lidAwakeAllowed,
  lidAwakeEnabled,
  macHasLid,
  setBatteryFloor,
  setLidAwakeFromPhone
} from '../lid-awake'
import { mailStatus } from '../mail'
import { setNotifyPrefs } from '../notify-prefs'
import {
  createRoutine,
  deleteRoutine,
  listRoutineRuns,
  listRoutines,
  updateRoutineAndTell
} from '../routines'
import { installPrepared, prepareSkills, removeSkill } from '../skills'
import {
  addCalendarEvent,
  DESKTOP_WORKSPACE_ID,
  getDashboard,
  getWorkspace,
  listAllChats,
  listCalendarEvents,
  removeCalendarEvent,
  updateCalendarEvent
} from '../store'
import {
  checkForUpdateNow,
  installUpdateNow,
  updateReadyVersion,
  updateStatus
} from '../updater'
import { broadcastToWindows } from '../util'
import { isGenerating } from './log'
import { backgroundOfChat, subAgentsOfChat } from './reaper'
import type { RpcResult } from './rpc'

/**
 * Phone work package E, the answers of `mac.*`. Loaded with the first question (mac-settings-rpc.ts): it reaches into
 * most of main, which a session that never opens Settings has no use for.
 */
const id = z.string().min(1).max(200)
const idParam = z.object({ id })
const provider = z.enum(['claude', 'codex', 'antigravity'])
const notifications = z.object({ done: z.boolean().optional(), needsYou: z.boolean().optional() })

/** A day, or a minute of one, that is on the calendar (never 31 February). */
const real = (v: string): boolean => {
  const [y, m, d] = v.slice(0, 10).split('-').map(Number)
  const at = new Date(y, m - 1, d, 12)
  return at.getFullYear() === y && at.getMonth() === m - 1 && at.getDate() === d
}
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(real)
const when = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/)
  .refine(real)
const calendarList = z.object({ from: day, to: day })
const calendarSave = z
  .object({
    id: id.optional(),
    base: z.number().optional(),
    key: id.optional(),
    // Cut like the Mac's own (200 and 4000), never refused for length: an emoji counts double here.
    title: z.string().max(4000),
    start: when,
    end: when,
    allDay: z.boolean(),
    notes: z.string().max(80_000),
    color: z.string().max(200).nullable()
  })
  .refine((e) => (e.id || e.key) && e.start.includes('T') !== e.allDay && e.end.includes('T') !== e.allDay, 'an id or a key, and days or times')
const HEX = /^#[0-9a-fA-F]{6}$/
/** To `n`, never through the middle of an emoji. */
const cut = (v: string, n: number): string => v.slice(0, n).replace(/[\uD800-\uDBFF]$/, '')
const minutes = z.number().int().min(60).max(525_600)
const routineSave = z.union([
  z.object({ id, prompt: z.string().max(50_000).optional(), intervalMinutes: minutes.optional() }),
  z.object({ key: id, workspaceId: id, prompt: z.string().max(50_000), intervalMinutes: minutes })
])
const accountsOrder = z.union([
  z.object({ order: z.enum(['smart', 'manual']) }).strict(),
  z.object({ provider, ids: z.array(id).min(1).max(100) }).strict(),
  z.object({ line: z.array(id).max(300) }).strict(),
  z.object({}).strict()
])
const awake = z.object({
  on: z.boolean().optional(),
  floor: z
    .number()
    .refine((n) => BATTERY_FLOORS.includes(n))
    .optional()
})
const limits = z.object({
  holdBack: z.boolean().optional(),
  maxAgents: z.union([z.literal('none'), z.number().int().min(2).max(30)]).optional(),
  slots: z
    .union([
      z.enum(['auto', 'none']),
      z.number().refine((n) => (SLOT_CHOICES as readonly number[]).includes(n))
    ])
    .optional()
})
const updateInstall = z.object({ version: z.string().min(1).max(100) })
const statistics = z.object({ days: z.number().int().min(7).max(90) })
const skillPrepare = z.object({
  url: z.string().trim().min(1).max(2000),
  provider,
  workspaceId: id.optional()
})
const skillInstall = z.object({
  token: id,
  where: z.enum(['global', 'project']),
  onConflict: z.enum(['replace', 'keep-both', 'none'])
})
const skillRemove = z.object({
  name: z.string().min(1).max(200),
  scope: z.enum(['global', 'project']),
  kind: z.enum(['skill', 'command']),
  provider,
  workspaceId: id.optional()
})
const connections = z.object({ again: z.boolean().optional() })

const ok = (result: unknown = {}): RpcResult => ({ ok: true, result })
const fail = (code: RpcErrorCode, message: string): RpcResult => ({
  ok: false,
  error: { code, message }
})

/** What each "add" made, by the phone's own key: an answer lost on the way must not add it twice. */
const made = new Map<string, string>()
function remember(key: string, madeId: string): void {
  made.set(key, madeId)
  if (made.size > 300) made.delete(made.keys().next().value!)
}

function orderNow(): WireAccountsOrder {
  return {
    order: accountOrder(),
    custom: usesOwnPriority(),
    line: priorityList().map((a) => ({
      id: a.id,
      provider: a.provider,
      name: a.name,
      needsAuth: !!a.needsAuth
    })),
    accounts: Object.fromEntries(
      AGENT_PROVIDERS.map((p) => [p, listAccounts(p).map((a) => a.id)])
    ) as Record<AgentProvider, string[]>
  }
}

async function awakeNow(): Promise<WireAwake> {
  const on = lidAwakeEnabled()
  return {
    hasLid: await macHasLid(),
    on,
    needsMac: !on && !lidAwakeAllowed(),
    floor: batteryFloor(),
    floors: BATTERY_FLOORS
  }
}

function limitsNow(): WireLimits {
  const s = governorSettings()
  return {
    ...s,
    maxAgentChoices: [...AGENT_CEILING_CHOICES],
    slotChoices: [...SLOT_CHOICES],
    autoSlots: defaultSlots(cpus().length)
  }
}

function updateNow(): WireUpdate {
  const at = (chatId: string): boolean =>
    isGenerating(chatId) || backgroundOfChat(chatId) > 0 || subAgentsOfChat(chatId) > 0
  const chats = listAllChats()
  const ready = updateReadyVersion()
  const { state, next, percent, problem } = updateStatus()
  // A waiting update stays the news unless a newer one is being looked for or fetched.
  const busy = state === 'checking' || (state === 'downloading' && next !== ready)
  return {
    current: app.getVersion(),
    ready,
    state: ready && !busy ? 'ready' : state,
    next,
    percent: percent === undefined ? undefined : Math.round(percent),
    problem: ready && !busy ? undefined : problem,
    working: chats.filter((c) => at(c.id)).length,
    routines: listRoutines().filter((r) => r.lastRunStatus === 'running').length,
    incognito: chats.filter((c) => c.incognito).length
  }
}

// ---- connections: asking takes a CLI per answer, so what is known goes out at once ----

let cloud: CloudState[] | null = null
let asking: Promise<unknown> | null = null
let askedAt = 0
const CONNECTIONS_FRESH_MS = 5 * 60_000

const claudeAccounts = (): ReturnType<typeof listAccounts> =>
  listAccounts('claude').filter((a) => a.kind === 'login' || a.kind === 'config')

function askConnections(again: boolean): void {
  if (asking || (!again && Date.now() - askedAt < CONNECTIONS_FRESH_MS)) return
  const jobs = [
    cloudStatus().then((s) => (cloud = s)),
    ...claudeAccounts().map((a) => listConnectors(a.id, again))
  ]
  asking = Promise.allSettled(jobs).finally(() => {
    asking = null
    askedAt = Date.now()
  })
}

function connectionsNow(): WireConnections {
  const mail = mailStatus()
  const items: WireConnections['items'] = []
  if (mail.supported)
    items.push({
      id: 'mail',
      group: 'mac',
      name: 'Apple Mail',
      status: mail.connected ? 'connected' : 'off'
    })
  for (const c of cloud ?? []) {
    const who = [c.account, c.scope].filter(Boolean).join(' · ')
    items.push({
      id: `cloud-${c.provider}`,
      group: 'cloud',
      name: CLOUD_NAME[c.provider],
      status: !c.installed ? 'missing' : c.signedIn ? 'connected' : c.issue ? 'problem' : 'sign-in',
      ...(c.signedIn && who ? { detail: who } : {})
    })
  }
  const accounts = claudeAccounts()
  for (const a of accounts)
    for (const c of knownConnectors(a.id))
      items.push({
        id: `${a.id}:${c.name}`,
        group: 'claude',
        name: c.name,
        status:
          c.status === 'connected' ? 'connected' : c.status === 'needs-auth' ? 'sign-in' : 'problem',
        ...(accounts.length > 1 ? { detail: a.name } : {})
      })
  return { items, checking: !!asking }
}

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function answerMacSettings(method: string, params: unknown): Promise<RpcResult | null> {
  const bad = (e: z.ZodError): RpcResult => fail('bad-params', e.message)
  switch (method as MacSettingsMethod) {
    case 'mac.notifications': {
      const p = notifications.safeParse(params ?? {})
      if (!p.success) return bad(p.error)
      const asked = p.data.done !== undefined || p.data.needsYou !== undefined
      return ok(setNotifyPrefs(p.data, asked))
    }
    case 'mac.calendar': {
      const p = calendarList.safeParse(params)
      return p.success ? ok(listCalendarEvents(p.data.from, p.data.to)) : bad(p.error)
    }
    case 'mac.calendarSave': {
      const p = calendarSave.safeParse(params)
      if (!p.success) return bad(p.error)
      const { id: given, key, base, ...event } = p.data
      event.title = cut(event.title.trim(), 200)
      event.notes = cut(event.notes, 4000)
      if (event.end < event.start) return fail('bad-params', 'It ends before it starts.')
      const target = given ?? made.get(key!)
      const now = target ? listCalendarEvents().find((e) => e.id === target) : undefined
      // An agent may have written "blue": that one is kept. A new one is a hex colour, as the phone's own are.
      if (event.color !== null && !HEX.test(event.color) && (!target || (now && event.color !== now.color)))
        return fail('bad-params', 'Pick one of the colours.')
      if (!target) {
        const added = addCalendarEvent(event)
        remember(key!, added.id)
        broadcastToWindows('calendar:changed')
        return ok(added)
      }
      if (!now) return fail('gone', 'This event was deleted on the Mac.')
      if (base !== undefined && now.updatedAt !== base)
        return fail('gone', 'This event was changed on the Mac meanwhile. Open it again to see it as it is now.')
      const next = updateCalendarEvent(target, event)
      broadcastToWindows('calendar:changed')
      return ok(next)
    }
    case 'mac.calendarRemove': {
      const p = idParam.safeParse(params)
      if (!p.success) return bad(p.error)
      removeCalendarEvent(p.data.id)
      broadcastToWindows('calendar:changed')
      return ok()
    }
    case 'mac.routineSave': {
      const p = routineSave.safeParse(params)
      if (!p.success) return bad(p.error)
      if (p.data.prompt !== undefined && !p.data.prompt.trim())
        return fail('bad-params', 'Write what it should do first.')
      const target = 'id' in p.data ? p.data.id : made.get(p.data.key)
      if (target) {
        if (listRoutines().some((r) => r.id === target && r.appId))
          return fail('unavailable', 'The schedule of one of your own agents is changed on the Mac, above its page.')
        if (!updateRoutineAndTell(target, p.data))
          return fail('gone', 'This routine was deleted on the Mac.')
      } else if ('key' in p.data) {
        const ws = getWorkspace(p.data.workspaceId)
        if (!ws || ws.id === DESKTOP_WORKSPACE_ID) return fail('not-found', 'no such project')
        const r = createRoutine(
          ws.id,
          ws.path,
          p.data.prompt.trim(),
          p.data.intervalMinutes * 60_000
        )
        remember(p.data.key, r.id)
        broadcastToWindows('routines:changed')
        return ok(r)
      }
      return ok(listRoutines().find((r) => r.id === target))
    }
    case 'mac.routineRemove': {
      const p = idParam.safeParse(params)
      if (!p.success) return bad(p.error)
      deleteRoutine(p.data.id)
      broadcastToWindows('routines:changed')
      return ok()
    }
    case 'mac.routineRuns': {
      const p = idParam.safeParse(params)
      return p.success ? ok(listRoutineRuns(p.data.id)) : bad(p.error)
    }
    case 'mac.accountsOrder': {
      const p = accountsOrder.safeParse(params ?? {})
      if (!p.success) return bad(p.error)
      if ('order' in p.data) setAccountOrder(p.data.order)
      else if ('ids' in p.data) reorderAccounts(p.data.provider, p.data.ids)
      else if ('line' in p.data) setPriority(p.data.line)
      return ok(orderNow())
    }
    case 'mac.awake': {
      const p = awake.safeParse(params ?? {})
      if (!p.success) return bad(p.error)
      if (p.data.floor !== undefined) {
        setBatteryFloor(p.data.floor)
        broadcastToWindows('mac-settings:changed')
      }
      if (p.data.on !== undefined && p.data.on !== lidAwakeEnabled()) {
        if (p.data.on && !lidAwakeAllowed()) return fail('unavailable', LID_AT_THE_MAC)
        const r = await setLidAwakeFromPhone(p.data.on)
        if (!r.ok) return fail('unavailable', r.error)
      }
      return ok(await awakeNow())
    }
    case 'mac.limits': {
      const p = limits.safeParse(params ?? {})
      if (!p.success) return bad(p.error)
      if (Object.values(p.data).some((v) => v !== undefined)) {
        saveGovernorSettings({ ...governorSettings(), ...p.data })
        broadcastToWindows('mac-settings:changed')
      }
      return ok(limitsNow())
    }
    case 'mac.update':
      return ok(updateNow())
    case 'mac.updateCheck':
      checkForUpdateNow()
      return ok(updateNow())
    case 'mac.updateInstall': {
      const p = updateInstall.safeParse(params)
      if (!p.success) return bad(p.error)
      const ready = updateReadyVersion()
      if (!ready) return fail('unavailable', 'There is no update waiting on this Mac.')
      if (ready !== p.data.version)
        return fail('gone', `The Mac now has ${ready} waiting, not ${p.data.version}. Look again.`)
      // The answer leaves first: the restart closes this link.
      setTimeout(installUpdateNow, 700)
      return ok()
    }
    case 'mac.statistics': {
      const p = statistics.safeParse(params)
      return p.success ? ok(await getDashboard(p.data.days)) : bad(p.error)
    }
    case 'mac.skillPrepare': {
      const p = skillPrepare.safeParse(params)
      if (!p.success) return bad(p.error)
      const path = p.data.workspaceId ? getWorkspace(p.data.workspaceId)?.path : undefined
      const r = await prepareSkills(
        { kind: 'link', url: p.data.url },
        p.data.provider,
        path,
        'phone'
      )
      return !r || 'error' in r
        ? fail('unavailable', r?.error ?? "Couldn't read that skill.")
        : ok(r)
    }
    case 'mac.skillInstall': {
      const p = skillInstall.safeParse(params)
      if (!p.success) return bad(p.error)
      const r = await installPrepared(p.data.token, p.data.where, p.data.onConflict, 'phone')
      return 'error' in r ? fail('unavailable', r.error) : ok(r)
    }
    case 'mac.skillRemove': {
      const p = skillRemove.safeParse(params)
      if (!p.success) return bad(p.error)
      const path = p.data.workspaceId ? getWorkspace(p.data.workspaceId)?.path : undefined
      const { name, scope, kind } = p.data
      const r = await removeSkill({ name, scope, kind }, p.data.provider, path)
      return 'error' in r ? fail('unavailable', r.error) : ok()
    }
    case 'mac.connections': {
      const p = connections.safeParse(params ?? {})
      if (!p.success) return bad(p.error)
      askConnections(p.data.again === true)
      return ok(connectionsNow())
    }
    default:
      return null
  }
}
