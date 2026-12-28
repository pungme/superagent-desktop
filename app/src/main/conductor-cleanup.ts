import { execFile } from 'child_process'
import { app, ipcMain, powerMonitor } from 'electron'
import { appendFileSync, existsSync, mkdirSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hookChildExit, killCleanupChildren, measureSize, trackChild } from './cleanup-children'
import { gateJobs, loadSample } from './conductor-load'
import { deleteChat, getChat, getDb, getWorkspace, kvGet, kvSet, markPendingBranch } from './store'
import { forgetGit, freshGit } from './session-git'
import { folderUse } from './folder-use'
import {
  createBulkFlow,
  type BulkFlow,
  type OneChoice,
  type OneLook,
  type OneResult
} from './conductor-bulk-flow'
import type { BulkFilter } from '../shared/conductor-bulk-delete'
import type { WireBulkEvent } from '../shared/companion-protocol'
import { macAsksChanged } from './companion/mac-asks-live'
import { BulkAsks } from './conductor-bulk-asks'
import { triageAgents } from './conductor-triage-core'
import { lostWords, type TriageItem } from '../shared/conductor-triage'
import { broadcastToWindows } from './util'
import {
  agentFolders,
  applyCleanup,
  applyFolderCleanup,
  applyBulk,
  discardAgent,
  planBulk,
  planFolders,
  type FolderRunResult,
  lineFor,
  planCleanup,
  startSchedule,
  type Deps,
  type PlanItem,
  type RunResult
} from './conductor-cleanup-core'
import { keptSig, sweepAll, sweepLine, type SweepResult } from './folder-sweep-core'
import {
  CLEANUP_FIRST_MS,
  CLEANUP_RETRY_MS,
  cleanupMode,
  clockStart,
  daysLeft,
  deletesAt,
  FOLDER_EVERY_MS,
  FOLDER_FIRST_MS,
  insideSandbox,
  loadHigh,
  scanDecision,
  type CleanupMode,
  folderGraceMs,
  formatBytes,
  keptLabel,
  normalizeDays,
  normalizeFolderChoice,
  type ConductorFolderItem,
  type ConductorFoldersView,
  type FolderChoice,
  type ConductorCleanupPreviewItem as PreviewItem,
  type ConductorCleanupProposal,
  type ConductorCleanupView as CleanupView,
  type RefuseReason
} from '../shared/conductor-cleanup'
import { worktreeRest } from '../shared/worktree-path'
import { keepErrorText } from '../shared/keep-words'
import { reapOrphanStubs } from './stub-reaper'

/**
 * Cleaning up old finished Conductor agents (2.1.3): the wiring. The rules are in
 * shared/conductor-cleanup.ts, the work in conductor-cleanup-core.ts.
 *
 * One setting per Mac (`conductor.cleanupDays`, 0 is Off, default 30). A background job, at most
 * once a day, only while the Mac is idle and not busy (never at launch), judges each closed (or
 * Done and idle) agent older than that: its folder and
 * branch go only when safe, then its record, after one history line has gone to the Conductor's
 * memory. The first time it would delete anything it asks instead (`first: 'ask'`), in the
 * Conductor view. An agent with unmerged or uncommitted work is never deleted: it is kept and
 * the person is told once.
 *
 * A test or e2e instance never runs it against real folders (`mode()`): with COVE_PERF_DATA or any
 * test flag it is off entirely (no size, no removal, no git); the cleanup's own e2e
 * (COVE_E2E_CLEANUP) only ever touches folders under the temp directory.
 */
const DAYS_KEY = 'conductor.cleanupDays'
/**
 * Reasons that only mean "this agent never had a copy of its own" (it worked in the project folder,
 * or somewhere that is not a Superagent worktree): it is never touched, and it is not news either.
 * Such a chat may be the person's own chat they connected, so its record is never deleted.
 */
const NOT_A_COPY: RefuseReason[] = ['project-folder', 'outside-worktrees']
const STATE_KEY = 'conductor.cleanupState'

interface Kept {
  reason: RefuseReason
  workspaceId: string
  since: number
  /** The person has seen it (dismissed the banner, or chose Review / Keep). */
  told: boolean
}

interface State {
  first: 'ask' | 'ok' | 'keep'
  proposal: ConductorCleanupProposal | null
  kept: Record<string, Kept>
  /** Chats the person chose to Keep: never cleaned automatically. */
  exempt: string[]
  /** The last run's line per project, shown in its Conductor chat until dismissed. */
  lines: Record<string, { text: string; at: number }>
  /** Fast layer: finished agents whose folder stays, and why ("kept: unsaved work"). */
  folderKept: Record<string, RefuseReason>
  /** Fast layer: agents whose folder went (and its branch); cleared when a fresh one is cut. */
  folderGone: Record<string, { at: number; branch: string | null; workspaceId: string }>
}

const blank = (): State => ({
  first: 'ask',
  proposal: null,
  kept: {},
  exempt: [],
  lines: {},
  folderKept: {},
  folderGone: {}
})

// Read for every row of every list a window asks for: held in memory, written through.
let memo: State | null = null

function read(): State {
  if (memo) return structuredClone(memo)
  try {
    const raw = kvGet(STATE_KEY)
    memo = raw ? { ...blank(), ...(JSON.parse(raw) as Partial<State>) } : blank()
  } catch {
    memo = blank()
  }
  return structuredClone(memo)
}

/** The memo itself, never copied or changed by the caller: for hot read-only paths (one call per agent). */
function peek(): State {
  if (!memo) read()
  return memo as State
}

function write(s: State): void {
  memo = structuredClone(s)
  kvSet(STATE_KEY, JSON.stringify(s))
}

/** Tests only. */
export function _resetCleanupMemo(): void {
  memo = null
  sweptThisLaunch = false
}

export function cleanupDays(): number {
  return normalizeDays(kvGet(DAYS_KEY))
}

/**
 * What the automatic run will really do, for the cards and the line on top of Closed: its days (0
 * when it never deletes by itself) and whether its first deletion still waits for the person's OK.
 */
export function cleanupRule(): { days: number; asks: boolean } {
  // Asked once per agent of every list a window reads: copying the whole state each time was half of
  // what reading a Conductor cost main (2026-12-22, 235 of 468 ms over 13 switches).
  const first = peek().first
  return first === 'keep'
    ? { days: 0, asks: false }
    : { days: cleanupDays(), asks: first === 'ask' }
}

const FOLDER_KEY = 'conductor.folderCleanup'
export function folderChoice(): FolderChoice {
  return normalizeFolderChoice(kvGet(FOLDER_KEY))
}

// --- Whether it may run here -------------------------------------------------------------------

