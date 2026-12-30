import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { InboxStop } from '../../shared/inbox'
import { isNetworkFailure } from '../../shared/network-failure'
import { accountEnv, listAccounts, withAccountEnv } from '../accounts'
import { agentEnv, findClaude } from '../claude-cli'
import { codexExec } from '../codex/exec'
import { DETACH_FOR_TREE_KILL, killProcessTree, trackOneShot } from '../kill-tree'

/**
 * One answer from the person's own agent, started without tools and in an empty folder: what it is shown
 * is a stranger's mail. Claude says at its start which tools it has: one that names any is ended there, and
 * so is one that uses one all the same. Codex does not say, and one of its switches may not hold
 * (`unified_exec`, seen in 0.155.1): the first tool it tries ends it, but a quick command can have run by
 * then, read-only. Either way the answer of one that used a tool is thrown away.
 * Antigravity's CLI cannot start without tools and is never used here.
 */
export type ReaderId = 'claude' | 'codex'
export type Said = { ok: true; text: string } | { ok: false; why: Exclude<InboxStop, 'mail' | 'mail-permission'>; text: string }
const LONG = 90_000

export const claudeArgs = (system: string, model?: string): string[] => [
  '-p', '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--no-session-persistence',
  '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--permission-mode', 'dontAsk',
  ...(model ? ['--model', model] : []),
  '--system-prompt', system
]
/** What Codex would bring along. A name a CLI does not know is ignored by it. */
export const CODEX_BARE: Record<string, string> = {
  ...Object.fromEntries(
    ['shell_tool', 'unified_exec', 'apps', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'code_mode_host', 'image_generation', 'view_image', 'multi_agent', 'plugins', 'hooks', 'tool_suggest', 'skill_search', 'sleep_tool', 'goals', 'workspace_dependencies'].map((f) => [`features.${f}`, 'false'])
  ),
  web_search: '"disabled"',
  'tools.view_image': 'false',
  mcp_servers: '{}'
}
/** Everything in a Codex run that is not words or thinking is a tool. */
export const codexActs = (e: Record<string, unknown>): boolean => {
  const type = (e.item as { type?: unknown } | undefined)?.type
  return typeof e.type === 'string' && e.type.startsWith('item.') && !['agent_message', 'reasoning', 'error', 'todo_list'].includes(String(type))
}

/** Claude's words and thinking are all it may give; anything else in a message is a tool or what one gave back. */
export const claudeActs = (e: { type?: unknown; message?: unknown }): boolean => {
  if (e?.type !== 'assistant' && e?.type !== 'user') return false
  const content = (e.message as { content?: unknown } | undefined)?.content
  return Array.isArray(content) && content.some((b) => !['text', 'thinking', 'redacted_thinking'].includes(String((b as { type?: unknown } | null)?.type)))
}

const LIMIT = /usage limit|rate.?limit|limit (reached|will reset)|hit your .{0,20}limit|out of (usage|credits)|\b429\b/i
const SIGN_IN = /not logged in|please (run )?.{0,10}log ?in|sign ?in|unauthori[sz]ed|authentication|\b401\b|invalid api key|oauth/i
export function whyNot(name: string, said: string): Said {
  const no = (why: Exclude<InboxStop, 'mail' | 'mail-permission'>, text: string): Said => ({ ok: false, why, text })
  if (said === 'stopped') return no('stopped', 'You stopped it.')
  if (LIMIT.test(said)) return no('limit', `${name} has used up its allowance.`)
  if (isNetworkFailure(said)) return no('offline', 'No internet connection.')
  if (SIGN_IN.test(said)) return no('signin', `${name} is not signed in.`)
  return no('failed', `${name} did not answer.`)
}

