import { execFile } from 'node:child_process'
import {
  fixerMark,
  guardFixerCommand,
  workflowShellWrite,
  parseChecks,
  parsePrView,
  type FailedCheck,
  type PrFacts
} from '../shared/pr-autofix'

/**
 * `gh` calls for PR auto-fix (rules in shared/pr-autofix.ts). Field names checked against gh 2.107.
 * Cached ~60 s per PR so the 30 s tick costs a few calls a minute. Never throws; a missing or
 * signed-out gh answers `{ ok: false, why }` so the caller can ask in place.
 */

const HOME = process.env.HOME ?? ''
export const GH_CANDIDATES = ['gh', `${HOME}/.local/bin/gh`, '/opt/homebrew/bin/gh', '/usr/local/bin/gh']
const CACHE_MS = 60_000

type Run = (bin: string, args: string[], cwd: string) => Promise<{ code: number; out: string } | null>

const realRun: Run = (bin, args, cwd) =>
  new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd,
        encoding: 'utf8',
        timeout: 20_000,
        maxBuffer: 8 << 20,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }
      },
      (err, stdout, stderr) => {
        // gh pr checks exits 1 (a check failed) or 8 (pending) and still prints the JSON.
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0
        if (err && (err as { code?: unknown }).code === 'ENOENT') return resolve(null)
        resolve({ code, out: (stdout || '') + (code !== 0 && !stdout ? stderr || '' : '') })
      }
    )
  })

let runner: Run = realRun
/** Tests swap the process runner. */
export function setGhRunner(r: Run | null): void {
  runner = r ?? realRun
  cache.clear()
}

async function gh(args: string[], cwd: string): Promise<{ code: number; out: string } | 'missing'> {
  for (const bin of GH_CANDIDATES) {
    const r = await runner(bin, args, cwd)
    if (r) return r
  }
  return 'missing'
}

export type GhState = { ok: true } | { ok: false; why: 'missing' | 'signed-out'; say: string }

/** Whether gh is installed and signed in; the `say` line is for an in-place ask. */
export async function ghReady(cwd: string): Promise<GhState> {
  const r = await gh(['auth', 'status'], cwd)
  if (r === 'missing')
    return { ok: false, why: 'missing', say: 'GitHub CLI (gh) is not installed. Install it (brew install gh) and sign in, then I can watch the PR.' }
  if (r.code !== 0)
    return { ok: false, why: 'signed-out', say: 'GitHub CLI (gh) is not signed in. Run `gh auth login` once, then I can watch the PR.' }
  return { ok: true }
}

const cache = new Map<string, { at: number; facts: PrFacts | null }>()

export function forgetPr(cwd: string, pr: number): void {
  cache.delete(`${cwd}#${pr}`)
}

/** The PR's facts now (cached 60 s), or null when gh failed. */
export async function prFacts(cwd: string, pr: number, now = Date.now()): Promise<PrFacts | null> {
  const key = `${cwd}#${pr}`
  const hit = cache.get(key)
  if (hit && now - hit.at < CACHE_MS) return hit.facts
  let facts: PrFacts | null = null
  const v = await gh(
    ['pr', 'view', String(pr), '--json', 'number,state,isDraft,isCrossRepository,headRefName,headRefOid,baseRefName'],
    cwd
  )
  if (v !== 'missing' && v.code === 0) {
    const view = parsePrView(v.out)
    if (view) {
      const c = await gh(['pr', 'checks', String(pr), '--json', 'name,state,bucket,link'], cwd)
      const parsed = c !== 'missing' ? parseChecks(c.out) : { checks: 'none' as const, failed: [] as FailedCheck[] }
      facts = { ...view, ...parsed }
    }
  }
  cache.set(key, { at: now, facts })
  return facts
}

/** The raw log of the failed runs (caller redacts and tails it). Null when none could be read. */
export async function failedLog(cwd: string, f: PrFacts): Promise<string | undefined> {
  const ids = [...new Set(f.failed.map((x) => x.runId).filter((x): x is string => !!x))].slice(0, 2)
  const parts: string[] = []
  for (const id of ids) {
    const r = await gh(['run', 'view', id, '--log-failed'], cwd)
    if (r !== 'missing' && r.code === 0 && r.out.trim()) parts.push(r.out)
  }
  return parts.length ? parts.join('\n') : undefined
}