/** Read each time (cheap): a test sets its environment before the app starts. */
export function mode(): CleanupMode {
  return cleanupMode(process.env, app.isPackaged).mode
}
const off = (): boolean => mode() === 'off'

let tmpRoots: string[] | null = null
function sandboxRoots(): string[] {
  if (tmpRoots) return tmpRoots
  const out = new Set<string>()
  for (const t of [tmpdir(), '/tmp', '/private/tmp']) {
    out.add(t)
    try {
      out.add(realpathSync(t))
    } catch {
      // not there
    }
  }
  return (tmpRoots = [...out])
}

/**
 * May the close guard (close-guard-core.ts) write into this agent folder to settle it before a close?
 * Yes in the app; in a test instance only inside the temp directory, and only for the cleanup's own
 * sandbox or COVE_E2E_CLOSE_SANDBOX (unpackaged): a copy of the real stores never writes into a real
 * folder, so an agent there with unsaved work just stays open.
 */
export function closeGuardMayWrite(cwd: string): boolean {
  const m = mode()
  if (m === 'on') return true
  const sandbox = m === 'sandbox' || (!app.isPackaged && !!process.env.COVE_E2E_CLOSE_SANDBOX)
  return sandbox && insideSandbox(safeReal(cwd), sandboxRoots())
}
const safeReal = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** The Mac is busy: load over the gate's threshold, or a heavy job (e2e, build, xcodebuild) runs. */
function macBusy(): boolean {
  return loadHigh(loadSample()) || gateJobs().some((j) => j.state === 'running')
}

/**
 * What it removed, kept and why, one line each, in `<userData>/conductor-cleanup.log`: the record
 * to check that nothing real was ever removed by a test (the process, its mode and pid are on it).
 */
function logLine(text: string): void {
  try {
    const dir = app.getPath('userData')
    mkdirSync(dir, { recursive: true })
    appendFileSync(
      join(dir, 'conductor-cleanup.log'),
      `${new Date().toISOString()} pid=${process.pid} mode=${mode()} ${text}\n`
    )
  } catch {
    // only a record
  }
}

// --- Dependencies on the machine ---------------------------------------------------------------

let busyProbe: (chatId: string) => boolean = () => false
export function setCleanupBusyProbe(fn: (chatId: string) => boolean): void {
  busyProbe = fn
}
/** One card's Delete: real work now (a turn, background tasks), and putting an idle agent to sleep. */
let workProbe: { working: (chatId: string) => boolean; sleep: (chatId: string) => void } | null =
  null

/**
 * Sizes. Never part of a decision, and never walked by a scheduled run: a scheduled run uses only
 * what is already known (`cachedSize`, else 0). A size is measured only when the person opens a dry
 * run (`measuredSize`): one folder at a time, `nice -n 19`, skipping node_modules / build output /
 * .git, with a timeout, kept for a day, and not at all while the Mac is busy.
 */
const SIZE_KEEP_MS = 24 * 3_600_000
const sizes = new Map<string, { at: number; bytes: number }>()
let sizeQueue: Promise<unknown> = Promise.resolve()

function cachedSize(path: string): number | null {
  const c = sizes.get(path)
  return c && Date.now() - c.at < SIZE_KEEP_MS ? c.bytes : null
}

function measuredSize(path: string): Promise<number> {
  const known = cachedSize(path)
  if (known != null) return Promise.resolve(known)
  const next = sizeQueue.then(async () => {
    const again = cachedSize(path)
    if (again != null) return again
    if (off() || macBusy()) return 0
    if (mode() === 'sandbox' && !insideSandbox(path, sandboxRoots())) return 0
    const bytes = await measureSize(path)
    sizes.set(path, { at: Date.now(), bytes })
    return bytes
  })
  sizeQueue = next.catch(() => undefined)
  return next
}

/**
 * Working folders of every process (one lsof for the whole run). null when it could not look. First
 * ends stub agents orphaned by test runs (`stub-reaper.ts`): they sit in real worktrees for days and
 * would keep every one of them "in use".
 */
const cwdsInUse = async (): Promise<string[] | null> => {
  if (mode() === 'on') {
    const n = await reapOrphanStubs(logLine).catch(() => 0)
    if (n) await new Promise((r) => setTimeout(r, 1000))
  }
  return lsofCwds()
}

const lsofCwds = (): Promise<string[] | null> =>
  new Promise((resolve) => {
    const child = execFile(
      'lsof',
      ['-d', 'cwd', '-Fpn'],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      // lsof exits 1 when some process could not be read; what it did list is still good.
      (_err, out) => {
        const paths = (out ?? '')
          .split('\n')
          .filter((l) => l.startsWith('n'))
          .map((l) => l.slice(1))
        resolve(paths.length ? paths : null)
      }
    )
    trackChild(child)
  })

function realDeps(measure: boolean): Deps {
  const sandbox = mode() === 'sandbox'
  const allowPath = sandbox ? (p: string) => insideSandbox(p, sandboxRoots()) : undefined
  return {
    now: () => Date.now(),
    isRunning: (id) => busyProbe(id),
    cwdsInUse,
    sizeOf: measure ? measuredSize : async (p) => cachedSize(p) ?? 0,
    allowPath,
    removeCopy: async (project, wt, opts) => {
      // The last line of defence: a test instance never removes, a sandbox only its temp folders.
      if (off() || (allowPath && !(allowPath(wt) && allowPath(project)))) {
        logLine(`REFUSED remove ${wt} (project ${project}): not allowed in this mode`)
        return false
      }
      const { removeCopy } = await import('./chat-copy')
      const ok = await removeCopy(project, wt, opts)
      logLine(
        `${ok ? 'removed' : 'remove failed'} ${wt} (project ${project})${opts?.keepBranch ? ', branch kept' : ''}`
      )
      if (ok) sizes.delete(wt)
      return ok
    },
    deleteChat,
    forgetGit,
    // A closed agent's folder that still holds work: committed to a rescue branch, settings copied,
    // before the folder goes with the agent (never in a test instance, never outside a sandbox).
    rescue: async (c) => {
      if (off() || !c.cwd || (allowPath && !(allowPath(c.cwd) && allowPath(c.projectPath))))
        return false
      const { settleForClose } = await import('./close-guard-core')
      const r = await settleForClose(
        {
          cwd: c.cwd,
          projectPath: c.projectPath,
          title: c.title,
          ticket: c.ticket,
          reviewer: false
        },
        { write: true }
      ).catch(() => null)
      logLine(`rescue before delete ${c.cwd}: ${r?.verdict ?? 'error'} ${r?.words ?? ''}`)
      return r?.verdict === 'close'
    },
    wasCleaned: (id) => !!read().folderGone[id],
    detached: (id) => {
      // The next message, from the window or the phone, cuts a fresh folder from main.
      markPendingBranch(id)
    }
  }
}

