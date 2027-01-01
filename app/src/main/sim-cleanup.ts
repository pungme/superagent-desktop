import { hideIncognito } from './incognito-ids'
import { setSimAppActivity } from './sim-app-activity'
import { simHasWaiters, simWaiters, simWanted } from './sim-handoff'
import { APP_GRACE_MS, SimAppCleanup, knownStarts, sharedAppDevices, type AgentSpan } from './sim-app-cleanup-core'
import type { Stats } from 'fs'
import { stat } from 'fs/promises'
import { fileURLToPath } from 'url'
import { firstMessageAt } from './transcripts'
import { appCleanupSimctl } from './sim-app-command'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { clearedKey, getChat, getDb, kvGet, kvSet } from './store'
import {
  chatHoldingSimulator,
  chatsOnSimulator,
  isMirroring,
  openSimulators,
  releaseSimulatorClaims,
  releaseSimulatorHelpers,
  simOwners
} from './simulator'
import {
  SIM_TURN_IDLE_MS,
  roomForBoot,
  simulatorsNamedByCommands,
  simulatorsOfChat,
  usedByAnyone
} from './sim-idle'
import { healthLog } from './health'
import { yesNoButtons } from './yes-no-dialog'
import {
  SIM_WARM_MS,
  WARM_OWNER,
  forgetWarm,
  isWarm,
  markWarm,
  mayStayWarm,
  shortForWarm,
  warmRoom,
  warmSimulators,
  warmStep
} from './sim-warm'
import { xcodeMayUse } from '../shared/sim-commands'
import { createdSims, forgetCreated, madeSims, noteAdopted, setStockNames } from './sim-created'
import { POOL_NAMES, madeByAgents, prunePlan } from '../shared/sim-pool'
import { claimsToRelease } from '../shared/sim-claims'
import { LOAD_POLICY, simBootCap } from '../shared/load-policy'
import { loadSample, macMemory } from './conductor-load'
import { cleanupWanted } from './cleanup-mode'
import { whileStaysOff } from './sim-gate'
import { emptyLeftTrash, emptyTrash, takeOut, trimmableBytes } from './sim-trim'
import { TRIM_KEEP_WORDS, trimAsk, trimKeep, type TrimContext, type TrimKeep } from '../shared/sim-trim'
import {
  IDLE_MS,
  autoCleanup,
  describeSimulators,
  simulatorsToSleep,
  type PlanContext,
  type SimInfo,
  type SimRow
} from '../shared/sim-cleanup'

/**
 * Simulators agents create and never delete (2 to 14 GB each; 16 of them were 95 GB).
 * Settings → Simulators lists them for clearing by hand; with "Clear out unused
 * simulators" on (the default), ones that appeared after Superagent's first look, are
 * shut down, held by no conversation and unused for a week go by themselves. What was
 * there at the first look is the person's and is only removed by hand.
 *
 * `sim.` keys are main-owned (shared/kv-owned.ts): only these handlers write them.
 */

const run = promisify(execFile)
const BASELINE_KEY = 'sim.baseline'
const KEEP_KEY = 'sim.keep'
const AUTO_KEY = 'sim.autoClean'
const EVERY_MS = 6 * 60 * 60 * 1000
const FIRST_MS = 3 * 60 * 1000

export function autoCleanOn(): boolean {
  return kvGet(AUTO_KEY) !== '0'
}

/** Every device simctl knows, unavailable ones included, with size and last use. */
export async function scanSimulators(timeout = 30_000): Promise<SimInfo[]> {
  const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', '--json'], {
    timeout,
    maxBuffer: 16 * 1024 * 1024
  })
  const parsed = JSON.parse(stdout) as {
    devices: Record<
      string,
      { udid: string; name: string; state: string; dataPathSize?: number; lastUsedAt?: string }[]
    >
  }
  const out: SimInfo[] = []
  for (const list of Object.values(parsed.devices))
    for (const d of list) {
      const at = d.lastUsedAt ? Date.parse(d.lastUsedAt) : NaN
      out.push({
        udid: d.udid,
        name: d.name,
        state: d.state,
        sizeBytes: d.dataPathSize ?? 0,
        lastUsedAt: Number.isNaN(at) ? null : at
      })
    }
  bootedNow = new Set(out.filter((d) => d.state === 'Booted').map((d) => d.udid))
  return out
}

/** The UDIDs there at the first look. Fixed then, so later ones count as created since. */
function baseline(devices: SimInfo[]): Set<string> {
  const saved = kvGet(BASELINE_KEY)
  if (saved) {
    try {
      return new Set(JSON.parse(saved) as string[])
    } catch {
      // fall through and take a new one
    }
  }
  // An empty scan is simctl failing, not a Mac with no simulators: do not fix a baseline on it.
  if (devices.length) kvSet(BASELINE_KEY, JSON.stringify(devices.map((d) => d.udid)))
  return new Set(devices.map((d) => d.udid))
}

function heldSet(devices: SimInfo[]): Set<string> {
  const held = new Set<string>()
  const shown = new Set(openSimulators().map((o) => o.udid))
  for (const d of devices) {
    const owner = chatHoldingSimulator(d.udid)
    if (!owner) continue
    // A conversation untouched for days, with no agent running, no longer needs its device.
    const chat = getChat(owner)
    const stale =
      !shown.has(d.udid) &&
      (!chat || (Date.now() - chat.updatedAt > IDLE_MS && !agentRunning(owner)))
    if (!stale) held.add(d.udid)
  }
  for (const u of shown) held.add(u)
  return held
}

