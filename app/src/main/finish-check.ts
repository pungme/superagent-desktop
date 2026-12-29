import { spawn } from 'child_process'
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
  chmodSync
} from 'fs'
import { join } from 'path'
import {
  CHECK_SCRIPTS,
  CHECK_TIMEOUT_MS,
  HOOK_TIMEOUT_S,
  finishAnswer,
  turnClaimsDone,
  type CheckRun,
  type HookAnswer
} from '../shared/finish-check'
import { COMPACT_NOTE } from '../shared/tidy'
import { judgedChanges, readJudged, type KvLike } from './judged-tests'

/**
 * The finish check's Superagent side (shared/finish-check.ts has the rules). Claude Code runs
 * FINISH_HOOK_SCRIPT as a Stop hook (added to every Claude agent's `--settings` by
 * claude/session.ts); the script POSTs the hook's input to `$COVE_HOOK_URL/FinishCheck` and exits
 * with the code Superagent answers. No Electron here: hooks.ts hands in the store and the notice.
 */

/**
 * The Stop hook. Fails open: no Superagent (not started by it, or the app is gone) or no answer means
 * exit 0, so a broken link can never trap an agent. Answer body: the exit code on the first line, then
 * stderr (2) or stdout (0). `--max-time` stays under the hook's own 600 s.
 */
export const FINISH_HOOK_SCRIPT = `#!/bin/sh
# Installed by Superagent: the finish check (Stop hook). Exit 0 lets the agent stop, exit 2 sends it back.
[ -z "$COVE_HOOK_URL" ] && exit 0
resp=$(curl -q --noproxy '*' -sS -X POST "$COVE_HOOK_URL/FinishCheck" \\
  -H "x-cove-workspace: \${COVE_WORKSPACE_ID:-}" \\
  -H "content-type: application/json" \\
  --max-time 590 -d @- 2>/dev/null) || exit 0
code=$(printf '%s\\n' "$resp" | head -n 1)
rest=$(printf '%s\\n' "$resp" | tail -n +2)
if [ "$code" = "2" ]; then
  printf '%s\\n' "$rest" >&2
  exit 2
fi
[ "$code" = "0" ] && [ -n "$rest" ] && printf '%s\\n' "$rest"
exit 0
`

export const FINISH_HOOK_FILE = 'superagent-finish-check.sh'

/** Write the script into `dir` (when it differs) and return its path; null where there is no sh. */
export function ensureFinishHook(
  dir: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform === 'win32') return null
  const path = join(dir, FINISH_HOOK_FILE)
  try {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== FINISH_HOOK_SCRIPT) {
      writeFileSync(path, FINISH_HOOK_SCRIPT, { mode: 0o755 })
      chmodSync(path, 0o755)
    }
    return path
  } catch {
    return null
  }
}