let override: Deps | null = null
/** Tests only: run with stand-ins for the machine. */
export function _setCleanupDeps(d: Deps | null): void {
  override = d
}
/** `measure`: the person asked to see sizes (a dry run). Scheduled runs never measure. */
const deps = (measure = false): Deps => override ?? realDeps(measure)

// --- What the windows see ---------------------------------------------------------------------

const toPreview = (i: PlanItem): PreviewItem => ({
  chatId: i.chatId,
  workspaceId: i.workspaceId,
  project: i.project,
  title: i.title,
  ticket: i.ticket,
  state: i.state,
  idleDays: i.idleDays,
  bytes: i.bytes,
  safe: i.verdict.safe,
  label: i.verdict.safe ? undefined : keptLabel(i.verdict.reason)
})

let running = false

export function cleanupView(workspaceId: string): CleanupView {
  const s = read()
  return {
    days: cleanupDays(),
    first: s.first,
    proposal: s.proposal,
    // Nothing in Closed is ever kept (2026-12-09): no banner about kept agents.
    keptNotice: [],
    line: s.lines[workspaceId]?.text ?? null,
    running
  }
}

/** Closed cards: "deletes in N days", or why it is kept. Absent when auto is Off. */
export function cardInfo(
  chatId: string,
  closedAt: number | null,
  updatedAt: number,
  cwd: string | null = null
): { removesInDays?: number; deletesAt?: number; keptReason?: string; folderGone?: boolean } {
  const gone0 = peek().folderGone
  const s = { folderGone: gone0 }
  const gone = s.folderGone[chatId] ? { folderGone: true } : {}
  const days = cleanupRule().days
  // Off keeps no word: nothing is deleted by itself. Not closed: no word of this kind.
  if (days <= 0 || closedAt == null) return { ...gone }
  // 2026-12-09, "no 'kept' state is allowed in closed": a closed card reads only its countdown. No pin,
  // no "keep", no unsaved or unmerged work holds it back (such an agent is never closed: it stays open
  // as Not finished); its folder is saved to a rescue branch and goes with it.
  void cwd
  const start = clockStart({ closedAt, updatedAt })
  return {
    removesInDays: daysLeft(start, days, Date.now()),
    deletesAt: deletesAt(start, days),
    ...gone
  }
}

/** The rule changed (days, or the first OK): every Conductor's Closed line and cards say it again. */
function changedConductors(): void {
  const rows = getDb()
    .prepare('SELECT id FROM workspaces WHERE conductorChatId IS NOT NULL')
    .all() as { id: string }[]
  changedAll(rows.map((r) => r.id))
}

function changedAll(workspaceIds: Iterable<string>): void {
  for (const workspaceId of new Set(workspaceIds))
    broadcastToWindows('conductor:changed', { workspaceId })
  broadcastToWindows('projects:changed', {})
  macAsksChanged('old-agents')
}

/** What a run would do, for the person to read first. Changes nothing. */
export async function previewCleanup(days: number): Promise<PreviewItem[]> {
  if (off()) return []
  const s = read()
  const items = await planCleanup(getDb(), days, deps(true), new Set(s.exempt))
  return items.map(toPreview).sort((a, b) => b.bytes - a.bytes)
}

function noteKept(s: State, r: RunResult): void {
  const now = Date.now()
  for (const k of r.kept) {
    if (NOT_A_COPY.includes(k.reason)) {
      delete s.kept[k.chatId]
      continue
    }
    const was = s.kept[k.chatId]
    s.kept[k.chatId] = {
      reason: k.reason,
      workspaceId: k.workspaceId,
      since: was?.since ?? now,
      // A different reason is news again.
      told: was && was.reason === k.reason ? was.told : false
    }
  }
  for (const gone of r.removed) delete s.kept[gone.chatId]
}

function postLines(r: RunResult): string[] {
  const touched = new Set<string>()
  for (const w of new Set([...r.removed, ...r.kept].map((x) => x.workspaceId))) {
    const text = lineFor(r, w)
    if (!text) continue
    // Housekeeping: the record only, never a line in the Conductor's chat.
    logLine(`run line for ${w}: ${text}`)
    touched.add(w)
  }
  return [...touched]
}

/** Do a run now for the given chats (or everything due). Used by the job and by Clean up now. */
export async function runCleanup(days: number, only: string[] | null): Promise<RunResult | null> {
  if (running || days <= 0 || off()) return null
  running = true
  broadcastToWindows('conductor:cleanup-running', { running: true })
  try {
    const s0 = read()
    const all = await applyCleanup(getDb(), days, deps(), only, new Set(s0.exempt))
    const r: RunResult = { ...all, kept: all.kept.filter((k) => !NOT_A_COPY.includes(k.reason)) }
    for (const x of r.removed) logLine(`record deleted: ${x.title} (${x.chatId})`)
    // Read again: the state may have changed while it ran (Keep pressed, days changed).
    const s = read()
    noteKept(s, r)
    s.proposal = null
    const workspaces = postLines(r)
    write(s)
    changedAll([
      ...workspaces,
      ...r.kept.map((k) => k.workspaceId),
      ...r.removed.map((k) => k.workspaceId)
    ])
    return r
  } finally {
    running = false
    broadcastToWindows('conductor:cleanup-running', { running: false })
  }
}

/**
 * The scheduled run. With auto on: closed agents with unmerged work are marked kept; and when
 * something would be deleted for the first time, a proposal is made for the person instead.
 */
export async function autoRun(): Promise<RunResult | null | 'asked'> {
  const days = cleanupDays()
  if (days <= 0 || off()) return null
  const s = read()
  if (s.first === 'keep') return null
  if (s.first === 'ask') {
    if (running) return null
    const plan = await planCleanup(getDb(), days, deps(), new Set(s.exempt))
    const safe = plan.filter((i) => i.verdict.safe)
    const kept = plan.filter((i) => !i.verdict.safe && !NOT_A_COPY.includes(i.verdict.reason))
    // Kept ones are marked now (nothing is deleted by marking), so they are told about too.
    const fresh = read()
    noteKept(fresh, {
      days,
      removed: [],
      kept: kept.map((i) => ({
        chatId: i.chatId,
        workspaceId: i.workspaceId,
        title: i.title,
        reason: (i.verdict as { reason: RefuseReason }).reason
      })),
      freed: 0
    })
    fresh.proposal = safe.length
      ? {
          at: Date.now(),
          days,
          bytes: safe.reduce((n, i) => n + i.bytes, 0),
          items: safe.map((i) => ({
            chatId: i.chatId,
            title: i.title,
            project: i.project,
            bytes: i.bytes
          })),
          kept: kept.map((i) => ({
            chatId: i.chatId,
            title: i.title,
            label: i.verdict.safe ? '' : keptLabel(i.verdict.reason)
          }))
        }
      : null
    write(fresh)
    changedAll(plan.map((i) => i.workspaceId))
    return 'asked'
  }
  return runCleanup(days, null)
}