/** The repository's default branch, for the push guard. */
export async function defaultBranch(cwd: string): Promise<string | undefined> {
  const r = await gh(['repo', 'view', '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name'], cwd)
  return r !== 'missing' && r.code === 0 ? r.out.trim() || undefined : undefined
}

// ── Fixer chats: the shell guard ─────────────────────────────────────────────────────────────────


const fixers = new Map<string, { pr: number; head: string; def?: string }>()

/** Kept across restarts (kv `prAutofix.fixers`, main-owned): a fixer that is still running when
 *  Superagent restarts would otherwise come back with no guard at all. */
const FIXERS_KEY = 'prAutofix.fixers'
const FIXERS_MAX = 200
let fixerStore: { get(k: string): string | null | undefined; set(k: string, v: string): void } | null = null

/** Handed in from index.ts (kvGet / kvSet); loads the fixers kept before the restart. */
export function setFixerStore(store: NonNullable<typeof fixerStore>): void {
  fixerStore = store
  try {
    const raw = store.get(FIXERS_KEY)
    const kept = raw ? (JSON.parse(raw) as Record<string, { pr: number; head: string; def?: string }>) : {}
    for (const [id, f] of Object.entries(kept))
      if (!fixers.has(id) && f && typeof f.head === 'string' && typeof f.pr === 'number') fixers.set(id, f)
  } catch {
    /* an unreadable record arms nothing; new fixers are kept again from now on */
  }
}

function keepFixers(): void {
  if (!fixerStore) return
  try {
    fixerStore.set(FIXERS_KEY, JSON.stringify(Object.fromEntries([...fixers].slice(-FIXERS_MAX))))
  } catch {
    /* kept in memory still */
  }
}

/** A spawned brief that opens with the fixer marker arms the push guard for that chat. */
export function registerFixerFromBrief(chatId: string, task: string, cwd?: string): boolean {
  const m = fixerMark(task)
  if (!m) return false
  fixers.set(chatId, { pr: m.pr, head: m.head })
  keepFixers()
  if (cwd)
    void defaultBranch(cwd)
      .then((d) => {
        const f = fixers.get(chatId)
        if (f && d) {
          f.def = d
          keepFixers()
        }
      })
      .catch(() => undefined)
  return true
}

export function isFixerChat(chatId: string | null | undefined): boolean {
  return !!chatId && fixers.has(chatId)
}

/** PreToolUse: the deny reason for a fixer chat's shell command, or null (allowed / not a fixer). */
export function fixerBeforeShell(toolName: string, input: unknown, chatId: string | null | undefined): string | null {
  if (!chatId || toolName !== 'Bash') return null
  const f = fixers.get(chatId)
  if (!f) return null
  const cmd = (input as { command?: unknown } | undefined)?.command
  if (typeof cmd !== 'string') return null
  const why =
    guardFixerCommand(cmd, f.head, f.def) ??
    (workflowShellWrite(cmd) ? 'the CI config (.github/workflows) is not changed by an auto-fix' : null)
  return why ? `Blocked by Superagent (PR auto-fix): ${why}. Do not retry it; say what you needed instead.` : null
}

/** A fixer's edits of the CI config itself are not pushed by an agent (rule 7). */
export function fixerBeforeWrite(toolName: string, input: unknown, chatId: string | null | undefined): string | null {
  if (!chatId || !fixers.has(chatId) || !/^(Write|Edit|MultiEdit)$/.test(toolName)) return null
  const p = (input as { file_path?: unknown } | undefined)?.file_path
  return typeof p === 'string' && /(^|\/)\.github\/workflows\//.test(p)
    ? 'Blocked by Superagent (PR auto-fix): the CI config is not edited by an auto-fix. Describe the change in your report and stop.'
    : null
}

export function forgetFixer(chatId: string): void {
  fixers.delete(chatId)
  keepFixers()
}