/** The `hooks` part of an agent's --settings. */
export function finishHookSettings(scriptPath: string): Record<string, unknown> {
  return {
    Stop: [
      {
        hooks: [
          {
            type: 'command',
            command: `sh '${scriptPath.replace(/'/g, `'\\''`)}'`,
            timeout: HOOK_TIMEOUT_S
          }
        ]
      }
    ]
  }
}

/** What a Conductor's compaction is told to keep (shared/tidy.ts), as the file its hook prints. */
export const COMPACT_NOTE_FILE = 'superagent-compact-note.txt'

/**
 * The PreCompact hook of a Conductor: Claude Code adds what it prints to the instructions of every
 * compaction, its own too. It only prints a file: missing or unreadable, the compaction goes on without.
 */
export function compactHookSettings(dir: string, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  if (platform === 'win32') return {}
  const path = join(dir, COMPACT_NOTE_FILE)
  try {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== COMPACT_NOTE) writeFileSync(path, COMPACT_NOTE)
  } catch {
    return {}
  }
  return { PreCompact: [{ hooks: [{ type: 'command', command: `cat '${path.replace(/'/g, `'\\''`)}'`, timeout: 10 }] }] }
}

/** The project's check script in the agent's folder, relative; null when it has none. */
export function findCheckScript(cwd: string): string | null {
  for (const s of CHECK_SCRIPTS) if (existsSync(join(cwd, s))) return s
  return null
}

/** Run the check with a hard timeout, output capped at 1 MB (its end kept). */
export function runCheck(
  cwd: string,
  script: string,
  timeoutMs = CHECK_TIMEOUT_MS
): Promise<CheckRun> {
  return new Promise((resolve) => {
    let out = ''
    let timedOut = false
    const keep = (b: Buffer): void => {
      out += b.toString('utf8')
      if (out.length > 1_000_000) out = out.slice(-500_000)
    }
    let child
    try {
      child = spawn('sh', [script], {
        cwd,
        env: { ...process.env, CI: process.env.CI ?? '1' },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (e) {
      resolve({
        script,
        ok: false,
        timedOut: false,
        output: `Could not start ${script}: ${(e as Error).message}`
      })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({
        script,
        ok: false,
        timedOut: false,
        output: `${out}\nCould not run ${script}: ${e.message}`
      })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ script, ok: !timedOut && code === 0, timedOut, output: out })
    })
  })
}

/** The last `bytes` of a file (the transcript's end is the turn that just ended). */
export function readTail(path: string, bytes = 400_000): string {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const size = fstatSync(fd).size
    const len = Math.min(size, bytes)
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, size - len)
    const text = buf.toString('utf8')
    // Drop a first line cut in half.
    return len < size ? text.slice(text.indexOf('\n') + 1) : text
  } catch {
    return ''
  } finally {
    if (fd != null) closeSync(fd)
  }
}

export interface FinishDeps {
  chatOf: (sessionId: string) => string | null
  /** The agent's folder now. */
  cwdOf: (chatId: string) => string | null
  /** Runs the check script for this agent ("Keep going until done", or every worker when set). */
  checkGated: (chatId: string) => boolean
  kv: KvLike
  run: (cwd: string, script: string) => Promise<CheckRun>
  findScript: (cwd: string) => string | null
  tail: (path: string) => string
  notice: (chatId: string, line: string) => void
  log?: (line: string) => void
}

export interface FinishChecker {
  /** The hook's answer for one Stop event. */
  answer: (body: Record<string, unknown>) => Promise<HookAnswer>
  /** A new prompt (the person, the Conductor, a notice): the send-back count starts again. */
  newTurn: (sessionId: string) => void
}

export function createFinishChecker(d: FinishDeps): FinishChecker {
  const tries = new Map<string, number>()
  return {
    newTurn(sessionId) {
      const chatId = d.chatOf(sessionId)
      if (chatId) tries.delete(chatId)
    },
    async answer(body) {
      const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
      const chatId = sessionId ? d.chatOf(sessionId) : null
      if (!chatId) return { code: 0, tries: 0 }
      const before = tries.get(chatId) ?? 0
      const cwd = d.cwdOf(chatId) ?? (typeof body.cwd === 'string' ? body.cwd : null)
      if (!cwd) return { code: 0, tries: before }
      // Nothing to check for this agent: answer at once, without reading its transcript.
      const script = d.checkGated(chatId) ? d.findScript(cwd) : null
      if (!script && !readJudged(d.kv, chatId)) return { code: 0, tries: before }
      const transcript = typeof body.transcript_path === 'string' ? body.transcript_path : ''
      const lastMessage =
        typeof body.last_assistant_message === 'string' ? body.last_assistant_message : undefined
      const claimsDone = turnClaimsDone(transcript ? d.tail(transcript) : '', lastMessage)
      if (!claimsDone) return { code: 0, tries: before }
      const judgedEdits = judgedChanges(d.kv, chatId, cwd)
      const check: CheckRun | null = script ? await d.run(cwd, script) : null
      const a = finishAnswer({ claimsDone, judgedEdits, check, tries: before })
      if (a.tries) tries.set(chatId, a.tries)
      else tries.delete(chatId)
      d.log?.(
        `finish-check chat=${chatId} code=${a.code} tries=${a.tries} judged=${judgedEdits.length} check=${
          check ? (check.timedOut ? 'timeout' : check.ok ? 'pass' : 'fail') : 'none'
        }`
      )
      if (a.notice) d.notice(chatId, a.notice)
      return a
    }
  }
}

/** The HTTP body the script reads: the code, then the text. */
export function answerBody(a: HookAnswer): string {
  return `${a.code}\n${a.code === 2 ? (a.stderr ?? 'Superagent finish check failed.') : (a.stdout ?? '')}`
}