// --- Choices ---------------------------------------------------------------------------------

export async function setCleanupDays(raw: unknown): Promise<number> {
  const days = normalizeDays(raw)
  kvSet(DAYS_KEY, String(days))
  const s = read()
  // A proposal made for other days is stale.
  if (s.proposal) {
    s.proposal = null
    write(s)
  }
  if (days > 0 && s.first === 'keep') {
    s.first = 'ask'
    write(s)
  }
  broadcastToWindows('conductor:changed', {})
  changedConductors()
  if (days > 0 && s.first === 'ask') void autoRun().catch(() => undefined)
  return days
}

/** The first-run question: 'now' cleans up and lets it run quietly after; 'keep' turns it off. */
/** `shown`: the agents that were on the card. Only those go now, however many are due by then. */
export async function answerFirstRun(
  choice: 'now' | 'keep',
  shown?: string[]
): Promise<RunResult | null> {
  const s = read()
  const only = shown ?? s.proposal?.items.map((i) => i.chatId) ?? null
  if (choice === 'keep') {
    s.first = 'keep'
    s.proposal = null
    write(s)
    kvSet(DAYS_KEY, '0')
    changedConductors()
    return null
  }
  s.first = 'ok'
  s.proposal = null
  write(s)
  changedConductors()
  return runCleanup(cleanupDays() || 30, only)
}

/** The kept notice was seen: stop showing it. The closed card keeps its label. */
export function markTold(chatIds: string[]): void {
  const s = read()
  for (const id of chatIds) if (s.kept[id]) s.kept[id].told = true
  write(s)
  changedAll(chatIds.map((id) => s.kept[id]?.workspaceId).filter((x): x is string => !!x))
}

/** Keep: never cleaned automatically, and no more notice about it. */
export function keepForever(chatId: string): void {
  const s = read()
  const ws = s.kept[chatId]?.workspaceId
  if (!s.exempt.includes(chatId)) s.exempt.push(chatId)
  delete s.kept[chatId]
  write(s)
  changedAll(ws ? [ws] : [])
}

/** Discard: the person's own word. Folder (when it is a worktree of the project) and record go. */
export async function discardKept(chatId: string): Promise<{ ok: boolean; reason?: string }> {
  if (off()) return { ok: false, reason: 'off in a test run' }
  const ws = getDb().prepare('SELECT workspaceId FROM chats WHERE id = ?').get(chatId) as
    { workspaceId: string } | undefined
  const r = await discardAgent(getDb(), chatId, deps())
  if (r.ok) {
    const s = read()
    delete s.kept[chatId]
    s.exempt = s.exempt.filter((x) => x !== chatId)
    write(s)
    changedAll(ws ? [ws.workspaceId] : [])
  }
  return r.ok ? { ok: true } : { ok: false, reason: r.reason ? keptLabel(r.reason) : 'unknown' }
}

export function dismissLine(workspaceId: string): void {
  const s = read()
  delete s.lines[workspaceId]
  write(s)
  changedAll([workspaceId])
}

// --- The fast layer: a finished agent's folder ------------------------------------------------

let folderBusy = false

/** A line in the project's Conductor chat (Main), where the person reads what the Conductor did. */
/**
 * What a cleanup did, for the record only. 2026-12-22, "This message is so confusing man": these
 * lines ("Freed the folder of 1 finished agent…", "… got a fresh folder…", "Cleaned up N old
 * worktrees…") went into the Conductor's chat, one per run, hundreds of them, on the Mac and the
 * phone. Housekeeping the person does not need to see: it goes to conductor-cleanup.log, never to
 * the chat. (Lines already in a chat are hidden: `isHousekeepingEvent`.)
 */
function sayInMain(workspaceId: string, text: string): void {
  logLine(`said nothing in ${workspaceId}'s Conductor (housekeeping): ${text}`)
}

/** Cleanups that happen close together are ONE line in the chat, not one each. */
const MERGE_MS = Number(process.env.COVE_E2E_CLEANUP_MERGE_MS) || 20_000
interface PendingFolders {
  tickets: string[]
  count: number
  freed: number
  rescued: number
  unsaved: Set<string>
  timer: ReturnType<typeof setTimeout>
}
const pendingFolders = new Map<string, PendingFolders>()

function foldersLine(p: PendingFolders): string {
  const n = p.count
  const who = p.tickets.length ? ` (${p.tickets.join(', ')})` : ''
  return (
    `Freed the folder${n === 1 ? '' : 's'} of ${n} finished agent${n === 1 ? '' : 's'}${who}` +
    `${p.freed > 0 ? `, ${formatBytes(p.freed)}` : ''}. ${n === 1 ? 'Its chat stays' : 'Their chats stay'}; a new message gives ${n === 1 ? 'it' : 'them'} a fresh folder from main.` +
    `${p.rescued ? ` .superagent files were moved to the project's .superagent/from-agents.` : ''}` +
    `${p.unsaved.size ? ` Kept ${p.unsaved.size} with unsaved work.` : ''}`
  )
}

function queueFolderLine(r: FolderRunResult, workspaceId: string): void {
  const done = r.cleaned.filter((x) => x.workspaceId === workspaceId)
  if (!done.length) return
  const kept = r.kept.filter((x) => x.workspaceId === workspaceId && !NOT_A_COPY.includes(x.reason))
  let p = pendingFolders.get(workspaceId)
  if (p) clearTimeout(p.timer)
  else
    p = {
      tickets: [],
      count: 0,
      freed: 0,
      rescued: 0,
      unsaved: new Set(),
      timer: undefined as never
    }
  for (const d of done) {
    p.count++
    p.freed += d.bytes
    if (d.rescued) p.rescued++
    if (d.ticket != null) p.tickets.push(`#${d.ticket}`)
  }
  for (const k of kept) if (k.reason === 'dirty') p.unsaved.add(k.chatId)
  const mine = p
  p.timer = setTimeout(() => {
    pendingFolders.delete(workspaceId)
    sayInMain(workspaceId, foldersLine(mine))
    changedAll([workspaceId])
  }, MERGE_MS)
  p.timer.unref?.()
  pendingFolders.set(workspaceId, p)
}

