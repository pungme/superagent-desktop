import { app, ipcMain } from 'electron'
import { execFile } from 'child_process'
import type { EventEmitter } from 'events'
import { cpus } from 'os'
import { loadSample, setGateView } from './conductor-load'
import {
  DEFAULT_GOVERNOR,
  governorNow,
  heavyKind,
  opensWindow,
  parseGovernor,
  type GovernorSettings,
  type MacLoad
} from '../shared/heavy-jobs'
import { createHeavyGate } from './heavy-gate'
import { LOAD_POLICY, isIdle, isOverloaded, isUngated } from '../shared/load-policy'
import { BackgroundEnds } from '../shared/bg-ends'
import { untrackedHeavy, type PsRow } from '../shared/untracked-heavy'

/**
 * Superagent's resource governor: it keeps a Mac with many agents usable.
 *  - the heavy-job gate (heavy-gate.ts): builds, test suites, e2e, installs and xcodebuild take one
 *    of a few shared slots (about cores / 5, fewer while the Mac is busy; one e2e and one Xcode build
 *    at a time; a typecheck never waits) in the PreToolUse hook; numbers in shared/load-policy.ts;
 *  - the Mac's load, for the Conductor (it waits before spawning or nudging while the Mac is loaded)
 *    and for the "Mac load" line in the Conductor view.
 * Claude agents only: Codex and Antigravity run their commands without our hook and get the prompt
 * rule alone.
 */

/**
 * The person's switches (Settings → Advanced), held here and read on every decision, so a change
 * applies at once. Kept per Mac in the store's kv (`governor`), loaded by startGovernor.
 */
let settings: GovernorSettings = DEFAULT_GOVERNOR
export function governorSettings(): GovernorSettings {
  return settings
}
export function setGovernorSettings(next: GovernorSettings): void {
  settings = parseGovernor(next)
  // More slots, or none at all: whoever waits may go now.
  gate.recheck()
}
/**
 * The Mac's load as the Conductor reads it (conductor-load.ts): the real load average, a test's
 * stand-in (COVE_E2E_LOAD), and calm in any other test run, so a spec never passes or fails with the
 * load of the Mac it runs on.
 */
const now = (): { slots: number; holdBack: boolean } => {
  const l = loadSample()
  return governorNow(settings, l.cores, l.load1, l.busy)
}

/** Handed in by index.ts (sim-cleanup and agent-reclaim are big graphs): simulators and what was freed. */
let extras: {
  freed: () => { sims: number; procs: number }
  sims: () => { booted: number; max: number }
  bootWaiting: () => { chatId: string; since: number }[]
} = { freed: () => ({ sims: 0, procs: 0 }), sims: () => ({ booted: 0, max: 1 }), bootWaiting: () => [] }
export function setGovernorExtras(e: typeof extras): void {
  extras = e
}

let onChange: (chatIds: string[]) => void = () => undefined
/** Who to tell when a chat starts or stops waiting (index.ts: the Conductor's windows). */
export function setGovernorChangeHandler(fn: (chatIds: string[]) => void): void {
  onChange = fn
}

// ---- heavy work the gate never saw start (scripts, renders): one light `ps`, only while it matters ----

/** Each running agent's root pids (index.ts hands in agent.ts's agentPidsOf; no import of the agents here). */
let rootsProbe: () => Map<string, number[]> = () => new Map()
export function setAgentRootsProbe(fn: () => Map<string, number[]>): void {
  rootsProbe = fn
}
const PS_EVERY_MS = 15_000
let psRows: { at: number; rows: PsRow[] } | null = null
let psBusy = false
function refreshRows(): void {
  // Windows has no `ps`: the heavy-work census is a load nicety, skipped there.
  if (psBusy || process.env.VITEST || process.platform === 'win32') return
  psBusy = true
  execFile('/bin/ps', ['-axo', 'pid=,ppid=,pcpu=,args='], { maxBuffer: 16 * 1024 * 1024, timeout: 5000 }, (err, out) => {
    psBusy = false
    if (err) return
    const rows: PsRow[] = []
    for (const line of String(out).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(line)
      if (m) rows.push({ pid: +m[1], ppid: +m[2], cpu: parseFloat(m[3]) || 0, args: m[4] })
    }
    psRows = { at: Date.now(), rows }
  })
}
/**
 * Heavy work running under agents without a slot. Nothing on an idle Mac (nothing waits there) or with
 * no agent running; the `ps` behind it runs in the background at most every 15 s and is read stale.
 */
