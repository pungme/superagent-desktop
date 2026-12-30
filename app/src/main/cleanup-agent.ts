import { app, ipcMain } from 'electron'
import { lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { statfs } from 'fs/promises'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { sizeText } from '../shared/big-items'
import {
  CLEANUP_PROMPT,
  CLEANUP_SYSTEM,
  cleanupLine,
  cleanupReason,
  decideCleanup,
  estimateText,
  gainOf,
  noCleanupState,
  parseAnswer,
  plainLine,
  type CleanupCard,
  type CleanupState,
  type CleanupThing,
  type CleanupView
} from '../shared/cleanup-agent'
import { accountEnv, listAccounts, markLimited } from './accounts'
import { agentBus } from './agent'
import { looseProcesses, memoryShort, stopLoose } from './agent-reclaim'
import { cacheRoots, provable } from './big-caches'
import { runClaudeRoutine } from './claude/routine'
import { createCleanupRun, type CleanupResult, type CleanupRun } from './cleanup-agent-core'
import { CLEANUP_MODE_KEY, cleanupMode } from './cleanup-mode'
import { CLEANUP_TOOLS, CLEANUP_WS, openCleanupRun } from './cleanup-tools'
import { loadSample } from './conductor-load'
import { cleanHome, clearProvable, deleteBigCache, deleteSupport, lastBiggest, oldSupport, refreshBiggest } from './disk-biggest'
import { autoCleanEnabled } from './disk-sweep'
import { diskCritical, diskLow } from './disk-sweep-rules'
import { healthLog } from './health'
import { workspaceMcpUrl } from './mcp'
import { runOnBestAccount } from './routine-accounts'
import { simulatorsToAsk, switchOffAndClear } from './sim-cleanup'
import { getDb, kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'
import { macAsksChanged } from './companion/mac-asks-live'

/**
 * The clean-up agent's wiring: what there is to look at, when it starts, the run, the card in the chat and the
 * person's answer. When and why: shared/cleanup-agent.ts. What its tools accept: cleanup-agent-core.ts.
 */
const STATE = 'cleanup.state'
const CARD = 'cleanup.card'
const MB = 1024 ** 2

/** Only inside this app's own test runs: `COVE_E2E_CLEANUP=1` with a made-up home. Processes are never looked at there. */
const testRun = (): boolean => !!process.env.COVE_USER_DATA || !!process.env.COVE_PERF_DATA
const realMac = (): boolean => !testRun() && cleanHome() === homedir()
const allowed = (): boolean =>
  process.platform === 'darwin' && (realMac() || (!app.isPackaged && process.env.COVE_E2E_CLEANUP === '1' && cleanHome() !== null))

function read<T>(key: string, otherwise: T): T {
  try {
    return (JSON.parse(kvGet(key) ?? 'null') as T | null) ?? otherwise
  } catch {
    return otherwise
  }
}

const state = (): CleanupState => ({ ...noCleanupState(), ...read<Partial<CleanupState>>(STATE, {}) })
const saveState = (s: Partial<CleanupState>): void => kvSet(STATE, JSON.stringify({ ...state(), ...s }))
const card = (): CleanupCard | null => read<CleanupCard | null>(CARD, null)

let running = false
export const cleanupView = (): CleanupView => ({ mode: cleanupMode(), card: card(), running })
const changed = (): void => {
  broadcastToWindows('cleanup:changed', cleanupView())
  macAsksChanged('clean-up')
}
function setCard(c: CleanupCard | null): void {
  if (JSON.stringify(c) === JSON.stringify(card())) return
  kvSet(CARD, JSON.stringify(c))
  changed()
}

export function setCleanupMode(mode: 'auto' | 'ask' | 'off'): CleanupView {
  kvSet(CLEANUP_MODE_KEY, mode)
  // The first question is answered by this; "off" takes every card away. The next look decides about a new one.
  if (card()?.type !== 'question' || mode === 'off') setCard(null)
  changed()
  return cleanupView()
}

const days = (at: number): string => {
  const d = Math.floor((Date.now() - at) / 86_400_000)
  return d < 1 ? 'changed today' : d === 1 ? 'last changed yesterday' : `last changed ${d} days ago`
}

/** Everything the rules left that somebody could decide about. Read-only. */
export async function cleanupThings(): Promise<CleanupThing[]> {
  const home = cleanHome()
  const big = await refreshBiggest()
  if (!home || !big) return []
  const now = Date.now()
  const out: CleanupThing[] = big.caches
    .filter((c) => lstatSync(c.path, { throwIfNoEntry: false }))
    .map((c) => ({
      id: `cache:${c.id}`,
      bytes: c.bytes,
      kind: 'cache',
      title: c.title,
      // In a project it is a build folder: say that a file put there by hand goes too.
      detail: cacheRoots(home).includes(c.root)
        ? `a cache of ${c.app}, ${days(c.touchedAt)}`
        : `a build folder of ${c.app}, ${days(c.touchedAt)}; anything saved in it by hand goes too`,
      may: provable(c, home, now) ? 'clear' : 'ask'
    }))
  for (const s of await oldSupport(now))
    if (s.bytes >= 500 * MB)
      out.push({
        id: `xcode:${s.id}`,
        bytes: s.bytes,
        kind: 'xcode',
        title: `Xcode files for ${s.name}`,
        detail: `copied from a device when it was plugged in, ${days(s.touchedAt)}; Xcode copies them again`,
        may: 'ask'
      })
  if (realMac())
    for (const s of await simulatorsToAsk())
      out.push({
        id: `sim:${s.udid}`,
        bytes: s.bytes,
        kind: 'simulator',
        title: `${s.switchOff ? 'Switch off and clear' : 'Clear'} the ${s.name} simulator`,
        detail: `${s.switchOff ? 'switched on, no agent uses it' : 'switched off'}; ${sizeText(s.sizeBytes)} in all. Wallpaper previews and logs go, its apps and their data stay`,
        may: 'ask'
      })
  if (realMac())
    for (const p of await looseProcesses())
      out.push({
        id: `proc:${p.id}`,
        bytes: p.mb * MB,
        kind: 'process',
        title: p.name,
        detail: p.detail,
        may: p.idle ? 'clear' : 'ask'
      })
  return out.sort((a, b) => b.bytes - a.bytes)
}

/** Names, kinds and dates one level down. Never what is in a file, and never a program's arguments. */
async function look(t: CleanupThing): Promise<string> {
  const c = lastBiggest()?.caches.find((x) => `cache:${x.id}` === t.id)
  if (!c) return `${t.title}: ${t.detail}`
  const rows = readdirSync(c.path).slice(0, 60).map((n) => {
    const st = lstatSync(join(c.path, n), { throwIfNoEntry: false })
    return `${plainLine(n, 80)}${st?.isDirectory() ? '/' : ''} | ${st && !st.isDirectory() ? sizeText(st.size) : 'folder'} | ${st ? days(st.mtimeMs) : ''}`
  })
  return `${t.title}: ${t.detail}\n${rows.join('\n')}`
}

const bare = (id: string): string => id.slice(id.indexOf(':') + 1)

/** The person's quiet line: the Conductor they used last, else the chat they used last. */
function say(text: string): void {
  const pick = (sql: string): string | undefined => (getDb().prepare(sql).get() as { id: string } | undefined)?.id
  const chatId =
    pick('SELECT c.id AS id FROM workspaces w JOIN chats c ON c.id = w.conductorChatId ORDER BY c.updatedAt DESC LIMIT 1') ??
    pick('SELECT id FROM chats WHERE incognito = 0 ORDER BY updatedAt DESC LIMIT 1')
  if (chatId) agentBus.emit('carry-on', { chatId, text })
}

async function runAgent(run: CleanupRun): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-cleanup-'))
  openCleanupRun(run)
  try {
    const mcpUrl = workspaceMcpUrl(CLEANUP_WS)
    const mcpConfigPath = join(dir, 'mcp.json')
    writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { cleanup: { type: 'http', url: mcpUrl } } }), { mode: 0o600 })
    const cwd = mkdtempSync(join(dir, 'empty-'))
    const r = await runOnBestAccount({
      accounts: () => listAccounts('claude'),
      now: Date.now,
      markLimited,
      attempt: (account) =>
        runClaudeRoutine(
          {
            prompt: CLEANUP_PROMPT,
            systemPrompt: CLEANUP_SYSTEM,
            cwd,
            paneId: CLEANUP_WS,
            mcpConfigPath,
            mcpUrl,
            maxTurns: 25,
            timeoutMs: 6 * 60_000,
            accountEnv: accountEnv(account.id),
            onSteps: () => undefined
          },
          { tools: CLEANUP_TOOLS, model: 'haiku' }
        )
    })
    if (!r.ok) healthLog(`clean-up agent: ${r.summary.slice(0, 160)}`)
    return r.ok
  } catch (e) {
    healthLog(`clean-up agent did not start: ${(e as Error).message}`)
    return false
  } finally {
    openCleanupRun(null)
    rmSync(dir, { recursive: true, force: true })
  }
}