/** One pass of the fast layer. `only`/`manual`: Clean up now, all finished agents, no grace. */
export async function runFolderCleanup(
  opts: { only?: string[]; manual?: boolean; lowDisk?: boolean } = {}
): Promise<FolderRunResult | null> {
  const grace = opts.manual ? null : folderGraceMs(folderChoice())
  if (!opts.manual && grace == null) return null
  if (folderBusy || off()) return null
  // A scheduled or poked run waits while the Mac is busy; the person's Clean up now does not, and
  // neither does the disk sweep when the disk is low (agents build all day: it would never run).
  if (!opts.manual && !opts.lowDisk && macBusy()) return null
  folderBusy = true
  try {
    const r = await applyFolderCleanup(
      getDb(),
      grace,
      deps(),
      opts.only ?? null,
      new Set(read().exempt)
    )
    const s = read()
    for (const k of r.kept) {
      if (NOT_A_COPY.includes(k.reason)) delete s.folderKept[k.chatId]
      else s.folderKept[k.chatId] = k.reason
    }
    for (const c of r.cleaned) {
      delete s.folderKept[c.chatId]
      s.folderGone[c.chatId] = { at: Date.now(), branch: null, workspaceId: c.workspaceId }
    }
    write(s)
    const touched = new Set([...r.cleaned, ...r.kept].map((x) => x.workspaceId))
    for (const w of touched) {
      queueFolderLine(r, w)
    }
    changedAll(touched)
    return r
  } finally {
    folderBusy = false
  }
}

let pokeTimer: ReturnType<typeof setTimeout> | null = null
/**
 * Something changed in a Conductor (an agent closed, finished a turn): look again soon. Cheap when
 * nothing is due (the database alone answers), so it may be called often.
 */
export function pokeFolderCleanup(): void {
  if (off() || !stop || pokeTimer || folderGraceMs(folderChoice()) == null) return
  pokeTimer = setTimeout(() => {
    pokeTimer = null
    void runFolderCleanup().catch((e) => console.error('[conductor-cleanup] folders', e))
  }, 5_000)
  pokeTimer.unref?.()
}

/**
 * A chat whose folder the fast layer took got a fresh one (its next message cut it): tell the
 * Conductor, once, so neither it nor the person wonders where the old branch went.
 */
export function freshFolderCut(chatId: string, cwd: string): void {
  const s = read()
  const gone = s.folderGone[chatId]
  if (!gone) return
  delete s.folderGone[chatId]
  write(s)
  const r = getDb().prepare('SELECT title, ticketNumber FROM chats WHERE id = ?').get(chatId) as
    { title: string | null; ticketNumber: number | null } | undefined
  const name = `${r?.ticketNumber != null ? `#${r.ticketNumber} ` : ''}${r?.title || 'An agent'}`
  sayInMain(
    gone.workspaceId,
    `${name} got a fresh folder from current main (${worktreeRest(cwd) ?? cwd}); its old one was cleaned up after it finished.`
  )
  changedAll([gone.workspaceId])
}

// The "Folders" line: how many agent folders there are (the database answers), and their size only
// when every one is already known from a dry run the person opened. Nothing is measured here: this
// is asked for on every change of any Conductor, and it used to walk every worktree with du.
export function foldersView(): ConductorFoldersView {
  const list = off() ? [] : agentFolders(getDb())
  const known = list.map((f) => cachedSize(f.cwd))
  const bytes =
    list.length && known.every((b) => b != null) ? known.reduce((a, b) => a! + b!, 0) : null
  return { choice: folderChoice(), count: list.length, bytes, running: folderBusy }
}

export async function foldersPreview(): Promise<ConductorFolderItem[]> {
  if (off()) return []
  const list = await planFolders(getDb(), null, deps(true), new Set(read().exempt))
  return list
    .filter((i) => !(!i.verdict.safe && NOT_A_COPY.includes(i.verdict.reason)))
    .map((i) => ({
      chatId: i.chatId,
      workspaceId: i.workspaceId,
      project: i.project,
      title: i.title,
      ticket: i.ticket,
      state: i.state,
      bytes: i.bytes,
      safe: i.verdict.safe,
      label: i.verdict.safe ? undefined : keptLabel(i.verdict.reason)
    }))
    .sort((a, b) => b.bytes - a.bytes)
}

export function setFolderChoice(raw: unknown): FolderChoice {
  const c = normalizeFolderChoice(raw)
  kvSet(FOLDER_KEY, c)
  changedAll([])
  pokeFolderCleanup()
  return c
}

// --- The sweep: what agents left in every project's .worktrees ---------------------------------

const SWEEP_LAST_KEY = 'conductor.folderSweepLastRun'
const SWEEP_KEPT_KEY = 'conductor.folderSweepKept'
const SWEEP_EVERY_MS = 24 * 3_600_000
/** Its first look after launch, with the fast layer's (never at start-up itself). */
export const SWEEP_FIRST_MS = FOLDER_FIRST_MS
let sweepBusy = false
let sweptThisLaunch = false

/**
 * Folders no chat uses any more, in every project: folders of links go, clean worktrees already on
 * the remote main go (only while folder cleanup is not Off), work not on main is kept and named
 * once in the Conductor chat. Once after launch, then once a day; a scheduled run waits while the
 * Mac is busy. See folder-sweep-core.ts for the rules.
 */
export async function runFolderSweep(
  opts: { force?: boolean } = {}
): Promise<SweepResult[] | null> {
  if (off() || sweepBusy) return null
  if (!opts.force) {
    const last = Number(kvGet(SWEEP_LAST_KEY) ?? '')
    const due = !sweptThisLaunch || !(last > 0) || Date.now() - last >= SWEEP_EVERY_MS
    if (!due) return null
    if (mode() !== 'sandbox' && macBusy()) return null
  }
  sweepBusy = true
  try {
    sweptThisLaunch = true
    kvSet(SWEEP_LAST_KEY, String(Date.now()))
    const d = deps()
    const db = getDb()
    const results = await sweepAll({
      now: () => Date.now(),
      projects: () =>
        db.prepare('SELECT id AS workspaceId, path FROM workspaces').all() as {
          workspaceId: string
          path: string
        }[],
      free: (path) => folderUse(db, path).state === 'free',
      chatCwds: () =>
        (
          db.prepare("SELECT cwd FROM chats WHERE cwd IS NOT NULL AND cwd <> ''").all() as {
            cwd: string
          }[]
        ).map((r) => r.cwd),
      cwdsInUse: d.cwdsInUse,
      removeCopy: d.removeCopy,
      worktrees: folderChoice() !== 'off',
      allowPath: d.allowPath,
      log: logLine
    })
    let kept: Record<string, string> = {}
    try {
      kept = JSON.parse(kvGet(SWEEP_KEPT_KEY) ?? '{}') as Record<string, string>
    } catch {
      kept = {}
    }
    const touched: string[] = []
    for (const r of results) {
      const sig = keptSig(r)
      const line = sweepLine(r, sig !== (kept[r.workspaceId] ?? ''))
      kept[r.workspaceId] = sig
      if (r.shells.length || r.worktrees.length || r.metas || r.pruned) touched.push(r.workspaceId)
      if (!line) continue
      logLine(`sweep: ${r.projectPath}: ${line}`)
      sayInMain(r.workspaceId, line)
    }
    kvSet(SWEEP_KEPT_KEY, JSON.stringify(kept))
    if (touched.length) changedAll(touched)
    return results
  } finally {
    sweepBusy = false
  }
}