/** The UDIDs the person marked Keep. */
function keptSet(): Set<string> {
  try {
    return new Set(JSON.parse(kvGet(KEEP_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

export function setSimKept(udid: string, on: boolean): string[] {
  const kept = keptSet()
  if (on) kept.add(udid)
  else kept.delete(udid)
  kvSet(KEEP_KEY, JSON.stringify([...kept]))
  return [...kept]
}

let stockNames: Set<string> | null = null
/**
 * The names of Apple's own device types ("iPhone 17", "iPad Pro 11-inch (M5)"), asked
 * once. A simulator named exactly so is a stock one. If simctl cannot say, nothing is
 * taken for stock: the auto clean-up then leaves everything alone, never deleting on a guess.
 */
async function stockSet(): Promise<{ names: Set<string>; known: boolean }> {
  if (stockNames) return { names: stockNames, known: true }
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devicetypes', '--json'], {
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024
    })
    const types = (JSON.parse(stdout) as { devicetypes?: { name: string }[] }).devicetypes ?? []
    const names = new Set(types.map((t) => t.name.trim().toLowerCase()).filter(Boolean))
    if (names.size) {
      stockNames = names
      setStockNames(names)
    }
    return { names, known: names.size > 0 }
  } catch {
    return { names: new Set(), known: false }
  }
}

async function context(devices: SimInfo[]): Promise<PlanContext & { stockKnown: boolean }> {
  const stock = await stockSet()
  return {
    now: Date.now(),
    held: heldSet(devices),
    kept: keptSet(),
    stock: stock.names,
    stockKnown: stock.known
  }
}

export interface SimCleanupState {
  rows: SimRow[]
  totalBytes: number
  auto: boolean
}

export async function simCleanupState(): Promise<SimCleanupState> {
  const devices = await scanSimulators()
  const rows = describeSimulators(devices, await context(devices))
  return { rows, totalBytes: rows.reduce((n, r) => n + r.sizeBytes, 0), auto: autoCleanOn() }
}

/** Delete these, skipping any that is running or held at this moment. */
export async function deleteSimulators(
  udids: string[]
): Promise<{ deleted: number; freedBytes: number; skipped: number }> {
  const devices = await scanSimulators()
  const ctx = await context(devices)
  const rows = new Map(describeSimulators(devices, ctx).map((r) => [r.udid, r]))
  let deleted = 0
  let freedBytes = 0
  let skipped = 0
  for (const udid of udids) {
    const row = rows.get(udid)
    if (!row || !row.removable) {
      skipped++
      continue
    }
    try {
      await run('xcrun', ['simctl', 'delete', udid], { timeout: 120_000 })
      deleted++
      freedBytes += row.sizeBytes
      healthLog(
        `simulator deleted ${row.name} (${udid.slice(0, 8)}) ${Math.round(row.sizeBytes / 1e6)} MB`
      )
    } catch {
      skipped++
    }
  }
  return { deleted, freedBytes, skipped }
}

/** The automatic pass. Returns what it removed, for the log and tests. */
export async function autoCleanSimulators(): Promise<SimRow[]> {
  const devices = await scanSimulators()
  const ctx = await context(devices)
  if (!autoCleanOn() || !ctx.stockKnown) return []
  const gone = autoCleanup(devices, ctx)
  if (gone.length) {
    const r = await deleteSimulators(gone.map((g) => g.udid))
    healthLog(`simulator clean-up removed ${r.deleted} (${Math.round(r.freedBytes / 1e6)} MB)`)
  }
  return gone
}

// --- booted and left: shut down once unused ---------------------------------

/**
 * Whether a conversation's agent is in the middle of a turn. Set by index.ts (the
 * companion log knows; importing it here would pull the agents into this module).
 * Until it is set, every agent counts as working: nothing is shut down blind.
 */
let agentRunning: (chatId: string) => boolean = () => true
export function setSimAgentProbe(fn: (chatId: string) => boolean): void {
  agentRunning = fn
}
/** The agent is in the middle of a turn (sim-handoff.ts asks the same question). A test it left running is found by `namedByCommands`. */
export const isAgentBusy = (chatId: string): boolean => agentRunning(chatId)

/** Not in a test run (COVE_USER_DATA) unless the test asks, and behind the clean-up switch. */
export function idleRulesOn(): boolean {
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_SIM_IDLE !== '1') return false
  return autoCleanOn()
}

/**
 * Simulators someone is using right now, beyond what the rules in sim-idle see: one whose any user
 * (its owner, or another conversation sharing it) is mid-turn. And Apple's Simulator.app being open
 * at all means a person (or Xcode's Run) may be using any of them: Superagent's own pane never opens
 * it, so then nothing is shut down by itself.
 */
function busyWithAnyUser(udid: string): boolean {
  return usedByAnyone(chatsOnSimulator(udid), agentRunning)
}
async function simulatorAppOpen(): Promise<boolean> {
  try {
    await run('pgrep', ['-x', 'Simulator'], { timeout: 5_000 })
    return true // pgrep exits 0 when it found one
  } catch (e) {
    // exit 1: none running. Anything else: cannot tell, so assume someone is using it.
    return (e as { code?: number }).code !== 1
  }
}

/**
 * Simulators that a running command (an xcodebuild test left in the background) really uses. `off`: the
 * ones switched off, where only a certain use counts (shared/sim-commands.ts).
 */
export async function namedByCommands(
  udids: string[],
  off?: ReadonlySet<string>
): Promise<Set<string>> {
  if (!udids.length) return new Set()
  try {
    const { stdout } = await run('ps', ['-Ao', 'args'], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 })
    return simulatorsNamedByCommands(stdout.split('\n'), udids, off)
  } catch {
    // Cannot tell: count them all as in use rather than shut one down under a test.
    return new Set(udids.map((u) => u.toUpperCase()))
  }
}

export async function shutDown(udid: string, why: string, devices: SimInfo[]): Promise<void> {
  releaseSimulatorHelpers(udid)
  await run('xcrun', ['simctl', 'shutdown', udid], { timeout: 60_000 }).catch(() => {})
  idleSince.delete(udid)
  forgetWarm(udid)
  const name = devices.find((d) => d.udid === udid)?.name ?? udid.slice(0, 8)
  healthLog(`simulator ${name} (${udid.slice(0, 8)}) shut down: ${why}`)
}

/**
 * A finished agent's simulator stays on for the next agent (sim-warm.ts): its claim goes, the device does
 * not. False when it may not (it grew too large, someone shares or watches it, memory is short): then the
 * caller shuts it down as before. With no room for both the oldest left on before it goes off, unless a command
 * (a test) runs on it: then that one stays and this one may not. `named` is the caller's `namedByCommands`, asked for
 * `withWarm(…)`. No waiting in here, so what the caller just checked still holds.
 */
export function leaveWarm(
  udid: string,
  chatId: string | null,
  devices: SimInfo[],
  named: ReadonlySet<string>
): boolean {
  if (!idleRulesOn() || isMirroring(udid) || !mayStayWarm(udid, devices)) return false
  const room = warmRoom(macMemory())
  if (!room) return false
  if (chatsOnSimulator(udid).some((c) => c !== chatId)) return false
  // One an agent took since is that agent's, and only the note was old.
  const before = warmSimulators()
    .map((w) => devices.find((d) => d.udid.toUpperCase() === w.udid && d.udid !== udid))
    .filter((d): d is SimInfo => d?.state === 'Booted' && !chatHoldingSimulator(d.udid))
  const tooMany = Math.max(0, before.length + 1 - room)
  const replaced = before.filter((d) => !named.has(d.udid.toUpperCase())).slice(0, tooMany)
  if (replaced.length < tooMany) return false
  releaseSimulatorHelpers(udid)
  releaseSimulatorClaims(udid)
  idleSince.delete(udid)
  markWarm(udid)
  void endAppsOn(udid)
  for (const d of replaced) void shutDown(d.udid, 'another one was left on after it', devices)
  const name = devices.find((d) => d.udid === udid)?.name ?? udid.slice(0, 8)
  healthLog(`simulator ${name} (${udid.slice(0, 8)}) left on for the next agent`)
  return true
}