/** No agent to be had (no account, out of allowance): the same tools worked by the code, facts for sentences. */
async function runWithout(run: CleanupRun): Promise<void> {
  const rows = run.list().split('\n').map((l) => l.split(' | '))
  for (const [id, may, kind] of rows) if (may === 'clear') await (kind === 'process' ? run.stop(id) : run.clear(id))
  run.ask(rows.filter((r) => r[1] === 'ask').map((r) => ({ id: r[0], what: '' })))
}

const failed = (e: unknown): void => healthLog(`clean-up agent failed: ${(e as Error)?.message ?? e}`)

export async function runCleanup(): Promise<CleanupResult | null> {
  if (running || !allowed()) return null
  running = true
  saveState({ lastRunAt: Date.now() })
  setCard(null)
  changed()
  try {
    const things = await cleanupThings()
    const run = createCleanupRun({
      things,
      look,
      clear: async (t) =>
        cleanupMode() === 'off'
          ? { refused: 'the person switched the clean-up agent off' }
          : t.kind === 'cache'
            ? clearProvable(bare(t.id))
            : { refused: 'only the person may decide this one' },
      stop: async (t) => {
        if (cleanupMode() === 'off') return { refused: 'the person switched the clean-up agent off' }
        const mb = realMac() ? await stopLoose(bare(t.id), false) : null
        return mb === null ? { refused: 'it is in use again, or gone' } : { freed: mb * MB }
      }
    })
    if (!(await runAgent(run))) await runWithout(run)
    const res = await run.end()
    for (const l of res.log) healthLog(`clean-up agent: ${l}`)
    // Looked at now: no reason to look again until it grows.
    saveState({ seen: Object.fromEntries(things.map((t) => [t.id, t.bytes])) })
    const line = cleanupLine(res.freed, res.stopped)
    if (line) say(line)
    if (res.question && cleanupMode() !== 'off') setCard({ type: 'question', ...res.question })
    return res
  } finally {
    running = false
    changed()
  }
}

