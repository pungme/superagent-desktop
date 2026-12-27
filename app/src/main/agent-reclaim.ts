import { execFile } from 'child_process'
import type { EventEmitter } from 'events'
import { createReclaimer, type Reclaimer } from './agent-reclaim-core'
import { classify, parseProcs, simulatorsBootedBy, type Proc } from '../shared/agent-leftovers'
import {
  IdleClock,
  devRuntime,
  folderLabel,
  personApproved,
  listProcesses,
  parseConnections,
  parseListeners,
  parseProcRows,
  stoppable,
  stoppedNote,
  type Connection,
  type ListedProc,
  type ProcRow
} from '../shared/agent-processes'
import { realpathSync } from 'fs'
import { LOAD_POLICY } from '../shared/load-policy'
import { tmpdir } from 'os'
import { descendants, isServiceEmulator, processName } from '../shared/agent-leftovers'
import { BigWatch, bigToldAgent, bigToldConductor, parseTopMem } from '../shared/big-procs'
import { agentBus, agentPidsOf, listSessions } from './agent'
import { backgroundOfChat } from './companion/reaper'
import { gate } from './governor'
import { chatCwd, getDb } from './store'
import { macMemory } from './conductor-load'
import { QuietClock, decideIdleStops, pageOpen, stoppedLine, underPressure, type IdleStop } from '../shared/idle-sweep'
import { isLogStream, pipesNobodyReads } from '../shared/sim-light'
import { healthLog } from './health'
import { simOwners } from './simulator'

/**
 * Wires the reclaimer (agent-reclaim-core.ts) to the app: a `ps` of the Mac, SIGTERM / SIGKILL, the
 * agents' events, the simulators an agent owns (sim-cleanup.ts shuts them down). Superagent does this,
 * not the agents: it records what runs under each agent while it works and frees ITS leftovers when it
 * finishes, goes idle for 5 min with nothing it waits on, is closed, or its turn is killed.
 * Off in a test run unless COVE_E2E_RECLAIM is set (unpackaged only) and with COVE_PERF_DATA.
 */

const TICK_MS = 20_000
let reclaimer: Reclaimer | null = null

export function reclaimOn(): boolean {
  if (process.env.COVE_PERF_DATA || process.env.VITEST) return false
  const test = !!process.env.COVE_USER_DATA || Object.keys(process.env).some((k) => k.startsWith('COVE_E2E_'))
  return test ? process.env.COVE_E2E_RECLAIM === '1' : true
}

function ps(): Promise<ReturnType<typeof parseProcs>> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,pgid=,lstart=,pcpu=,args='],
      { maxBuffer: 16 * 1024 * 1024, timeout: 8000, env: { ...process.env, LC_ALL: 'C' } },
      (err, out) => (err ? reject(err) : resolve(parseProcs(out)))
    )
  })
}

function run(cmd: string, args: string[]): Promise<string> {
  // The C locale, for ps's dates.
  return new Promise((resolve) =>
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, timeout: 8000, env: { ...process.env, LC_ALL: 'C' } }, (_e, out) =>
      resolve(String(out ?? ''))
    )
  )
}

/**
 * lsof's whole answer, or null when it failed or was cut off: "nobody is connected" must never be read out of that.
 * `someGone`: it was asked about single processes and exits 1 when one has ended; the others' lines still count.
 * In a UTF-8 locale, or it writes "Café" as "Caf\xc3\xa9".
 */
function lsof(args: string[], someGone = false): Promise<string | null> {
  return new Promise((resolve) =>
    execFile('/usr/sbin/lsof', args, { maxBuffer: 16 * 1024 * 1024, timeout: 8000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }, (e, out) =>
      resolve(!e || (someGone && e.code === 1 && !e.killed) ? String(out ?? '') : null)
    )
  )
}