// --- The disk sweep's worktree pass ------------------------------------------------------------

/** A worktree the cleanup left on disk because it holds work: Settings → Advanced lists them. */
export interface KeptWorktree {
  path: string
  project: string
  /** The agent's title, or the folder's name when no agent uses it any more. */
  title: string
  ticket: number | null
  reason: 'unsaved' | 'unmerged'
}

/**
 * The disk sweep's (daily, low disk, Clean now) pass over every project's worktrees: finished agents'
 * folders that are safe (`runFolderCleanup`), folders no agent uses (`runFolderSweep`, with `git
 * worktree prune`). On low disk it does not wait for a calm Mac. Off with folder cleanup Off.
 */
export async function worktreeSweep(lowDisk: boolean): Promise<{ folders: number } | null> {
  if (off() || folderGraceMs(folderChoice()) == null) return null
  const a = await runFolderCleanup({ lowDisk }).catch(() => null)
  const b = await runFolderSweep({ force: true }).catch(() => null)
  const folders = (a?.cleaned.length ?? 0) + (b ?? []).reduce((n, r) => n + r.worktrees.length, 0)
  const pruned = (b ?? []).reduce((n, r) => n + r.pruned, 0)
  logLine(
    `disk sweep (${lowDisk ? 'low disk' : 'scheduled'}): removed ${folders} worktree folder(s), pruned ${pruned} record(s), kept ${keptWorktrees().length} with work`
  )
  return { folders }
}

/** What the cleanup keeps because it holds work, from the last runs: agents' folders and loose ones. */
export function keptWorktrees(): KeptWorktree[] {
  // Read only (records and existsSync), so a test copy of real data shows its list too.
  const out: KeptWorktree[] = []
  const db = getDb()
  const seen = new Set<string>()
  for (const [chatId, reason] of Object.entries(read().folderKept)) {
    if (reason !== 'dirty' && reason !== 'unmerged') continue
    const r = db
      .prepare(
        `SELECT c.title, c.ticketNumber, c.cwd, w.name FROM chats c JOIN workspaces w ON w.id = c.workspaceId
         WHERE c.id = ?`
      )
      .get(chatId) as
      | { title: string | null; ticketNumber: number | null; cwd: string | null; name: string }
      | undefined
    if (!r?.cwd || seen.has(r.cwd) || busyProbe(chatId) || !existsSync(r.cwd)) continue
    seen.add(r.cwd)
    out.push({
      path: r.cwd,
      project: r.name,
      title: r.title || r.cwd.split('/').pop() || r.cwd,
      ticket: r.ticketNumber,
      reason: reason === 'dirty' ? 'unsaved' : 'unmerged'
    })
  }
  let sigs: Record<string, string> = {}
  try {
    sigs = JSON.parse(kvGet(SWEEP_KEPT_KEY) ?? '{}') as Record<string, string>
  } catch {
    sigs = {}
  }
  for (const [workspaceId, sig] of Object.entries(sigs)) {
    const project = getWorkspace(workspaceId)?.name ?? ''
    for (const part of sig.split('|').filter(Boolean)) {
      const at = part.lastIndexOf(':')
      const path = part.slice(0, at)
      const reason = part.slice(at + 1)
      // A dot folder in .worktrees (.superagent) is not a worktree.
      if (seen.has(path) || (path.split('/').pop() ?? '').startsWith('.') || !existsSync(path))
        continue
      seen.add(path)
      out.push({
        path,
        project,
        title: path.split('/').pop() ?? path,
        ticket: null,
        reason: reason === 'unsaved' ? 'unsaved' : 'unmerged'
      })
    }
  }
  return out
}

// --- Start ------------------------------------------------------------------------------------

let stop: (() => void) | null = null
const LAST_RUN_KEY = 'conductor.cleanupLastRun'

/**
 * The slow layer's scheduled look: runs only when a day has passed since the last run, nobody has
 * used the Mac for ten minutes and it is not busy; else it looks again in half an hour.
 */
export async function scheduledSlowRun(): Promise<string> {
  if (off()) return 'off'
  const last = Number(kvGet(LAST_RUN_KEY) ?? '')
  const decision = scanDecision({
    now: Date.now(),
    lastRun: Number.isFinite(last) && last > 0 ? last : null,
    idleMs: powerMonitor.getSystemIdleTime() * 1000,
    ...loadSample(),
    heavyJobs: gateJobs().filter((j) => j.state === 'running').length
  })
  if (decision !== 'run') return decision
  kvSet(LAST_RUN_KEY, String(Date.now()))
  await autoRun()
  return 'run'
}

/** Not at launch: the slow look after half an hour, the fast one after ten minutes. Off in a test. */
export function startConductorCleanup(opts: {
  busy: (chatId: string) => boolean
  working?: (chatId: string) => boolean
  sleep?: (chatId: string) => void
}): void {
  setCleanupBusyProbe(opts.busy)
  if (opts.working && opts.sleep) workProbe = { working: opts.working, sleep: opts.sleep }
  if (stop) return
  const m = mode()
  if (m === 'off') return
  hookChildExit()
  const quick = m === 'sandbox'
  // The e2e (sandbox) wants the real scheduled paths, just sooner, and on its temp folders only.
  const slow = startSchedule(() => (quick ? autoRun() : scheduledSlowRun()), {
    first: quick ? 800 : CLEANUP_FIRST_MS,
    every: quick ? 24 * 3_600_000 : CLEANUP_RETRY_MS
  })
  const fast = startSchedule(() => runFolderCleanup(), {
    first: quick ? 400 : FOLDER_FIRST_MS,
    every: quick ? 1500 : FOLDER_EVERY_MS
  })
  const sweep = startSchedule(() => runFolderSweep(), {
    first: quick ? 600 : SWEEP_FIRST_MS,
    every: quick ? 1500 : CLEANUP_RETRY_MS
  })
  stop = () => {
    slow()
    fast()
    sweep()
  }
}