let looking = false
/** After each round of the fixed rules (disk-sweep.ts): is there a reason, and what does the person's mode say? */
export async function considerCleanupAgent(): Promise<void> {
  const mode = cleanupMode()
  const up = card()
  if (!allowed() || looking || running || mode === 'off' || up?.type === 'question' || !autoCleanEnabled()) return
  const s = state()
  // Cheap answers first: nothing is measured on a day it already ran.
  if (Date.now() - s.lastRunAt < 24 * 3_600_000) return
  looking = true
  try {
    const things = await cleanupThings()
    const d = await statfs(homedir())
    const reason = cleanupReason({
      diskLow: diskLow(d.bavail * d.bsize, d.blocks * d.bsize),
      memoryShort: realMac() && memoryShort(),
      things,
      seen: s.seen
    })
    if (!reason) return setCard(null)
    // The mode may have been set while this was measuring.
    const step = decideCleanup({
      mode: cleanupMode(),
      rulesOn: autoCleanEnabled(),
      running,
      questionOpen: card()?.type === 'question',
      diskCritical: diskCritical(d.bavail * d.bsize),
      calm: loadSample().busy !== true,
      reason,
      state: state(),
      gain: gainOf(things),
      now: Date.now()
    })
    if (step === 'run') await runCleanup()
    else if (step) setCard({ type: step, why: reason.text, estimate: estimateText(things) })
  } finally {
    looking = false
  }
}