function untrackedNow(): { chatId: string; kind: import('../shared/heavy-jobs').HeavyKind }[] {
  const l = loadSample()
  if (isIdle(l)) return []
  const roots = rootsProbe()
  if (!roots.size) return []
  if (!psRows || Date.now() - psRows.at > PS_EVERY_MS) refreshRows()
  if (!psRows || Date.now() - psRows.at > 4 * PS_EVERY_MS) return []
  return untrackedHeavy(psRows.rows, roots)
}

function gateLog(chatId: string, what: string): void {
  void import('./agent-log')
    .then(({ agentLog }) => agentLog('heavy-gate', chatId.slice(0, 8), what))
    .catch(() => undefined)
}

export const gate = createHeavyGate({
  slots: () => now().slots,
  // An idle Mac (load under 1 × cores) lets queued jobs in past the slots.
  idle: () => isIdle(loadSample()),
  busy: () => now().holdBack,
  overloaded: () => {
    const l = loadSample()
    return !!l.busy && isOverloaded(l)
  },
  // Between idle and busy: paced starts (load-policy warmGapMs). Not when "Hold back" is off.
  warm: () => settings.holdBack && !isIdle(loadSample()) && !now().holdBack,
  untracked: () => (settings.holdBack ? untrackedNow() : []),
  log: gateLog,
  onChange: (ids) => onChange(ids)
})

/**
 * The Mac is busy right now (load reached 2.5 × cores and has not fallen below 1.5 × yet) and the person wants agents held back
 * then. False whenever "Hold back agents when the Mac is busy" is off.
 */
export function macIsLoaded(): boolean {
  return now().holdBack
}

export function macLoadLine(): string {
  const { load1: l, cores } = loadSample()
  const n = now()
  const limit = Number.isFinite(n.slots) ? `${n.slots} at once` : 'no limit'
  return `Mac load ${l.toFixed(1)} on ${cores} cores${n.holdBack ? ' (busy: holding back)' : ''}; heavy jobs ${limit}, running ${gate.running().length}, waiting ${gate.shownWaiting().length}`
}

/**
 * The hook's step for a shell command: a heavy one waits here for a slot. Returns when it may run
 * (granted, or after waiting too long). Never throws, never blocks an ordinary command.
 */
export async function heavyBeforeTool(
  toolName: string,
  input: unknown,
  chatId: string | null | undefined,
  toolUseId: unknown,
  /** The hook's request went away (the agent died while an earlier step ran): take no slot. */
  gone: () => boolean = () => false
): Promise<void> {
  if (toolName !== 'Bash' || !chatId) return
  const i = (input ?? {}) as { command?: unknown; run_in_background?: unknown }
  const command = typeof i.command === 'string' ? i.command : ''
  const kind = heavyKind(command)
  if (!kind) return
  const id = typeof toolUseId === 'string' && toolUseId ? toolUseId : `${chatId}:${Date.now()}`
  if (gone()) return
  const how = await gate.acquire({
    chatId,
    toolUseId: id,
    kind,
    background: i.run_in_background === true,
    windowed: kind === 'e2e' && opensWindow(command)
  })
  // Died while it waited: the slot it was just given goes straight back.
  if (gone()) return gate.cancel(id)
  if (how === 'timeout') console.log(`[governor] ${kind} in ${chatId} waited the longest; let through`)
}

let keep: (v: string) => void = () => undefined
/** The person changed them, in Settings or on the phone: in force at once, and kept. */
export function saveGovernorSettings(next: unknown): GovernorSettings {
  setGovernorSettings(parseGovernor(next))
  try {
    keep(JSON.stringify(settings))
  } catch {
    // kept for this run; the store is gone (quitting)
  }
  return settings
}