/** The Mac's processes with memory, CPU time and age, the listening ports, and the idle clock. */
const idleClock = new IdleClock()
let lastIdle = new Map<string, number>()
/** `portsKnown` false: nobody could say who listens, so `listeners` proves nothing. */
async function snapshot(): Promise<{ rows: ProcRow[]; listeners: Map<number, number[]>; portsKnown: boolean }> {
  const [ps, ports] = await Promise.all([
    run('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,pcpu=,rss=,cputime=,etime=,args=']),
    lsof(['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])
  ])
  const rows = parseProcRows(ps)
  lastIdle = idleClock.update(rows, Date.now())
  return { rows, listeners: parseListeners(ports ?? ''), portsKnown: ports !== null }
}

/** A process's working folder (only asked for listening servers nobody owns). */
async function cwdsOf(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  if (!pids.length) return out
  const text = (await lsof(['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], true)) ?? ''
  let pid = 0
  for (const l of text.split('\n')) {
    if (l.startsWith('p')) pid = parseInt(l.slice(1), 10)
    else if (l.startsWith('n') && pid) out.set(pid, l.slice(1))
  }
  return out
}

/** An agent's name as the Conductor says it ("#181 Fix the header"), its Main chat, and its state. */
function agentFacts(chatId: string): { name: string; main: string | null; closed: boolean; done: boolean } {
  try {
    const r = getDb()
      .prepare('SELECT title, ticketNumber AS t, conductorParentId AS m, conductorClosedAt AS c, conductorState AS s FROM chats WHERE id = ?')
      .get(chatId) as { title: string | null; t: number | null; m: string | null; c: number | null; s: string | null } | undefined
    const name = [r?.t != null ? `#${r.t}` : '', (r?.title ?? '').slice(0, 40)].filter(Boolean).join(' ') || 'an agent'
    return { name, main: r?.m ?? null, closed: r?.c != null, done: r?.s === 'done' }
  } catch {
    return { name: 'an agent', main: null, closed: false, done: false }
  }
}

/** One quiet line where the person reads about the agent: its Main chat, else its own. */
function note(chatId: string, text: string): void {
  const main = agentFacts(chatId).main
  agentBus.emit('carry-on', { chatId: main ?? chatId, text })
}

function row(chatId: string): { closed: boolean; done: boolean } {
  try {
    const r = getDb()
      .prepare('SELECT conductorClosedAt AS c, conductorState AS s FROM chats WHERE id = ?')
      .get(chatId) as { c: number | null; s: string | null } | undefined
    return { closed: r?.c != null, done: r?.s === 'done' }
  } catch {
    return { closed: false, done: false }
  }
}

export function startReclaim(
  agentBus: EventEmitter,
  p: {
    generating: (chatId: string) => boolean
    approvalOpen: (chatId: string) => boolean
    shutSims: (chatId: string) => Promise<number>
    /** A message of Superagent's own into a conversation (companion/rpc.ts askFromDot). */
    tell?: (chatId: string, text: string) => Promise<unknown>
    openPorts?: () => ReadonlySet<number>
  }
): Reclaimer | null {
  if (reclaimer) return reclaimer
  if (!reclaimOn()) return null
  const r = createReclaimer({
    ps,
    kill: (pid, sig) => {
      try {
        process.kill(pid, sig)
      } catch {
        // already gone
      }
    },
    selfPid: process.pid,
    rootsOf: agentPidsOf,
    runningChats: () => [...new Set(listSessions().map((s) => s.chatId).filter((c): c is string => !!c))],
    ownsSims: (chatId) => simOwners.entries().some(([, o]) => o.chatId === chatId),
    shutSims: p.shutSims,
    closed: (c) => row(c).closed,
    done: (c) => row(c).done,
    generating: p.generating,
    waitingOn: (c) =>
      backgroundOfChat(c) + (p.approvalOpen(c) ? 1 : 0) + (gate.stateOf(c)?.slot === 'waiting' ? 1 : 0),
    log: healthLog,
    onStopped: (chatId, procs, sims, reason) => {
      const listed = procs.map((p) => asListed(chatId, p))
      const procLine = stoppedNote(listed, reason === 'idle' || reason === 'idle-sweep')
      const simLine = sims ? `${sims} simulator${sims === 1 ? '' : 's'}` : ''
      const text = procLine
        ? `${procLine}${simLine ? ` and shut down ${simLine}` : ''}`
        : simLine
          ? `Shut down ${simLine} from ${agentFacts(chatId).name.split(' ')[0]}`
          : ''
      if (text) note(chatId, `${text}.`)
    }
  })
  reclaimer = r
  midTurn = (c) => p.generating(c) || p.approvalOpen(c) || gate.stateOf(c)?.slot === 'waiting'
  tell = p.tell ?? null
  openPorts = p.openPorts ?? openPorts
  agentBus.on('started', ({ chatId }: { chatId?: string }) => {
    if (!chatId) return
    r.noteStarted(chatId)
    // The agent's own plumbing is what is under it a moment after start: that is the baseline.
    setTimeout(() => void r.sample().catch(() => undefined), 2500).unref?.()
  })
  agentBus.on('event', ({ chatId, event }: { chatId?: string; event: { type?: string } }) => {
    if (!chatId || event?.type !== 'result') return
    // Record what its turn started before anything can orphan it, then start the idle clock.
    void r.sample().catch(() => undefined)
    r.noteTurnEnd(chatId)
    // Test apps (Electron, Playwright's browsers, dev servers) go a few seconds after the turn ends,
    // unless the agent waits on something live; the rest keeps the idle rule.
    setTimeout(() => void r.reclaimTestApps(chatId).catch(() => undefined), LOAD_POLICY.testAppGraceMs).unref?.()
  })
  agentBus.on('exit', ({ chatId }: { chatId?: string }) => {
    if (!chatId) return
    r.noteTurnEnd(chatId)
    // A killed turn or a closed agent: let its process group finish dying, then free what it left.
    setTimeout(() => void r.tick().catch(() => undefined), 3000).unref?.()
  })
  let n = 0
  const timer = setInterval(() => {
    n++
    // A light sample while any agent runs; the full look (and any freeing) every third time, with the
    // idle sweep: an agent's orphaned process that has used no CPU for 30 min while its agent is not working.
    if (n % 3 === 0)
      void r
        .tick()
        .then(() => idleSweep(p.generating))
        .then(() => autoStopIdle())
        .catch(() => undefined)
    else if (listSessions().length) void r.sample().catch(() => undefined)
  }, TICK_MS)
  timer.unref?.()
  return r
}

/** Free a closed agent's leftovers now (the Conductor closed it). */
export async function reclaimClosed(chatId: string): Promise<void> {
  if (!reclaimer) return
  await reclaimer.reclaim(chatId, 'closed').catch(() => undefined)
}

export function reclaimerOrNull(): Reclaimer | null {
  return reclaimer
}

/** A shell command that boots a simulator by UDID: record it as the agent's (a free device only). */
export function claimBootedBy(chatId: string, command: string): string[] {
  const out: string[] = []
  for (const udid of simulatorsBootedBy(command)) if (simOwners.claim(chatId, udid)) out.push(udid)
  return out
}

function asListed(chatId: string, p: Proc): ListedProc {
  return {
    pid: p.pid,
    owner: agentFacts(chatId).name,
    ownerChatId: chatId,
    kind: classify(p.args),
    ageSec: 0,
    cpu: p.cpu,
    memMb: 0,
    ports: [],
    idleMin: 0,
    flags: [],
    verdict: 'stop',
    command: p.args
  }
}

/**
 * What runs for these agents (and unclaimed listening servers under `roots`), as the Conductor sees it.
 * `chats`: the agents in scope with their names and states.
 */
export async function processesFor(
  chats: Map<string, { name: string; finished: boolean; working: boolean }>,
  roots: string[]
): Promise<ListedProc[]> {
  if (!reclaimer) return []
  await reclaimer.sample().catch(() => undefined)
  const { rows, listeners } = await snapshot()
  const ledger = reclaimer._ledger
  // Superagent's own tree (its agents and their plumbing) is never listed as someone else's.
  const ours = new Set<number>([process.pid])
  for (const d of descendants(rows.map((x) => ({ ...x, pgid: 0 })), process.pid)) ours.add(d.pid)
  const unowned = rows
    .filter((x) => !ledger.ownerOf(x) && !ours.has(x.pid) && devRuntime(x.args))
    .map((x) => x.pid)
  const cwd = await cwdsOf(unowned)
  const projects = projectFolders()
  const tmps = ['/tmp', '/private/tmp', tmpdir(), safeReal(tmpdir())]
  void roots
  return listProcesses({
    rows,
    ownerOf: (x) => ledger.ownerOf(x),
    chats,
    listeners,
    cwdOf: (pid) => cwd.get(pid) ?? null,
    labelOf: (c) => folderLabel(c, projects, tmps),
    ours,
    roots,
    idleMs: lastIdle,
    selfPid: process.pid
  })
}

/** Stop listed processes the agents own (never "unclaimed" ones). Returns what went. */
export async function stopListed(list: ListedProc[], pids: number[] | 'idle', why: 'asked' | 'idle-sweep' = 'asked'): Promise<ListedProc[]> {
  if (!reclaimer) return []
  const pick = stoppable(list, pids)
  const byChat = new Map<string, number[]>()
  for (const p of pick) byChat.set(p.ownerChatId!, [...(byChat.get(p.ownerChatId!) ?? []), p.pid])
  const out: ListedProc[] = []
  for (const [chatId, ps] of byChat) {
    const gone = new Set((await reclaimer.stopPids(chatId, ps, why)).map((g) => g.pid))
    out.push(...pick.filter((p) => gone.has(p.pid)))
  }
  return out
}

/** The reclaimer's own sweep over every agent it has seen: orphaned and idle for 30 min, agent not working. */
async function idleSweep(generating: (chatId: string) => boolean): Promise<void> {
  if (!reclaimer) return
  const chats = new Map<string, { name: string; finished: boolean; working: boolean }>()
  for (const chatId of reclaimer._ledger.chats()) {
    const f = agentFacts(chatId)
    // Finished and closed agents are freed whole by tick(); here only the ones still around.
    if (f.closed || f.done) continue
    chats.set(chatId, { name: f.name, finished: false, working: generating(chatId) })
  }
  if (!chats.size) return
  const list = await processesFor(chats, [])
  if (list.some((p) => p.verdict === 'stop')) await stopListed(list, 'idle', 'idle-sweep')
}

function safeReal(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** Every Superagent project's folder, with its name (for labels: "WePush Creator Manager"). */
function projectFolders(): { name: string; path: string }[] {
  try {
    const rows = getDb().prepare('SELECT name, path FROM workspaces WHERE path IS NOT NULL AND path != \'\'').all() as { name: string; path: string }[]
    const out: { name: string; path: string }[] = []
    for (const r of rows) {
      out.push(r)
      const real = safeReal(r.path)
      if (real !== r.path) out.push({ name: r.name, path: real })
    }
    return out
  } catch {
    return []
  }
}

/** What the person last wrote in each chat (never a Conductor send or a [Superagent] notice). */
const personSaid = new Map<string, { text: string; at: number }>()
export function notePersonMessage(chatId: string, text: string, source?: string): void {
  if (source) return
  personSaid.set(chatId, { text, at: Date.now() })
}

/**
 * Stop servers no agent of ours started, on the person's word only (`personApproved`: their last message in
 * `mainChatId`, in the last 10 minutes, names the pid or says "Stop all idle"). Each is re-checked (same pid,
 * same start, still not ours), SIGTERM, then SIGKILL after 2.5 s. Returns what went.
 */
export async function stopOthers(
  list: ListedProc[],
  pids: number[] | 'idle',
  mainChatId: string
): Promise<ListedProc[]> {
  const ok = personApproved(list, pids, personSaid.get(mainChatId), Date.now())
  if (!ok.length) return []
  const before = await snapshot()
  const still = ok.filter((p) => {
    const r = before.rows.find((x) => x.pid === p.pid)
    return r && r.args.slice(0, 160) === p.command
  })
  const kill = (pid: number, sig: NodeJS.Signals): void => {
    try {
      process.kill(pid, sig)
    } catch {
      // gone
    }
  }
  for (const p of still) kill(p.pid, 'SIGTERM')
  if (!still.length) return []
  await new Promise((r) => setTimeout(r, 2500))
  let after = await snapshot()
  for (const p of still) if (after.rows.some((x) => x.pid === p.pid && x.args.slice(0, 160) === p.command)) kill(p.pid, 'SIGKILL')
  await new Promise((r) => setTimeout(r, 300))
  after = await snapshot()
  const gone = still.filter((p) => !after.rows.some((x) => x.pid === p.pid && x.args.slice(0, 160) === p.command))
  if (gone.length) {
    healthLog(`stopped on the person's word: ${gone.map((p) => `${p.pid} ${p.folder ?? ''} ${p.command.slice(0, 60)}`).join(' | ')}`)
    const ports = gone.flatMap((p) => p.ports)
    agentBus.emit('carry-on', {
      chatId: mainChatId,
      text: `Stopped ${gone.length} server${gone.length === 1 ? '' : 's'} you picked${ports.length ? ` (port ${ports.join(', ')})` : ''}.`
    })
  }
  return gone
}

const quietClock = new QuietClock()
const bigWatch = new BigWatch()
/** Mid-turn, or waiting on the person or a build slot. */
let midTurn: (chatId: string) => boolean = () => true
/** Or waiting on a background task: what it waits on is kept between its turns too, as agents are told. */
const ownerWorking = (chatId: string): boolean => midTurn(chatId) || backgroundOfChat(chatId) > 0
export const chatActive = ownerWorking
/** Local ports of the pages open in Superagent's browser (index.ts). */
let openPorts: () => ReadonlySet<number> = () => new Set()
let tell: ((chatId: string, text: string) => Promise<unknown>) | null = null

/** Real memory of the largest processes (swapped and compressed included). Empty when top says nothing. */
let real = { at: 0, mb: new Map<number, number>() }
async function realMemory(): Promise<Map<number, number>> {
  // top looks at every process: once in three minutes is plenty.
  if (Date.now() - real.at >= 3 * 60_000)
    real = {
      at: Date.now(),
      mb: parseTopMem(await run('/usr/bin/top', ['-l', '1', '-o', 'mem', '-n', '80', '-stats', 'pid,mem']))
    }
  return real.mb
}

/** An agent's process grew very large: its agent (while it works) and its Conductor hear it, once. */
function tellBig(rows: ProcRow[], realMb: Map<number, number>, pressure: boolean): void {
  if (!reclaimer) return
  const ledger = reclaimer._ledger
  for (const b of bigWatch.update({ rows, realMb, ownerOf: (x) => ledger.ownerOf(x), pressure })) {
    const f = agentFacts(b.chatId)
    healthLog(`large process of ${b.chatId.slice(0, 8)}: ${b.name} ${b.pid} ${b.mb} MB, started by ${b.startedBy}`)
    if (f.closed) continue // its leftovers go anyway
    // An idle agent is not woken for this: the idle rules take care of what it left.
    if (midTurn(b.chatId)) void tell?.(b.chatId, bigToldAgent(b))?.catch(() => undefined)
    if (f.main) void tell?.(f.main, bigToldConductor(f.name, b))?.catch(() => undefined)
  }
}

interface Judged {
  due: IdleStop[]
  rows: ProcRow[]
  ours: Set<number>
  realMb: Map<number, number>
  listeners: Map<number, number[]>
  conns: Connection[] | null
  /** Folders of agents that work or wait on something. */
  working: string[]
  /** Ports or connections could not be read: nothing may be stopped or offered on this look. */
  unknown?: boolean
}

/** One look at what runs: the idle ones that may go now, and everything the look was based on. */
async function judgeIdle(limitMs?: number): Promise<Judged> {
  if (!reclaimer) return { due: [], rows: [], ours: new Set(), realMb: new Map(), listeners: new Map(), conns: null, working: [] }
  const { rows, listeners, portsKnown } = await snapshot()
  quietClock.update(rows, Date.now())
  const ledger = reclaimer._ledger
  const ours = new Set<number>([process.pid])
  for (const d of descendants(rows.map((x) => ({ ...x, pgid: 0 })), process.pid)) ours.add(d.pid)
  const unowned = rows
    .filter(
      (x) =>
        isServiceEmulator(x.args) ||
        (!ledger.ownerOf(x) && !ours.has(x.pid) && devRuntime(x.args) && listeners.has(x.pid))
    )
    .map((x) => x.pid)
  const cwd = await cwdsOf(unowned)
  const pressure = underPressure(macMemory())
  const realMb = await realMemory()
  tellBig(rows, realMb, pressure)
  // Who is connected, asked only when there is an emulator or a server to judge. Failed, cut off, or empty (this app
  // always has connections of its own) = unknown, so nothing goes this time.
  const conns = unowned.length
    ? parseConnections((await lsof(['-nP', '-iTCP', '-sTCP:ESTABLISHED', '-Fpn'])) ?? '')
    : []
  if (!portsKnown || (unowned.length && !conns.length))
    return { due: [], rows, ours, realMb, listeners, conns: null, working: [], unknown: true }
  // Folders any live agent session works in (any project).
  const busy: string[] = []
  const working: string[] = []
  for (const c of new Set(listSessions().map((s) => s.chatId).filter((c): c is string => !!c))) {
    const f = chatCwd(c)
    if (!f) continue
    busy.push(f, safeReal(f))
    if (ownerWorking(c)) working.push(f, safeReal(f))
  }
  const due = decideIdleStops({
    rows,
    now: Date.now(),
    clock: quietClock,
    ownerOf: (x) => ledger.ownerOf(x),
    ours,
    listeners,
    cwdOf: (pid) => cwd.get(pid) ?? null,
    busyFolders: busy,
    workingFolders: working,
    pressure,
    selfPid: process.pid,
    ownerWorking,
    limitMs,
    openPorts: openPorts(),
    connections: conns.length ? conns : null,
    realMb
  })
  return { due, rows, ours, realMb, listeners, conns: conns.length ? conns : null, working }
}

/** SIGTERM, then SIGKILL after 2.5 s, only to the very processes named (same pid and start). Returns what went. */
async function stopSame<T extends { pid: number; start: string }>(due: T[]): Promise<T[]> {
  const same = (x: ProcRow, s: T): boolean => x.pid === s.pid && x.start === s.start
  const kill = (pid: number, sig: NodeJS.Signals): void => {
    try {
      process.kill(pid, sig)
    } catch {
      // gone
    }
  }
  for (const s of due) kill(s.pid, 'SIGTERM')
  await new Promise((r) => setTimeout(r, 2500))
  const mid = await snapshot()
  for (const s of due) if (mid.rows.some((x) => same(x, s))) kill(s.pid, 'SIGKILL')
  await new Promise((r) => setTimeout(r, 300))
  const after = await snapshot()
  return due.filter((s) => !after.rows.some((x) => same(x, s)))
}

export interface LooseProcess {
  /** pid and start time: one process for ever. */
  id: string
  name: string
  mb: number
  detail: string
  /** The idle rules allow it now (at the clean-up agent's 10 minutes); else only the person's yes. */
  idle: boolean
}

/** The clean-up agent waits as long as the sweep (30 min), and 10 only while memory is short. */
const looseLimit = (): number | undefined => (memoryShort() ? 10 * 60_000 : undefined)
/** Large and little used for this long: worth asking the person about. */
const ASK_QUIET_MS = 30 * 60_000
const ASK_MB = 500

/** An agent works or waits in its folder, or somebody has its page open: not even a question about it. */
function wanted(r: ProcRow, cwd: string | undefined, j: Judged): boolean {
  if (!cwd) return true // nobody could say where it runs
  if (j.working.some((f) => cwd === f || cwd.startsWith(f + '/') || f.startsWith(cwd + '/'))) return true
  return pageOpen(r.pid, j.listeners.get(r.pid) ?? [], { connections: j.conns, openPorts: openPorts() })
}

/**
 * For the clean-up agent: idle programs its rules allow, and large quiet ones no agent of ours started, which only
 * the person can decide about. Never Superagent's own tree and never one an agent has on record.
 */
export async function looseProcesses(): Promise<LooseProcess[]> {
  if (!reclaimer) return []
  const judged = await judgeIdle(looseLimit())
  if (judged.unknown) return []
  const { due, rows, ours, realMb, listeners } = judged
  const out: LooseProcess[] = due
    .filter((d) => d.kind !== 'emulator' && (d.kind !== 'service' || d.root))
    .map((d) => ({
      id: `${d.pid}@${d.start}`,
      name: processName(d.args),
      mb: d.kind === 'service' ? due.filter((x) => x.kind === 'service' && x.folder === d.folder).reduce((n, x) => n + x.memMb, 0) : d.memMb,
      detail: `unused for ${d.quietMin} min, left in ${d.folder ?? 'an agent folder'}`,
      idle: true
    }))
  const taken = new Set(due.map((d) => d.pid))
  const now = Date.now()
  const ledger = reclaimer._ledger
  const large = rows.filter(
    (r) =>
      devRuntime(r.args) && !taken.has(r.pid) && !ours.has(r.pid) && !ledger.ownerOf(r) &&
      (realMb.get(r.pid) ?? Math.round(r.rssKb / 1024)) >= ASK_MB &&
      quietClock.quietMs(r, 'devserver', now) >= ASK_QUIET_MS
  )
  const cwd = await cwdsOf(large.map((r) => r.pid))
  for (const r of large) {
    if (wanted(r, cwd.get(r.pid), judged)) continue
    out.push({
      id: `${r.pid}@${r.start}`,
      name: processName(r.args),
      mb: realMb.get(r.pid) ?? Math.round(r.rssKb / 1024),
      detail: `running for ${Math.round(r.ageSec / 3600)} h, little used for the last 30 min${cwd.get(r.pid) ? `, in ${cwd.get(r.pid)}` : ''}${listeners.has(r.pid) ? `, port ${listeners.get(r.pid)!.join(', ')}` : ''}`,
      idle: false
    })
  }
  return out
}

/**
 * Stops one of them, judged again now. `person`: they ticked it on the card, so it need not be idle, but it must
 * still be the same process, no agent's and not Superagent's.
 */
export async function stopLoose(id: string, person: boolean): Promise<number | null> {
  if (!reclaimer) return null
  const judged = await judgeIdle(looseLimit())
  if (judged.unknown) return null
  const { due, rows, ours, realMb } = judged
  const row = rows.find((r) => `${r.pid}@${r.start}` === id)
  if (!row) return null
  const mine = due.find((d) => d.pid === row.pid && d.start === row.start && d.kind !== 'emulator')
  let pick: { pid: number; start: string }[]
  if (mine?.kind === 'service') {
    // with what it started, which was judged with it
    const under = new Set(descendants(rows.map((x) => ({ ...x, pgid: 0 })), row.pid).map((d) => d.pid))
    pick = due.filter((d) => d === mine || under.has(d.pid))
  } else if (mine) pick = [mine]
  else if (person && devRuntime(row.args) && !ours.has(row.pid) && !reclaimer._ledger.ownerOf(row) && !wanted(row, (await cwdsOf([row.pid])).get(row.pid), judged)) pick = [row]
  else return null
  const gone = await stopSame(pick)
  if (gone.length)
    healthLog(`clean-up ${person ? 'by the person' : 'agent'} stopped ${gone.map((g) => g.pid).join(', ')} ${row.args.slice(0, 80)}`)
  return gone.length ? gone.reduce((n, g) => n + (realMb.get(g.pid) ?? 0), 0) || Math.round(row.rssKb / 1024) : null
}

/** The Mac is short of memory (the same line the idle rules use). */
export const memoryShort = (): boolean => underPressure(macMemory())

let sweeping = false

/** Log readers whose own reader is gone (shared/sim-light.ts): they keep every simulator's logging busy for nobody. */
async function stopUnreadLogs(rows: ProcRow[]): Promise<void> {
  const logs = rows.filter((r) => isLogStream(r) && r.ageSec >= 60)
  if (!logs.length) return
  const unread = pipesNobodyReads((await lsof(['-a', '-d', '1', '-FptnP', '-p', logs.map((r) => r.pid).join(',')], true)) ?? '')
  const gone = await stopSame(logs.filter((r) => unread.includes(r.pid)))
  for (const g of gone) healthLog(`Stopped a log stream nobody read any more, up ${Math.round(g.ageSec / 60)} min: ${g.args.slice(0, 200)}`)
}

/**
 * Idle Android emulators and idle dev servers in agent worktrees nobody works in, stopped with no ask
 * (shared/idle-sweep.ts has the rules). One quiet line in memory.log says what went and what it freed.
 */
export async function autoStopIdle(): Promise<void> {
  if (!reclaimer || sweeping) return
  sweeping = true
  try {
    const { due, rows } = await judgeIdle()
    await stopUnreadLogs(rows).catch(() => undefined)
    if (!due.length) return
    const gone = await stopSame(due)
    // An agent finds its emulator gone when it comes back: its conversation says so.
    for (const g of gone)
      if (g.owner && g.root) {
        const mb = gone.filter((x) => x.owner === g.owner).reduce((n, x) => n + x.memMb, 0)
        note(
          g.owner,
          `Stopped ${agentFacts(g.owner).name.split(' ')[0]}'s ${processName(g.args)}: unused for ${g.quietMin} min, ${mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`} freed.`
        )
      }
    const line = stoppedLine(gone)
    if (line) healthLog(`${line} (${gone.map((g) => `${g.pid} ${g.kind} quiet ${g.quietMin}min${g.folder ? ' ' + g.folder : ''}`).join(' | ')})`)
  } finally {
    sweeping = false
  }
}