async function skip(): Promise<void> {
  setCard(null)
  saveState({ skippedAt: Date.now(), skippedBytes: gainOf(await cleanupThings()) })
}

/** The person's click. Only what the card on screen offered counts, and each thing is judged again. */
export async function answerCleanup(raw: unknown): Promise<{ text: string }> {
  const a = parseAnswer(raw)
  const up = card()
  if (!a || !up || a.type !== up.type) return { text: 'That is no longer open.' }
  if (a.type === 'choose' && up.type === 'choose') {
    if (a.pick === 'later') return skip().then(() => ({ text: '' }))
    setCleanupMode(a.pick)
    if (a.pick === 'auto') void runCleanup().catch(failed)
    if (a.pick === 'ask') setCard({ ...up, type: 'ask' })
    return { text: '' }
  }
  if (a.type === 'ask') {
    if (a.pick === 'skip') await skip()
    else void runCleanup().catch(failed)
    return { text: '' }
  }
  if (a.type !== 'question' || up.type !== 'question') return { text: '' }
  const picked = up.items.filter((i) => a.ids.includes(i.id))
  setCard(null)
  let freed = 0
  const stopped = { count: 0, bytes: 0 }
  const left: string[] = []
  for (const i of picked) {
    if (i.kind === 'process') {
      const mb = realMac() ? await stopLoose(bare(i.id), true).catch(() => null) : null
      if (mb === null) left.push(`${i.title} was left alone: an agent uses it, or it is gone.`)
      else {
        stopped.count++
        stopped.bytes += mb * MB
      }
    } else if (i.kind === 'xcode' || i.kind === 'simulator') {
      const go = i.kind === 'xcode' ? deleteSupport : realMac() ? switchOffAndClear : async () => ({ refused: 'this is a test run' })
      const r = await go(bare(i.id)).catch((e) => ({ refused: String((e as Error).message) }))
      if ('refused' in r) left.push(`${i.title} was left alone: ${r.refused}.`)
      else freed += r.freed
    } else {
      const r = await deleteBigCache(bare(i.id)).catch((e) => ({ ok: false, freed: 0, text: String((e as Error).message) }))
      freed += r.freed
      if (!r.ok) left.push(r.text)
    }
  }
  const text = [cleanupLine(freed, stopped)?.replace('Clean-up agent: ', 'You said yes: '), ...left].filter(Boolean).join(' ')
  if (text) say(text)
  return { text }
}

export function registerCleanupAgentIpc(main: (e: Electron.IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle('cleanup:state', () => cleanupView())
  ipcMain.handle('cleanup:set-mode', (e, mode: unknown) =>
    main(e) && (mode === 'auto' || mode === 'ask' || mode === 'off') ? setCleanupMode(mode) : cleanupView()
  )
  ipcMain.handle('cleanup:answer', (e, a: unknown) => (main(e) ? answerCleanup(a) : { text: '' }))
  if (testRun() && allowed()) setTimeout(() => void considerCleanupAgent(), 4000).unref()
}