function claudeOnce(system: string, prompt: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    // A test's stand-in knows no models; the many small answers here want the quick one.
    const p = spawn(findClaude(), claudeArgs(system, process.env.COVE_E2E_CLAUDE_BIN ? undefined : 'sonnet'), { cwd, env, shell: false, detached: DETACH_FOR_TREE_KILL })
    trackOneShot(p)
    let line = ''
    let err = ''
    let bare = false
    let final: { ok: boolean; text: string } | null = null
    let told = false
    const end = (ok: boolean, text: string): void => {
      if (told) return
      told = true
      clearTimeout(t)
      signal.removeEventListener('abort', stop)
      killProcessTree(p)
      resolve({ ok, text })
    }
    const stop = (): void => end(false, 'stopped')
    const read = (l: string): void => {
      let e: { type?: string; subtype?: string; message?: unknown; tools?: unknown; mcp_servers?: unknown; result?: unknown; is_error?: boolean }
      try {
        e = JSON.parse(l)
      } catch {
        return void (err = `${err}\n${l}`.slice(-4000))
      }
      if (e?.type === 'system' && e.subtype === 'init') {
        const none = (v: unknown): boolean => Array.isArray(v) && v.length === 0
        if (!none(e.tools) || (e.mcp_servers !== undefined && !none(e.mcp_servers))) return end(false, 'It had tools, so it was ended.')
        bare = true
      } else if (claudeActs(e)) return end(false, 'It reached for a tool, so it was ended.')
      else if (e?.type === 'result') final = { ok: !e.is_error, text: typeof e.result === 'string' ? e.result : '' }
    }
    const t = setTimeout(() => end(false, 'timed out'), LONG)
    signal.addEventListener('abort', stop, { once: true })
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (c: string) => {
      line += c
      const got = line.split('\n')
      line = got.pop()!
      for (const l of got) if (l.trim()) read(l)
    })
    p.stderr.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-4000)))
    p.stdin.on('error', () => {})
    p.on('error', (e) => end(false, e.message))
    p.on('close', (code) => {
      if (line.trim()) read(line)
      // An answer from one that never said it has no tools does not count.
      const ok = code === 0 && bare && !!final?.ok && !!final.text.trim()
      end(ok, ok ? final!.text : `${final?.text.slice(-2000) ?? ''}\n${err}`)
    })
    p.stdin.end(prompt)
  })
}

async function codexOnce(system: string, prompt: string, cwd: string, env: Record<string, string>, signal: AbortSignal): Promise<{ ok: boolean; text: string }> {
  const own = new AbortController()
  const off = (): void => own.abort()
  signal.addEventListener('abort', off, { once: true })
  if (signal.aborted) own.abort()
  let acted = false
  const r = await codexExec(`${system}\n\n${prompt}`, {
    cwd, env, sandbox: 'read-only', ephemeral: true, bare: true, config: { ...CODEX_BARE, model_reasoning_effort: '"low"' }, timeoutMs: LONG, signal: own.signal,
    onEvent: (e) => {
      if (!codexActs(e)) return
      acted = true
      own.abort()
    }
  })
  signal.removeEventListener('abort', off)
  if (acted) return { ok: false, text: 'It reached for a tool, so it was ended.' }
  return r.ok && r.text ? { ok: true, text: r.text } : { ok: false, text: signal.aborted ? 'stopped' : (r.error ?? '') }
}

export async function askBare(agent: ReaderId, system: string, prompt: string, signal: AbortSignal): Promise<Said> {
  const name = agent === 'claude' ? 'Claude' : 'Codex'
  if (signal.aborted) return whyNot(name, 'stopped')
  const cwd = mkdtempSync(join(tmpdir(), 'superagent-inbox-'))
  try {
    const now = Date.now()
    const accounts = listAccounts(agent)
      .filter((a) => !a.needsAuth && !(a.limitedUntil && a.limitedUntil > now))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    let last = whyNot(name, '')
    // No account known here: the CLI's own sign-in.
    for (const env of accounts.length ? accounts.map((a) => accountEnv(a.id)) : [{}]) {
      const r = agent === 'claude' ? await claudeOnce(system, prompt, cwd, withAccountEnv(agentEnv(findClaude()), env), signal) : await codexOnce(system, prompt, cwd, env, signal)
      if (r.ok) return { ok: true, text: r.text }
      last = whyNot(name, r.text)
      // Used up or signed out: the next account. Anything else would fail there too.
      if (!last.ok && last.why !== 'limit' && last.why !== 'signin') break
    }
    return last
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