/** Slots come back when the command's result arrives, the turn ends, or the agent exits. */
export function startGovernor(
  agentBus: EventEmitter,
  store?: { get: (k: string) => string | undefined; set: (k: string, v: string) => void }
): void {
  try {
    const raw = store?.get('governor')
    if (raw) settings = parseGovernor(JSON.parse(raw))
  } catch {
    settings = DEFAULT_GOVERNOR
  }
  if (store) keep = (v) => store.set('governor', v)
  // The Conductor's load rules (conductor-load.ts) read the gate through this view.
  setGateView({
    jobs: () => [
      ...gate
        .running()
        .map((j) => ({
          chatId: j.chatId,
          kind: j.kind,
          state: 'running' as const,
          since: j.since,
          ...(j.late ? { late: true } : {})
        })),
      // Only waits past SHOW_WAIT_MS: a short queue never shows on a card or in the counts.
      ...gate
        .shownWaiting()
        .map((j) => ({ chatId: j.chatId, kind: j.kind, state: 'waiting' as const, since: j.since })),
      // A simulator boot waiting for room (sim-cleanup.ts) is a queued job like a build.
      ...extras
        .bootWaiting()
        .filter((b) => Date.now() - b.since >= LOAD_POLICY.showWaitMs)
        .map((b) => ({ chatId: b.chatId, kind: 'simboot', state: 'waiting' as const, since: b.since }))
    ],
    holdBack: () => settings.holdBack,
    ceiling: () => (settings.maxAgents === 'none' ? null : settings.maxAgents)
  })
  ipcMain.handle('governor:settings', () => settings)
  ipcMain.handle('governor:set', (_e, next: unknown) => saveGovernorSettings(next))
  // "Run now" on a card: this agent's waiting build goes ahead of the limit.
  ipcMain.handle(
    'governor:skip',
    (_e, chatId: unknown) => typeof chatId === 'string' && gate.skip(chatId)
  )
  const ends = new Map<string, BackgroundEnds>()
  agentBus.on('event', ({ id, chatId, event }: { id?: string; chatId?: string; event: Record<string, unknown> }) => {
    if (!chatId) return
    if (event.type === 'system') {
      const key = id ?? chatId
      let e = ends.get(key)
      if (!e) ends.set(key, (e = new BackgroundEnds()))
      for (const call of e.event(event)) gate.taskEnded(call)
      return
    }
    if (event.type === 'result') return gate.turnEnded(chatId)
    if (event.type !== 'user') return
    const content = (event.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(content)) return
    for (const c of content as { type?: string; tool_use_id?: string }[]) {
      if (c?.type === 'tool_result' && c.tool_use_id) gate.releaseTool(c.tool_use_id)
    }
  })
  agentBus.on('exit', ({ id, chatId }: { id?: string; chatId?: string }) => {
    ends.delete(id ?? chatId ?? '')
    if (chatId) gate.releaseChat(chatId)
  })
}

// ---- the Mac's load, sampled when asked (never on a timer of its own) -----------------------------

let lastCpu: { at: number; idle: number; total: number } | null = null
let lastApp: { at: number; cpu: Map<number, number> } | null = null
let cached: { at: number; load: MacLoad } | null = null

function cpuNow(): { idle: number; total: number } {
  let idle = 0
  let total = 0
  for (const c of cpus()) {
    idle += c.times.idle
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq
  }
  return { idle, total }
}

/** Superagent's own processes, % of one core summed, since the last call. */
export function superagentCpu(): number {
  const now = Date.now()
  const cur = new Map<number, number>()
  for (const m of app.getAppMetrics()) {
    const c = (m.cpu as unknown as { cumulativeCPUUsage?: number }).cumulativeCPUUsage
    if (typeof c === 'number') cur.set(m.pid, c)
  }
  const prev = lastApp
  lastApp = { at: now, cpu: cur }
  if (!prev || now - prev.at < 200) {
    // First look: Electron's own figure since the process started its sampling.
    return Math.round(app.getAppMetrics().reduce((s, m) => s + (m.cpu.percentCPUUsage ?? 0), 0))
  }
  let s = 0
  for (const [pid, c] of cur) s += Math.max(0, c - (prev.cpu.get(pid) ?? c))
  return Math.round((s / ((now - prev.at) / 1000)) * 100)
}

export function macLoad(): MacLoad {
  const now = Date.now()
  if (cached && now - cached.at < 2000) return cached.load
  const c = cpuNow()
  let cpu = 0
  if (lastCpu && c.total > lastCpu.total) {
    cpu = Math.round((1 - (c.idle - lastCpu.idle) / (c.total - lastCpu.total)) * 100)
  }
  lastCpu = { at: now, ...c }
  const { load1, cores, busy } = loadSample()
  const n = governorNow(settings, cores, load1, busy)
  const load: MacLoad = {
    cpu,
    load1: Math.round(load1 * 10) / 10,
    cores,
    high: !!busy,
    superagentCpu: superagentCpu(),
    slots: Number.isFinite(n.slots) ? n.slots : null,
    holdingBack: n.holdBack,
    settings,
    heavy: [
      // Type checks take no slot: counting them read "6 of 2 in use" when two slots were taken.
      ...gate
        .running()
        .filter((j) => !isUngated(j.kind))
        .map((j) => ({ chatId: j.chatId, kind: j.kind, since: j.since })),
      // Heavy work seen under an agent without a slot: it counts against the slots, so it shows.
      ...(settings.holdBack ? untrackedNow() : [])
        .filter((u) => !gate.running().some((j) => j.chatId === u.chatId))
        .map((u) => ({ chatId: u.chatId, kind: u.kind, since: now }))
    ],
    waiting: gate.shownWaiting().map((j) => ({ chatId: j.chatId, kind: j.kind, since: j.since })),
    freed: extras.freed(),
    sims: extras.sims()
  }
  cached = { at: now, load }
  return load
}