/** On quit: no more runs, and no git, lsof or size left running behind the app. */
export function stopConductorCleanup(): void {
  stop?.()
  stop = null
  if (pokeTimer) clearTimeout(pokeTimer)
  pokeTimer = null
  for (const id of [...triageRuns.keys()]) endTriage(id)
  killCleanupChildren()
}

// --- Deleting several agents at once ---------------------------------------------------------
// The Conductor's conductor_delete_sessions tool and the Closed filter's "Delete all closed": one
// confirmation in a window, an Undo window, then the delete (conductor-bulk-flow.ts has the life
// of a request, the core has the judging). A test instance (`off`) never touches a folder: the
// plan treats every folder as "not ours" (needs a tick, and a tick removes the chat only).

/** A filter from a window or a tool, checked. null when it is none. */
export function parseBulkFilter(raw: unknown): BulkFilter | null {
  const f = raw as { kind?: unknown; before?: unknown; tickets?: unknown } | null
  if (!f || typeof f !== 'object') return null
  if (f.kind === 'closed') return { kind: 'closed' }
  if (f.kind === 'closed-before')
    return typeof f.before === 'number' && Number.isFinite(f.before)
      ? { kind: 'closed-before', before: f.before }
      : null
  if (f.kind === 'numbers' && Array.isArray(f.tickets)) {
    const t = f.tickets.filter((n): n is number => Number.isInteger(n))
    return t.length ? { kind: 'numbers', tickets: t.slice(0, 500) } : null
  }
  return null
}

/** The open confirmations, in every window and on every phone (conductor-bulk-asks.ts). */
let tellPhones: (e: WireBulkEvent) => void = () => {}
const bulkAsks = new BulkAsks({
  windows: (channel, payload) => broadcastToWindows(channel, payload),
  phones: (e) => tellPhones(e),
  over: (requestId) => endTriage(requestId)
})
const triageRuns = new Map<string, { aborted: boolean }>()

/** Where the phones hear about a delete that waits for the person (companion/index.ts). */
export function setBulkPhones(fn: (e: WireBulkEvent) => void): void {
  tellPhones = fn
}

/** One agent's Delete, from the Mac's card or a phone. Never throws. */
export async function deleteOneAgent(ws: string, chatId: string, choice?: OneChoice): Promise<OneResult> {
  try {
    return await bulkFlow().deleteOne(ws, chatId, choice)
  } catch (err) {
    logLine(`card delete failed: ${String(err)}`)
    return { kind: 'failed', why: 'Something went wrong. Nothing was deleted.' }
  }
}

/** The look alone, for a question that has to be asked again. */
export const lookOneAgent = (ws: string, chatId: string): Promise<OneLook> => bulkFlow().lookOne(ws, chatId)

/** "Clean up old agents?" when it waits for the person, for the phones (companion/mac-asks-live.ts). */
export function oldAgentsAsk(): ConductorCleanupProposal | null {
  const s = peek()
  return s.first === 'ask' && cleanupDays() > 0 ? s.proposal : null
}

/** The phone's side of the same confirmation: what is open, the check, the answer and the Undo. */
export const bulkForPhone = {
  state: () => bulkAsks.snapshot(),
  triage: (requestId: string): boolean => {
    if (!bulkAsks.get(requestId)) return false
    startTriage(requestId)
    return true
  },
  answer: (requestId: string, ticked: string[] | null) => bulkAsks.answer(requestId, ticked),
  undo: (batchId: string): boolean => bulkFlow().undo(batchId)
}

function endTriage(requestId: string): void {
  const run = triageRuns.get(requestId)
  if (run) run.aborted = true
  triageRuns.delete(requestId)
}

/**
 * The delete dialog's helper: settles every agent that needed a tick (saves what must be saved,
 * never deletes) one at a time in the background and tells the window how far it is. A test
 * instance reads but writes nothing (`write: false`).
 */
export function startTriage(requestId: string): boolean {
  const e = bulkAsks.get(requestId)
  if (!e) return false
  if (triageRuns.has(requestId)) {
    // Another place (a window, a phone) started it: this one only needs to know where it stands.
    bulkAsks.repeat(requestId)
    return false
  }
  const sig = { aborted: false }
  triageRuns.set(requestId, sig)
  const ids = e.plan.items.filter((i) => i.outcome === 'tick').map((i) => i.chatId)
  const write = !(off() && !override)
  void (async () => {
    let items: TriageItem[] = []
    let failed = false
    try {
      items = await triageAgents(getDb(), e.workspaceId, ids, bulkDeps(), {
        write,
        signal: sig,
        pauseMs: app.isPackaged ? 0 : Number(process.env.COVE_E2E_TRIAGE_MS) || 0,
        onProgress: (done, total) => {
          if (!sig.aborted) bulkAsks.triage({ type: 'progress', requestId, done, total })
        }
      })
    } catch (err) {
      failed = true
      logLine(`triage failed: ${String(err)}`)
    }
    if (sig.aborted) return
    // Anything it did not reach still goes when the person says Delete (2026-12-15): said, never kept.
    const have = new Set(items.map((i) => i.chatId))
    for (const id of ids)
      if (!have.has(id))
        items.push({
          chatId: id,
          verdict: 'clear',
          words: lostWords(['its folder: could not be checked, so nothing was saved']),
          details: []
        })
    const c = (v: string): number => items.filter((i) => i.verdict === v).length
    logLine(
      `triage: ${c('clear')} cleared, ${c('ask')} to ask, ${c('keep')} kept (${write ? 'saved' : 'read only'})`
    )
    bulkAsks.triage({
      type: 'done',
      requestId,
      items,
      ...(failed ? { failed: true } : {})
    })
  })()
  return true
}

function bulkDeps(): Deps {
  const d = deps()
  // A real-data check of the delete card (COVE_E2E_BULK_READ, never in a packaged build): the plan
  // reads the agents' folders and the project's checkout as they are (git with GIT_OPTIONAL_LOCKS=0,
  // nothing written), so the card shows what the person's would. Removing stays refused: removeCopy
  // says no to every folder in this mode.
  if (off() && !override && process.env.COVE_E2E_BULK_READ && !app.isPackaged) return d
  return off() && !override ? { ...d, allowPath: () => false } : d
}

