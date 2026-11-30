import { BrowserWindow, dialog, ipcMain } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { getChat, kvGet, kvSet } from './store'
import {
  chatHoldingSimulator,
  chatsOnSimulator,
  isMirroring,
  openSimulators,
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
import { createdSims, forgetCreated } from './sim-created'
import { extrasToDelete } from '../shared/sim-pool'
import { LOAD_POLICY, simBootCap } from '../shared/load-policy'
import { loadSample } from './conductor-load'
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
export async function scanSimulators(): Promise<SimInfo[]> {
  const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', '--json'], {
    timeout: 30_000,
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
    if (names.size) stockNames = names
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

/** Not in a test run (COVE_USER_DATA) unless the test asks, and behind the clean-up switch. */
function idleRulesOn(): boolean {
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
    await run('pgrep', ['-x', 'Simulator'])
    return true // pgrep exits 0 when it found one
  } catch (e) {
    // exit 1: none running. Anything else: cannot tell, so assume someone is using it.
    return (e as { code?: number }).code !== 1
  }
}

/** Simulators that a running command (an xcodebuild test left in the background) names. */
async function namedByCommands(udids: string[]): Promise<Set<string>> {
  if (!udids.length) return new Set()
  try {
    const { stdout } = await run('ps', ['-Ao', 'args'], { maxBuffer: 16 * 1024 * 1024 })
    return simulatorsNamedByCommands(stdout.split('\n'), udids)
  } catch {
    // Cannot tell: count them all as in use rather than shut one down under a test.
    return new Set(udids.map((u) => u.toUpperCase()))
  }
}

async function shutDown(udid: string, why: string, devices: SimInfo[]): Promise<void> {
  releaseSimulatorHelpers(udid)
  await run('xcrun', ['simctl', 'shutdown', udid], { timeout: 60_000 }).catch(() => {})
  idleSince.delete(udid)
  const name = devices.find((d) => d.udid === udid)?.name ?? udid.slice(0, 8)
  healthLog(`simulator ${name} (${udid.slice(0, 8)}) shut down: ${why}`)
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
  const booted = devices.filter((d) => d.state === 'Booted').map((d) => d.udid)
  if (!booted.length) {
    idleSince.clear()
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
    waited > 10_000 ? `Waited ${Math.round(waited / 1000)} s for another simulator to go idle. ` : ''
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
  const owned = new Map(simOwners.entries().map(([u, o]) => [u.toUpperCase(), o.at]))
  const room = roomForBoot(
    {
      booted,
      ownerOf: (u) => chatHoldingSimulator(u),
      baseline: baseline(devices),
      mirroring: isMirroring,
      generating: agentRunning,
      inUse: named,
      lastUsed: (u) =>
        owned.get(u.toUpperCase()) ?? devices.find((d) => d.udid === u)?.lastUsedAt ?? 0,
      selfChat: chatId,
      max: simBootCap(loadSample().busy === true)
    },
    udid
  )
  for (const u of room.shutDown) await shutDown(u, 'room for another (one simulator booted at a time)', devices)
  return { over: room.over, booted: booted.length - room.shutDown.length }
}

const BOOT_RECHECK_MS = 5_000
/** Agents whose simulator boot waits for room: chatId → since. Shown in the gate's view. */
const bootWaiters = new Map<string, number>()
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

/**
 * Simulators Superagent created that are beyond the pool (one iPhone, one iPad Pro, one iPhone Duo;
 * shared/sim-pool.ts) and that nobody uses are deleted. Only ones Superagent created (sim-created.ts):
 * the person's own devices are never listed. Returns how many went.
 */
export async function sweepExtraSimulators(): Promise<number> {
  if (!idleRulesOn() || process.env.VITEST) return 0
  const devices = await scanSimulators().catch(() => [] as SimInfo[])
  if (!devices.length) return 0
  const created = createdSims()
  forgetCreated([...created].filter((u) => !devices.some((d) => d.udid.toUpperCase() === u)))
  const inUse = new Set(
    devices
      .filter((d) => chatHoldingSimulator(d.udid) !== null || isMirroring(d.udid))
      .map((d) => d.udid.toUpperCase())
  )
  const extras = extrasToDelete(devices, created, inUse)
  let n = 0
  for (const d of extras) {
    try {
      await run('xcrun', ['simctl', 'delete', d.udid], { timeout: 120_000 })
      forgetCreated([d.udid])
      simOwners.forgetDevice(d.udid)
      n++
      healthLog(`simulator ${d.name} (${d.udid.slice(0, 8)}) deleted: beyond the pool, unused`)
    } catch {
      // still booting or busy: next sweep
    }
  }
  return n
}

/** A conversation closed or deleted: its simulators go now, unless a pane shows one. */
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
  for (const udid of gone) await shutDown(udid, 'its conversation was closed', devices)
  void sweepExtraSimulators().catch(() => 0)
  return gone
}

/**
 * "Turn off every running simulator", for an agent the person asked to. The
 * shell route is refused (sim-guard.ts: it would take other conversations'
 * devices too), so the person says yes here, in a dialog of the app's own that
 * no chat message can answer. Cancel is the default.
 */
export async function shutDownAllSimulators(
  ask: (names: string[]) => Promise<boolean> = askShutDownAll
): Promise<{ done: string[]; declined: boolean }> {
  const devices = await scanSimulators()
  const running = devices.filter((d) => d.state === 'Booted' || d.state === 'Booting')
  if (!running.length) return { done: [], declined: false }
  if (!(await ask(running.map((d) => d.name)))) return { done: [], declined: true }
  const done: string[] = []
  for (const d of running) {
    releaseSimulatorHelpers(d.udid)
    await run('xcrun', ['simctl', 'shutdown', d.udid], { timeout: 60_000 }).then(
      () => done.push(d.name),
      () => {}
    )
  }
  healthLog(`all simulators shut down on request (${done.length} of ${running.length})`)
  return { done, declined: false }
}

/**
 * "Delete these simulators", for an agent the person asked to. Only ones the clean-up
 * rules call removable (never running, held, kept or Apple's own) and only after a
 * yes in the app's own dialog.
 */
export async function deleteSimulatorsWithConsent(
  ask: (names: string[]) => Promise<boolean> = askDeleteSimulators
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

async function askDeleteSimulators(names: string[]): Promise<boolean> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const options = {
    type: 'question' as const,
    buttons: ['Cancel', 'Delete them'],
    defaultId: 0,
    cancelId: 0,
    message: `Delete ${names.length} unused simulator${names.length === 1 ? '' : 's'}?`,
    detail:
      'Shut down, not in use by any conversation, not marked Keep. Their apps and data go.\n\n' +
      names.slice(0, 12).join('\n') +
      (names.length > 12 ? `\n… and ${names.length - 12} more` : '')
  }
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options)
  return response === 1
}

async function askShutDownAll(names: string[]): Promise<boolean> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const options = {
    type: 'question' as const,
    buttons: ['Cancel', 'Turn them all off'],
    defaultId: 0,
    cancelId: 0,
    message: `Turn off ${names.length} running simulator${names.length === 1 ? '' : 's'}?`,
    detail:
      'Includes the ones other conversations are using; anything running in them stops.\n\n' +
      names.slice(0, 12).join('\n') +
      (names.length > 12 ? `\n… and ${names.length - 12} more` : '')
  }
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options)
  return response === 1
}

let sleepTimer: NodeJS.Timeout | null = null
const SLEEP_EVERY_MS = 60 * 1000

let timer: NodeJS.Timeout | null = null
/** Soon after launch (which also fixes the baseline), then every six hours. */
export function startSimCleanup(): void {
  if (timer) return
  if (process.env.COVE_USER_DATA) return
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
  extrasTimer = setInterval(() => void sweepExtraSimulators().catch(() => 0), 10 * 60_000)
  extrasTimer.unref()
}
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
  ipcMain.handle('sim:cleanup-auto', (_e, on: unknown) => {
    kvSet(AUTO_KEY, on ? '1' : '0')
    return autoCleanOn()
  })
}