/** These, and those left on for the next agent: what to ask `namedByCommands` before `leaveWarm`. */
export function withWarm(udids: string[]): string[] {
  const have = new Set(udids.map((u) => u.toUpperCase()))
  return [...udids, ...warmSimulators().map((w) => w.udid).filter((u) => !have.has(u))]
}

/** The apps the last agent left running on it, so the next one finds the home screen. Apple's own stay. */
async function endAppsOn(udid: string): Promise<void> {
  try {
    const { stdout } = await run('xcrun', ['simctl', 'spawn', udid, 'launchctl', 'list'], {
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024
    })
    for (const [, app] of stdout.matchAll(/UIKitApplication:([\w.-]+)\[/g)) {
      if (app.startsWith('com.apple.')) continue
      // The next agent may have it already, and this may be the app it just started.
      if (!isWarm(udid) || chatHoldingSimulator(udid)) return
      // One that will not end leaves the others to be ended.
      await run('xcrun', ['simctl', 'terminate', udid, app], { timeout: 20_000 }).catch(() => {})
    }
  } catch {
    // it went off meanwhile, or simctl cannot say: the app stays, as it did before
  }
}

const idleSince = new Map<string, number>()

/**
 * Shut down the simulators conversations booted and left: no pane shows them, no command
 * names them, and their agent's turn ended three minutes ago (sim-idle.ts; a new turn
 * starts the wait again). Each holds a whole iOS; left alone they ran into the thousands
 * of processes. Behind the same switch as the clean-up ("Clear out unused simulators").
 */
export async function sleepIdleSimulators(now = Date.now()): Promise<string[]> {
  if (!idleRulesOn()) return []
  const devices = await scanSimulators()
  // Claims nobody needs any more go every minute, so no device stays "in use" for good.
  void releaseStaleClaims(devices, now).catch(() => [])
  const booted = devices.filter((d) => d.state === 'Booted').map((d) => d.udid)
  if (!booted.length) {
    idleSince.clear()
    forgetWarm()
    return []
  }
  if (await simulatorAppOpen()) return []
  const named = await namedByCommands(booted)
  for (const u of booted) if (busyWithAnyUser(u)) named.add(u.toUpperCase())
  const gone = simulatorsToSleep({
    booted,
    ownerOf: (udid) => chatHoldingSimulator(udid),
    baseline: baseline(devices),
    // On screen means frames are going to a pane, not that a conversation once opened it.
    shown: new Set(booted.filter((u) => isMirroring(u) || named.has(u.toUpperCase()))),
    agentRunning,
    idleSince,
    now,
    idleMs: SIM_TURN_IDLE_MS
  })
  for (const udid of gone) await shutDown(udid, "its agent's turn ended 3 minutes ago", devices)
  for (const warm of warmSimulators()) {
    const step = warmStep({
      warm,
      booted,
      owned: !!chatHoldingSimulator(booted.find((u) => u.toUpperCase() === warm.udid) ?? warm.udid),
      inUse: named.has(warm.udid) || booted.some((u) => u.toUpperCase() === warm.udid && isMirroring(u)),
      short: shortForWarm(macMemory()),
      now
    })
    if (step === 'forget') forgetWarm(warm.udid)
    if (step === 'restart') markWarm(warm.udid, now)
    if (step === 'off') {
      const udid = booted.find((u) => u.toUpperCase() === warm.udid)!
      await shutDown(
        udid,
        now - warm.since < SIM_WARM_MS
          ? 'the Mac is short of memory'
          : 'no agent wanted it for 10 minutes',
        devices
      )
      gone.push(udid)
    }
  }
  return gone
}

/**
 * Before an agent boots `udid`: keep to MAX_BOOTED (sim-idle.ts) by shutting down the least
 * recently used simulator whose agent is idle. Returns a sentence for the tool's reply when
 * the cap could not be kept (every other one in use), else ''.
 */
export async function makeRoomForBoot(udid: string, chatId?: string): Promise<string> {
  if (!idleRulesOn()) return ''
  const started = Date.now()
  let last = { over: false, booted: 0 }
  try {
    for (;;) {
      last = await roomOnce(udid, chatId)
      if (!last.over) break
      // Room to spare: the wait only put off a boot that came anyway. Of 182 in four days 17 ended early, and
      // 256 agents lost the device they were waiting to start (2026-12-25).
      if (loadSample().busy !== true && !shortForWarm(macMemory())) break
      // Past the cap: wait like an iOS build does (the gate's view lists it), re-checking as other
      // agents' simulators go idle; after maxWaitMs it boots anyway.
      if (Date.now() - started >= LOAD_POLICY.maxWaitMs || process.env.VITEST) break
      if (chatId) bootWaiters.set(chatId, bootWaiters.get(chatId) ?? started)
      await new Promise((r) => setTimeout(r, BOOT_RECHECK_MS))
    }
  } catch {
    return ''
  } finally {
    if (chatId) bootWaiters.delete(chatId)
  }
  const waited = Date.now() - started
  const note =
    waited > 10_000
      ? `Waited ${Math.round(waited / 1000)} s for another simulator to go idle. `
      : ''
  return last.over
    ? `${note}${last.booted} simulators are already booted and in use, so this makes ${last.booted + 1}: each is a whole iOS and slows the Mac. Shut this one down (or let it go idle) as soon as you are done.`
    : note
}

/** One look: shut down what may go to keep to the cap; `over` when it could not. */
async function roomOnce(udid: string, chatId?: string): Promise<{ over: boolean; booted: number }> {
  const devices = await scanSimulators()
  const booted = devices.filter((d) => d.state === 'Booted').map((d) => d.udid)
  if (await simulatorAppOpen()) return { over: false, booted: booted.length }
  const named = await namedByCommands(booted)
  for (const u of booted) if (busyWithAnyUser(u)) named.add(u.toUpperCase())
  const busy = loadSample().busy === true
  // One left on for the next agent takes no place while the Mac has room for it (sim-warm.ts).
  const spare = !busy && !shortForWarm(macMemory())
  const owned = new Map(simOwners.entries().map(([u, o]) => [u.toUpperCase(), o.at]))
  const room = roomForBoot(
    {
      booted: booted.filter(
        (u) => !(spare && u !== udid && isWarm(u) && !chatHoldingSimulator(u))
      ),
      ownerOf: (u) => chatHoldingSimulator(u) ?? (isWarm(u) ? WARM_OWNER : null),
      baseline: baseline(devices),
      mirroring: isMirroring,
      generating: (c) => c !== WARM_OWNER && agentRunning(c),
      inUse: named,
      lastUsed: (u) =>
        owned.get(u.toUpperCase()) ?? devices.find((d) => d.udid === u)?.lastUsedAt ?? 0,
      selfChat: chatId,
      max: simBootCap(busy)
    },
    udid
  )
  for (const u of room.shutDown)
    await shutDown(u, 'room for another (one simulator booted at a time)', devices)
  return { over: room.over, booted: booted.length - room.shutDown.length }
}

const BOOT_RECHECK_MS = 5_000
/** Agents whose simulator boot waits for room: chatId → since. Shown in the gate's view. */
const bootWaiters = new Map<string, number>()
/** A simulator handoff waits for its holder (sim-handoff.ts): shown with the boot waits. */
export function noteSimWaiting(chatId: string, since: number): void {
  bootWaiters.set(chatId, bootWaiters.get(chatId) ?? since)
}
export function clearSimWaiting(chatId: string): void {
  bootWaiters.delete(chatId)
}
export function bootWaiting(): { chatId: string; since: number }[] {
  return [...bootWaiters].map(([chatId, since]) => ({ chatId, since }))
}

/** Booted simulators per owning conversation, from the last look (finished agents' leaks). */
let bootedNow = new Set<string>()
export function bootedByChat(): Map<string, number> {
  const out = new Map<string, number>()
  for (const u of bootedNow) {
    const c = chatHoldingSimulator(u)
    if (c) out.set(c, (out.get(c) ?? 0) + 1)
  }
  return out
}
export function bootedCount(): number {
  return bootedNow.size
}

export function chatFacts(chatId: string): { closed: boolean; done: boolean } {
  try {
    const r = getDb()
      .prepare('SELECT conductorClosedAt AS c, conductorState AS s FROM chats WHERE id = ?')
      .get(chatId) as { c: number | null; s: string | null } | undefined
    return { closed: r?.c != null, done: r?.s === 'done' }
  } catch {
    return { closed: false, done: false }
  }
}

/**
 * Let go of claims nobody needs (shared/sim-claims.ts): a finished, closed or vanished conversation's, and
 * a long-idle one's (30 min, agent not working, device shut down and not shown). Without this every
 * device stayed "in use by" a conversation for good and no clean-up could touch it (21 shut-down
 * simulators, 2026-11-30). Returns the devices released.
 */
export async function releaseStaleClaims(devices?: SimInfo[], now = Date.now()): Promise<string[]> {
  const list = devices ?? (await scanSimulators().catch(() => [] as SimInfo[]))
  if (!list.length) return []
  const exists = new Set(list.map((d) => d.udid.toUpperCase()))
  const claims = new Map<string, { udid: string; chatId: string; at: number }>()
  for (const [udid, o] of simOwners.entries())
    if (exists.has(udid.toUpperCase()))
      claims.set(`${udid}:${o.chatId}`, { udid, chatId: o.chatId, at: o.at })
  for (const o of openSimulators())
    if (exists.has(o.udid.toUpperCase()) && !claims.has(`${o.udid}:${o.chatId}`))
      claims.set(`${o.udid}:${o.chatId}`, {
        udid: o.udid,
        chatId: o.chatId,
        at: getChat(o.chatId)?.updatedAt ?? 0
      })
  const out = claimsToRelease({
    claims: [...claims.values()],
    booted: new Set(list.filter((d) => d.state !== 'Shutdown').map((d) => d.udid.toUpperCase())),
    exists: (id) => !!getChat(id),
    closed: (id) => chatFacts(id).closed,
    done: (id) => chatFacts(id).done,
    generating: agentRunning,
    shown: isMirroring,
    now
  })
  const released = new Set<string>()
  for (const c of out) {
    releaseSimulatorClaims(c.udid)
    released.add(c.udid)
    healthLog(`simulator claim released: ${c.udid.slice(0, 8)} (chat ${c.chatId.slice(0, 8)})`)
  }
  return [...released]
}

/**
 * Keep the pool and nothing else (shared/sim-pool.ts): one iPhone 17, one iPad Pro 11, one iPhone Duo,
 * reused by every agent. Stale claims are released first; then devices the agents made (a numbered copy,
 * a name of their own, or one Superagent created) beyond the pool that are shut down, unused and not
 * marked Keep are deleted, and the pool's devices are renamed to the pool's names. The person's own
 * devices are never touched. Returns what went.
 */
export async function sweepExtraSimulators(): Promise<{ deleted: string[]; renamed: string[] }> {
  const none = { deleted: [] as string[], renamed: [] as string[] }
  if (!idleRulesOn() || process.env.VITEST) return none
  const devices = await scanSimulators().catch(() => [] as SimInfo[])
  if (!devices.length) return none
  const stock = await stockSet()
  // Without Apple's names nothing is known to be the person's: do nothing rather than guess.
  if (!stock.known) return none
  await releaseStaleClaims(devices)
  const created = createdSims()
  forgetCreated([...created].filter((u) => !devices.some((d) => d.udid.toUpperCase() === u)))
  const kept = keptSet()
  const inUse = new Set(
    devices
      .filter(
        (d) => chatHoldingSimulator(d.udid) !== null || isMirroring(d.udid) || kept.has(d.udid)
      )
      .map((d) => d.udid.toUpperCase())
  )
  const owned = new Map(simOwners.entries().map(([u, o]) => [u.toUpperCase(), o.at]))
  const plan = prunePlan(
    devices,
    (d) => madeByAgents(d, created, stock.names),
    inUse,
    (u) => owned.get(u.toUpperCase()) ?? devices.find((d) => d.udid === u)?.lastUsedAt ?? 0
  )
  const out = { deleted: [] as string[], renamed: [] as string[] }
  for (const d of plan.remove) {
    try {
      await run('xcrun', ['simctl', 'delete', d.udid], { timeout: 120_000 })
      forgetCreated([d.udid])
      simOwners.forgetDevice(d.udid)
      out.deleted.push(d.name)
      healthLog(`simulator ${d.name} (${d.udid.slice(0, 8)}) deleted: beyond the pool, unused`)
    } catch {
      // still booting or busy: next sweep
    }
  }
  for (const r of plan.rename) {
    // After the deletes, so the pool's name is free.
    try {
      await run('xcrun', ['simctl', 'rename', r.udid, r.name], { timeout: 30_000 })
      noteAdopted(r.udid)
      out.renamed.push(r.name)
    } catch {
      // next sweep
    }
  }
  return out
}

// --- grown large inside: the rebuildable part goes (shared/sim-trim.ts) -------

const TRIMMED_KEY = 'sim.trimmed'
function trimmedAt(): Record<string, number> {
  try {
    return JSON.parse(kvGet(TRIMMED_KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}

/**
 * Every device with why it is left alone now (null: it may be cleared), and whether the person may be asked about
 * it. `turnOf`: the agent whose turn just ended; its own claim does not count. Read-only.
 */
export async function trimPlan(
  why: TrimContext['why'],
  turnOf: string | null = null
): Promise<{ device: SimInfo; keep: TrimKeep | null; ask: ReturnType<typeof trimAsk>; ours: boolean }[]> {
  const devices = await scanSimulators()
  const stock = await stockSet()
  const created = createdSims()
  const off = new Set(devices.filter((d) => d.state === 'Shutdown').map((d) => d.udid.toUpperCase()))
  const inUse = await namedByCommands(
    devices.map((d) => d.udid),
    off
  )
  // Stricter than the clean-up's own `heldSet`: any claim at all, however old, counts.
  const held = new Set(
    devices
      .filter((d) => chatHoldingSimulator(d.udid, turnOf) !== null || isMirroring(d.udid))
      .map((d) => d.udid.toUpperCase())
  )
  for (const o of openSimulators()) if (o.chatId !== turnOf) held.add(o.udid.toUpperCase())
  const at = trimmedAt()
  const ctx: TrimContext = {
    now: Date.now(),
    held,
    inUse,
    kept: new Set([...keptSet()].map((u) => u.toUpperCase())),
    ours: (d) => stock.known && madeByAgents(d, created, stock.names),
    trimmedAt: (u) => at[u.toUpperCase()] ?? null,
    why
  }
  return devices.map((device) => {
    const keep = trimKeep(device, ctx)
    return { device, keep, ask: trimAsk(device, keep, ctx), ours: ctx.ours(device) }
  })
}

let trimming: Promise<unknown> | null = null
/** One at a time. Only the looks and the move, which take a moment; the deleting comes after. */
async function alone<T>(work: () => Promise<T>): Promise<T> {
  while (trimming) await trimming
  const mine = work()
  trimming = mine.catch(() => undefined).finally(() => (trimming = null))
  return mine
}

interface MovedOut {
  device: SimInfo
  /** Its folder in the trash. */
  to: string
}

/**
 * Look once more and move the previews and logs out, with every start of the device held back (sim-gate.ts). Nothing
 * is awaited between that look and the move, so nobody can take it in between either. null: in use, or nothing there.
 */
async function moveOut<P extends { keep: TrimKeep | null; device: SimInfo }>(
  udid: string,
  look: () => Promise<P | undefined>,
  still: () => boolean = () => true
): Promise<MovedOut | { keep: TrimKeep | null } | null> {
  return whileStaysOff(udid, async () => {
    const now = await look()
    if (!now) return null
    if (now.keep !== null || !still()) return { keep: now.keep }
    const to = takeOut(udid)
    if (!to) return null
    kvSet(TRIMMED_KEY, JSON.stringify({ ...trimmedAt(), [udid.toUpperCase()]: Date.now() }))
    return { device: now.device, to }
  })
}

/** Deletes what was moved out: gigabytes, so never while a claim or a start waits for it. */
async function emptyOut({ device, to }: MovedOut): Promise<number> {
  const freed = await emptyTrash(to)
  healthLog(
    `simulator ${device.name} (${device.udid.slice(0, 8)}) cleared of wallpaper previews and logs: ${Math.round(freed / 1e6)} MB`
  )
  return freed
}

/**
 * Clear the wallpaper previews and system logs of the simulators that grew large and are free. Every
 * device is judged again right before its turn, on a fresh list. While Apple's Simulator.app is open a person may
 * be about to start one: then none. Not before the person said yes to the clean-up agent (cleanup-mode.ts).
 *
 * `atTurnEnd`: this one device, just switched off for the agent whose turn ended and not yet handed on. Answers
 * as soon as the move is done, so the claim is let go before the deleting starts.
 */
export async function trimSimulators(
  why: TrimContext['why'],
  atTurnEnd: { udid: string; chatId: string } | null = null
): Promise<{ names: string[]; freedBytes: number }> {
  const out = { names: [] as string[], freedBytes: 0 }
  if (process.env.COVE_USER_DATA || !cleanupWanted()) return out
  if (trimming && !atTurnEnd) return out
  if (why !== 'manual' && !idleRulesOn()) return out
  const moved = await alone(async () => {
    const done: MovedOut[] = []
    if (await simulatorAppOpen()) return done
    const plan = (): ReturnType<typeof trimPlan> => trimPlan(why, atTurnEnd?.chatId)
    const first = (await plan()).filter(
      // One outside the pool (iPhone 17 Pro) goes only through its row on the card, not with Clean now either.
      (p) => p.keep === null && p.ours && (!atTurnEnd || p.device.udid.toUpperCase() === atTurnEnd.udid.toUpperCase())
    )
    for (const { device } of first) {
      const m = await moveOut(
        device.udid,
        async () => (await plan()).find((p) => p.device.udid === device.udid),
        // Its next turn started meanwhile: the device is that turn's.
        () => !atTurnEnd || !isAgentBusy(atTurnEnd.chatId)
      ).catch(() => null)
      if (m && 'to' in m) done.push(m)
    }
    return done
  })
  out.names = moved.map((m) => m.device.name)
  const empty = async (): Promise<void> => {
    for (const m of moved) out.freedBytes += await emptyOut(m)
  }
  if (atTurnEnd) void empty().catch(() => undefined)
  else {
    await empty()
    await emptyLeftTrash()
  }
  return out
}

export interface SimToAsk {
  udid: string
  name: string
  /** What clearing gives back, not the size of the whole device. */
  bytes: number
  sizeBytes: number
  switchOff: boolean
}

/** The large ones only the person can decide about (trimAsk). Read-only. */
export async function simulatorsToAsk(): Promise<SimToAsk[]> {
  if (process.env.COVE_USER_DATA) return []
  const out: SimToAsk[] = []
  for (const { device, ask } of await trimPlan('manual').catch(() => [])) {
    if (!ask) continue
    const bytes = await trimmableBytes(device.udid)
    if (bytes >= 1e9)
      out.push({ udid: device.udid, name: device.name, bytes, sizeBytes: device.sizeBytes, switchOff: ask === 'switch-off' })
  }
  return out
}

/** The person ticked it on the card. Judged again before the switch and again before the move. */
export async function switchOffAndClear(udid: string): Promise<{ freed: number } | { refused: string }> {
  if (process.env.COVE_USER_DATA) return { refused: 'this is a test run' }
  const moved = await alone(async () => {
    const look = async (): Promise<Awaited<ReturnType<typeof trimPlan>>[number] | undefined> =>
      (await trimPlan('manual')).find((p) => p.device.udid === udid)
    const before = await look()
    if (!before) return { refused: 'it is gone' }
    if (!before.ask) return { refused: before.keep ? TRIM_KEEP_WORDS[before.keep] : 'it was cleared recently' }
    if (before.ask === 'switch-off') await shutDown(udid, 'the person said so on the clean-up card', [before.device])
    const m = await moveOut(udid, look)
    if (m && 'to' in m) return m
    return { refused: m?.keep ? TRIM_KEEP_WORDS[m.keep] : 'it is being started, or there was nothing to clear' }
  })
  return 'to' in moved ? { freed: await emptyOut(moved) } : moved
}

/** A conversation closed or deleted: it lets go of its simulators now, unless a pane shows one. One stays warm. */
export async function shutDownSimulatorsOf(chatId: string): Promise<string[]> {
  if (!idleRulesOn()) return []
  const devices = await scanSimulators().catch(() => [] as SimInfo[])
  const booted = devices.filter((d) => d.state === 'Booted').map((d) => d.udid)
  if (await simulatorAppOpen()) return []
  const named = await namedByCommands(booted)
  // Not one another conversation still shares, nor one a running command (a test) names.
  const gone = simulatorsOfChat(chatId, booted, (u) => chatHoldingSimulator(u), isMirroring).filter(
    (u) => !named.has(u.toUpperCase()) && !chatsOnSimulator(u).some((c) => c !== chatId)
  )
  for (const udid of gone)
    if (!leaveWarm(udid, chatId, devices, named))
      await shutDown(udid, 'its conversation was closed', devices)
  void releaseStaleClaims().catch(() => [])
  void sweepExtraSimulators().catch(() => undefined)
  return gone
}

/**
 * Which running simulators `chatId` (an agent) may turn off: its own, those of conversations whose
 * agent is not running, and unowned (leaked) ones. Never a simulator a RUNNING agent holds, so no
 * dialog is needed. `blocked` are those, with the running conversations holding them.
 */
export function planShutDownAll(
  running: { udid: string; name: string }[],
  chatId: string | null,
  holders: (udid: string) => string[],
  isRunning: (chatId: string) => boolean
): { mine: { udid: string; name: string }[]; blocked: { name: string; chats: string[] }[] } {
  const mine: { udid: string; name: string }[] = []
  const blocked: { name: string; chats: string[] }[] = []
  for (const d of running) {
    const busy = holders(d.udid).filter((c) => c !== chatId && isRunning(c))
    if (busy.length) blocked.push({ name: d.name, chats: busy })
    else mine.push(d)
  }
  return { mine, blocked }
}

async function shutDownDevices(list: { udid: string; name: string }[]): Promise<string[]> {
  const done: string[] = []
  for (const d of list) {
    releaseSimulatorHelpers(d.udid)
    forgetWarm(d.udid)
    await run('xcrun', ['simctl', 'shutdown', d.udid], { timeout: 60_000 }).then(
      () => done.push(d.name),
      () => {}
    )
  }
  return done
}

/**
 * sim_shutdown_all from an agent: turns off its own simulators and the ones nobody (or no running
 * agent) holds, without a dialog. A running agent's simulator is never touched, and is named in
 * `skipped`. The caller's own stays on for the next agent and is named in `kept` (sim-warm.ts), unless
 * `allOff`: the person asked for it.
 */
export async function shutDownAllSimulators(
  chatId: string | null = null,
  allOff = false
): Promise<{ done: string[]; skipped: string[]; kept: string[] }> {
  const devices = await scanSimulators()
  const running = devices.filter((d) => d.state === 'Booted' || d.state === 'Booting')
  const { mine, blocked } = planShutDownAll(
    running,
    chatId,
    (u) => chatsOnSimulator(u),
    (c) => agentRunning(c)
  )
  const kept: string[] = []
  // One nobody owns is the person's or a leak: off as before. One a command still uses too.
  const one =
    mine.find((d) => chatId && chatHoldingSimulator(d.udid) === chatId) ??
    mine.find((d) => isWarm(d.udid))
  if (!allOff && one) {
    const holder = chatHoldingSimulator(one.udid)
    const named = await namedByCommands(withWarm([one.udid]))
    const free = !named.has(one.udid.toUpperCase())
    if (holder ? free && leaveWarm(one.udid, holder, devices, named) : isWarm(one.udid))
      kept.push(one.name)
  }
  // The others left on stay too (a test may run on one); `leaveWarm` turned off what it had no room for.
  const stays = (d: { udid: string }): boolean =>
    !allOff && (d === one ? kept.length > 0 : isWarm(d.udid) && !chatHoldingSimulator(d.udid))
  const done = await shutDownDevices(mine.filter((d) => !stays(d)))
  healthLog(
    `sim_shutdown_all: ${done.length} off, ${blocked.length} left to running agents, ${kept.length} left on for the next`
  )
  return { done, skipped: blocked.map((b) => b.name), kept }
}

/**
 * The person's own "turn off all simulators" button: the one place that may stop running agents'
 * work, so it asks first and names the conversations affected in plain words.
 */
export async function shutDownAllSimulatorsForUser(
  ask: (names: string[], affected: string[]) => Promise<boolean> = askShutDownAll
): Promise<{ done: string[]; declined: boolean }> {
  const devices = await scanSimulators()
  const running = devices.filter((d) => d.state === 'Booted' || d.state === 'Booting')
  if (!running.length) return { done: [], declined: false }
  const affected = new Set<string>()
  for (const d of running)
    for (const c of chatsOnSimulator(d.udid))
      if (agentRunning(c)) affected.add(getChat(c)?.title || 'A conversation')
  if (
    !(await ask(
      running.map((d) => d.name),
      [...affected]
    ))
  )
    return { done: [], declined: true }
  return { done: await shutDownDevices(running), declined: false }
}

/**
 * "Delete these simulators", for an agent the person asked to. Only ones the clean-up
 * rules call removable (never running, held, kept or Apple's own) and only after the
 * person's yes on a card (mcp.ts), at the Mac or on the phone.
 */
export async function deleteSimulatorsWithConsent(
  ask: (names: string[]) => Promise<boolean>
): Promise<{ deleted: number; freedBytes: number; declined: boolean; names: string[] }> {
  const devices = await scanSimulators()
  const ctx = await context(devices)
  if (!ctx.stockKnown) return { deleted: 0, freedBytes: 0, declined: false, names: [] }
  const rows = describeSimulators(devices, ctx).filter((r) => r.removable)
  if (!rows.length) return { deleted: 0, freedBytes: 0, declined: false, names: [] }
  const names = rows.map((r) => r.name)
  if (!(await ask(names))) return { deleted: 0, freedBytes: 0, declined: true, names }
  const r = await deleteSimulators(rows.map((x) => x.udid))
  return { ...r, declined: false, names }
}

/** What the question says: every one by name, since they go for good. */
export function deleteSimulatorsText(names: string[]): string {
  return (
    `Delete ${names.length} unused simulator${names.length === 1 ? '' : 's'} for good.\n` +
    'Shut down, not in use by any conversation, not marked Keep. Their apps and data go.\n\n' +
    names.join('\n')
  )
}

async function askShutDownAll(names: string[], affected: string[]): Promise<boolean> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const ask = yesNoButtons('Cancel', ['Turn them all off'])
  const options = {
    type: 'question' as const,
    ...ask.options,
    message: `Turn off ${names.length} running simulator${names.length === 1 ? '' : 's'}?`,
    detail:
      (affected.length
        ? `This stops the work of ${affected.length} running conversation${affected.length === 1 ? '' : 's'}:\n${affected.slice(0, 8).join('\n')}${affected.length > 8 ? `\n… and ${affected.length - 8} more` : ''}`
        : 'No conversation is working in them right now.') +
      '\n\n' +
      names.slice(0, 12).join('\n') +
      (names.length > 12 ? `\n… and ${names.length - 12} more` : '')
  }
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options)
  return ask.picked(response) === 0
}

/** Only shared pool devices Superagent made itself (sim-created.ts); neither a familiar name nor adoption counts. */
const APP_UNCERTAIN_KEY = 'sim.appCleanupUncertain'
const APP_OWNERS_KEY = 'sim.appOwners'
let appCleaner: SimAppCleanup | null = null
const startedAt = Date.now()
/** This long after its last turn an agent that did not say how it stands may still wait for the person. */
const OPEN_END_MS = 24 * 60 * 60_000
interface OwnerRow { c: number | null; s: string | null; at: number }
const OWNER_COLUMNS = 'conductorClosedAt AS c, conductorState AS s, updatedAt AS at'
/** Just started: agents that were cut off are being resumed and do not show as working yet. */
const starting = (now: number): boolean => now - startedAt < APP_GRACE_MS
function ownerActive(chatId: string, r: OwnerRow | undefined, now: number): boolean {
  if (isAgentBusy(chatId) || simWanted(chatId)) return true
  if (!r || r.c != null || r.s === 'done') return false
  if (r.s === 'waiting' || r.s === 'needs-you' || r.s === 'ready') return true
  // An ordinary chat saves no state, and a stopped or parked agent may have ended on a question.
  return !(now - r.at >= OPEN_END_MS)
}
/** Its apps on a shared simulator stay: it works, waits for something or somebody, or that cannot be told. */
export function appOwnerActive(chatId: string, now = Date.now()): boolean {
  if (starting(now)) return true
  try {
    return ownerActive(chatId, getDb().prepare(`SELECT ${OWNER_COLUMNS} FROM chats WHERE id = ?`).get(chatId) as OwnerRow | undefined, now)
  } catch {
    return true
  }
}
/** Every agent whose apps stay now: the possible owners of an app nobody is known for. Null: cannot be told. */
export function activeAppOwners(now = Date.now()): string[] | null {
  if (starting(now)) return null
  try {
    const rows = getDb().prepare(`SELECT id, ${OWNER_COLUMNS} FROM chats`).all() as (OwnerRow & { id: string })[]
    return rows.filter((r) => ownerActive(r.id, r, now)).map((r) => r.id)
  } catch {
    return null
  }
}
/**
 * When they began and had their last turn, for whom that is known; whoever is in a turn or wants a simulator is left
 * out, and so counts. A chat began with the earlier of its first message and its first event: a message edited and sent
 * again carries a new time, and its events stay. Without both it is not known. Read only when an app of unknown owner
 * turns up.
 */
export function appOwnerSpans(chatIds: string[]): Map<string, AgentSpan> {
  const out = new Map<string, AgentSpan>()
  try {
    // rowid: the order they were made in.
    const rows = getDb()
      .prepare(
        `SELECT id, updatedAt AS at, (SELECT ts FROM chat_events WHERE chatId = chats.id ORDER BY seq LIMIT 1) AS event
         FROM chats ORDER BY rowid`
      )
      .all() as { id: string; at: number; event: number | null }[]
    const starts = knownStarts(rows.map(({ id, event }) => {
      const message = event && !kvGet(clearedKey(id)) ? firstMessageAt(id) : null
      return { id, first: message && event ? Math.min(message, event) : null }
    }))
    const wanted = new Set(chatIds)
    for (const { id, at } of rows)
      if (wanted.has(id) && !isAgentBusy(id) && !simWanted(id)) out.set(id, { began: starts.get(id) ?? null, last: at > 0 ? at : null })
  } catch (e) {
    healthLog(`sim app cleanup: when agents worked is not known: ${String(e)}`)
    out.clear()
  }
  return out
}
const appFolder = async (bundle: string): Promise<Stats | null> => {
  const folder = /^.*\/Containers\/Bundle\/Application\/[0-9A-F-]{36}(?=\/)/i.exec(fileURLToPath(bundle))?.[0]
  return folder ? stat(folder) : null
}
/** When it was last changed: whether every install makes a new folder is not certain. */
export async function appChangedAt(bundle: string): Promise<number | null> {
  try {
    const s = await appFolder(bundle)
    return s && Math.max(s.mtimeMs, s.ctimeMs)
  } catch {
    return null
  }
}
/** When the folder of an installed app was made. A folder changed before it was made was copied here: not known. */
export async function appInstalledAt(bundle: string): Promise<number | null> {
  try {
    const s = await appFolder(bundle)
    if (!s) return null
    return s.birthtimeMs > 0 && s.birthtimeMs <= Date.now() + 1000 && s.mtimeMs >= s.birthtimeMs - 1000 ? s.birthtimeMs : null
  } catch {
    return null
  }
}
function makeAppCleaner(uncertain: string[]): SimAppCleanup {
  return new SimAppCleanup({
  now: Date.now,
  unclaimed: (u, handoff) => !chatsOnSimulator(u).length && (handoff || (!isMirroring(u) && !simHasWaiters(u))),
  viewed: isMirroring,
  waiting: simWaiters,
  active: (chatId) => appOwnerActive(chatId),
  about: () => activeAppOwners(),
  spans: appOwnerSpans,
  installedAt: appInstalledAt,
  changedAt: appChangedAt,
  saveApps: (json) => kvSet(APP_OWNERS_KEY, hideIncognito(json)),
  unused: async (u, handoff) => {
    if (chatsOnSimulator(u).length || (!handoff && (isMirroring(u) || simHasWaiters(u)))) return false
    const devices = await scanSimulators(5_000)
    if (!sharedAppDevices(devices, madeSims()).some((d) => d.udid.toUpperCase() === u && d.state === 'Booted')) return false
    if (await simulatorAppOpen()) return false
    // Tests launched outside the ownership hooks: anything that may be on THIS device counts, and so does one that
    // does not say where it runs. Only pgrep's exit 1 proves absence; a failed look counts as in use.
    try { await run('pgrep', ['-x', 'DeviceHub|Device Hub|xctest'], { timeout: 5_000 }); return false }
    catch (e) { if ((e as { code?: number }).code !== 1) return false }
    // Last, so that nothing slow lies between it and the uninstall: a job started meanwhile is seen.
    try {
      const { stdout } = await run('ps', ['-wwAo', 'args'], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 })
      const lines = stdout.split('\n')
      return !lines.some((l) => xcodeMayUse(l, u)) && !simulatorsNamedByCommands(lines, [u]).size
    } catch { return false }
  },
  simctl: appCleanupSimctl,
  log: healthLog,
  saveUncertain: (udids) => kvSet(APP_UNCERTAIN_KEY, JSON.stringify(udids))
  }, uncertain, kvGet(APP_OWNERS_KEY) ?? undefined)
}

const appUnknownLogged = new Set<string>()
let appSweepRunning = false
/** Automatic, independent of disk-cleanup settings; never boots a device to clean it. */
export async function cleanLeftoverSimulatorApps(): Promise<void> {
  if (process.env.COVE_USER_DATA || appSweepRunning || !appCleaner) return
  appSweepRunning = true
  try {
    const all = await scanSimulators()
    const devices = sharedAppDevices(all, madeSims())
    for (const d of all) {
      if (Object.values(POOL_NAMES).includes(d.name) && !devices.includes(d) && !appUnknownLogged.has(d.udid)) {
        appUnknownLogged.add(d.udid)
        healthLog(`sim app cleanup kept ${d.name} (${d.udid}): shared ownership unknown or ambiguous`)
      }
    }
    for (const d of devices) {
      const gone = await appCleaner.sweep({ udid: d.udid, shared: true, booted: d.state === 'Booted' })
      if (gone.length) healthLog(`sim app cleanup removed ${gone.length} leftover apps from ${d.name}`)
    }
  } catch (e) {
    healthLog(`sim app cleanup skipped: ${String(e)}`)
  } finally { appSweepRunning = false }
}

let appTimer: NodeJS.Timeout | null = null
let sleepTimer: NodeJS.Timeout | null = null
const SLEEP_EVERY_MS = 60 * 1000

let timer: NodeJS.Timeout | null = null
/** Soon after launch (which also fixes the baseline), then every six hours. */
export function startSimCleanup(): void {
  if (timer) return
  if (process.env.COVE_USER_DATA) return
  try {
    const saved: unknown = JSON.parse(kvGet(APP_UNCERTAIN_KEY) ?? '[]')
    if (!Array.isArray(saved) || !saved.every((u) => typeof u === 'string')) throw new Error('unknown prior uninstall state')
    appCleaner = makeAppCleaner(saved)
    setSimAppActivity(appCleaner)
    void cleanLeftoverSimulatorApps()
    appTimer = setInterval(() => void cleanLeftoverSimulatorApps(), 15_000)
    appTimer.unref()
  } catch (e) { healthLog(`sim app cleanup disabled: ${String(e)}`) }
  const tick = (): void => {
    void autoCleanSimulators()
      .catch(() => [])
      .finally(() => {
        timer = setTimeout(tick, EVERY_MS)
        timer.unref()
      })
  }
  timer = setTimeout(tick, FIRST_MS)
  timer.unref()
  // Every minute: simulators conversations booted and left go after ten.
  sleepTimer = setInterval(() => void sleepIdleSimulators().catch(() => []), SLEEP_EVERY_MS)
  sleepTimer.unref()
  // Every ten minutes: simulators beyond the pool that Superagent made and nobody uses are deleted.
  extrasTimer = setInterval(() => void sweepExtraSimulators().catch(() => undefined), 10 * 60_000)
  extrasTimer.unref()
  // What a run that was cut off had already moved out, then every three minutes: the shared devices are
  // only free for moments, so a rarer look would keep missing them. Nearly always there is nothing to do.
  void emptyTrash()
  trimTimer = setInterval(() => void trimSimulators('auto').catch(() => undefined), 3 * 60_000)
  trimTimer.unref()
}
let trimTimer: NodeJS.Timeout | null = null
let extrasTimer: NodeJS.Timeout | null = null

export function registerSimCleanupIpc(): void {
  ipcMain.handle('sim:cleanup-state', () => simCleanupState().catch(() => null))
  ipcMain.handle('sim:cleanup-delete', (_e, udids: unknown) =>
    deleteSimulators(
      Array.isArray(udids) ? udids.filter((u): u is string => typeof u === 'string') : []
    )
  )
  ipcMain.handle('sim:cleanup-keep', (_e, udid: unknown, on: unknown) =>
    typeof udid === 'string' && /^[0-9A-F-]{36}$/i.test(udid)
      ? setSimKept(udid.toUpperCase(), on === true)
      : []
  )
  ipcMain.handle('sim:shutdown-all', () => shutDownAllSimulatorsForUser())
  ipcMain.handle('sim:cleanup-auto', (_e, on: unknown) => {
    kvSet(AUTO_KEY, on ? '1' : '0')
    return autoCleanOn()
  })
}