let flow: BulkFlow | null = null
function bulkFlow(): BulkFlow {
  return (flow ??= createBulkFlow({
    plan: (ws, filter) => planBulk(getDb(), ws, filter, bulkDeps(), new Set(read().exempt)),
    ask: (req) => bulkAsks.ask(req),
    apply: async (ws, ids, force, keepFolder) => {
      const r = await applyBulk(getDb(), ws, ids, force, bulkDeps(), keepFolder)
      for (const x of r.removed) logLine(`bulk delete: ${x.title} (${x.chatId})`)
      for (const k of r.kept) logLine(`bulk delete kept: ${k.title} (${k.chatId}) ${k.reason}`)
      const s = read()
      for (const x of r.removed) {
        delete s.kept[x.chatId]
        delete s.folderKept[x.chatId]
        delete s.folderGone[x.chatId]
        s.exempt = s.exempt.filter((e) => e !== x.chatId)
      }
      write(s)
      return r
    },
    prepare: (chatId) => {
      if (!workProbe) return 'ready'
      if (workProbe.working(chatId)) return 'working'
      if (busyProbe(chatId)) {
        // Awake but idle: asleep first (as the idle sleeper does; the next message wakes it).
        workProbe.sleep(chatId)
        logLine(`card delete: put idle ${chatId} to sleep first`)
      }
      return 'ready'
    },
    unmergedOf: async (chatId) => {
      const cwd = getChat(chatId)?.cwd
      if (!cwd) return { unmerged: null, branch: null }
      const g = await freshGit(cwd)
      return { unmerged: g.unmerged ?? null, branch: g.branch ?? null }
    },
    merge: async (ws, chatId) => {
      // A test instance (a copy of the person's stores) points at their real repos: never merge there.
      if (off() && !override)
        return { ok: false, why: 'Merging is off in a test run. Nothing was merged or deleted.' }
      const chat = getChat(chatId)
      const wsRow = getWorkspace(ws)
      if (!chat?.cwd || !wsRow)
        return { ok: false, why: 'Its folder is gone, so there is nothing to merge.' }
      const { mergeCopy } = await import('./chat-copy')
      const r = await mergeCopy(wsRow.path, chat.cwd, chat.title || 'Conductor agent', {
        leaving: [chatId]
      })
      forgetGit(chat.cwd)
      if (r.ok || r.reason === 'nothing') {
        logLine(`card delete: merged ${chat.title} (${chatId})`)
        return { ok: true }
      }
      if (r.reason === 'late' || r.reason === 'nested')
        return { ok: false, why: keepErrorText(r.reason, r.detail, r) }
      const why =
        r.reason === 'conflict'
          ? 'Its changes conflict with main.'
          : r.reason === 'base-dirty'
            ? 'Your project folder has uncommitted changes in the way.'
            : r.reason === 'not-worktree'
              ? 'Its folder is not a branch copy.'
              : 'Git refused the merge.'
      return { ok: false, why: `${why} Nothing was merged or deleted.` }
    },
    announce: (e) => {
      bulkAsks.event(e)
      if (e.type === 'done') changedAll([e.workspaceId])
    }
  }))
}

/**
 * Starts one delete request and says, when it is over, what happened. `by: 'agent'` when the
 * Conductor's tool asks (the person may be away: their phone gets a push), else the person did.
 */
export function startBulkDelete(
  workspaceId: string,
  filter: BulkFilter,
  by?: 'agent'
): Promise<string> {
  return bulkFlow().start(workspaceId, filter, by)
}

export function registerConductorCleanupIpc(): void {
  ipcMain.handle('conductor:cleanup-view', (_e, ws: string) => cleanupView(String(ws)))
  ipcMain.handle('conductor:cleanup-set-days', (_e, d: unknown) => setCleanupDays(d))
  ipcMain.handle('conductor:cleanup-preview', (_e, d: unknown) =>
    previewCleanup(normalizeDays(d) || 30)
  )
  ipcMain.handle('conductor:cleanup-run', async (_e, d: unknown, only: unknown) => {
    const ids = Array.isArray(only) ? only.map(String) : null
    const s = read()
    if (s.first !== 'ok') {
      s.first = 'ok'
      s.proposal = null
      write(s)
    }
    const r = await runCleanup(normalizeDays(d) || 30, ids)
    return r
      ? { removed: r.removed.length, freed: r.freed, kept: r.kept.length }
      : { removed: 0, freed: 0, kept: 0 }
  })
  ipcMain.handle('conductor:cleanup-first', (_e, c: unknown) =>
    answerFirstRun(c === 'keep' ? 'keep' : 'now').then((r) =>
      r ? { removed: r.removed.length, freed: r.freed, kept: r.kept.length } : null
    )
  )
  ipcMain.handle('conductor:cleanup-told', (_e, ids: unknown) =>
    markTold(Array.isArray(ids) ? ids.map(String) : [])
  )
  ipcMain.handle('conductor:cleanup-keep', (_e, id: string) => keepForever(String(id)))
  ipcMain.handle('conductor:cleanup-discard', (_e, id: string) => discardKept(String(id)))
  ipcMain.handle('conductor:cleanup-dismiss', (_e, ws: string) => dismissLine(String(ws)))
  ipcMain.handle('conductor:bulk-start', (_e, ws: unknown, raw: unknown) => {
    const filter = parseBulkFilter(raw)
    if (!filter || typeof ws !== 'string') return false
    void startBulkDelete(ws, filter).catch((err) => logLine(`bulk delete failed: ${String(err)}`))
    return true
  })
  ipcMain.handle(
    'conductor:delete-one',
    async (_e, ws: unknown, chatId: unknown, choice: unknown): Promise<OneResult> => {
      if (typeof ws !== 'string' || typeof chatId !== 'string') return { kind: 'gone' }
      const c: OneChoice | undefined =
        choice === 'merge' || choice === 'keep' || choice === 'discard' ? choice : undefined
      return deleteOneAgent(ws, chatId, c)
    }
  )
  ipcMain.handle('conductor:triage-start', (_e, requestId: unknown) =>
    typeof requestId === 'string' ? startTriage(requestId) : false
  )
  ipcMain.handle('conductor:bulk-answer', (_e, requestId: unknown, ticked: unknown) => {
    const r = bulkAsks.answer(String(requestId), Array.isArray(ticked) ? ticked.map(String) : null)
    return r === 'ok'
  })
  ipcMain.handle('conductor:bulk-undo', (_e, batchId: unknown) => bulkFlow().undo(String(batchId)))
  ipcMain.handle('conductor:folders', () => foldersView())
  ipcMain.handle('conductor:folders-set', (_e, c: unknown) => setFolderChoice(c))
  ipcMain.handle('conductor:folders-preview', () => foldersPreview())
  ipcMain.handle('conductor:folders-run', async (_e, only: unknown) => {
    const r = await runFolderCleanup({
      manual: true,
      only: Array.isArray(only) ? only.map(String) : undefined
    })
    return r
      ? {
          cleaned: r.cleaned.length,
          freed: r.freed,
          kept: r.kept.filter((k) => !NOT_A_COPY.includes(k.reason)).length
        }
      : { cleaned: 0, freed: 0, kept: 0 }
  })
}
