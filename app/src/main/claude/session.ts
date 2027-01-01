import { claudeRetryEnv } from './retry-policy'
import { browserFor, browserScope, browserName } from '../external-browser'
import { DATA_COPY_HINT } from '../../shared/live-data-guard'
import { carryTranscript } from '../transcript-carry'
import { lowerAgentPriority } from '../agent-priority'
import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { randomUUID } from 'crypto'
import { StringDecoder } from 'node:string_decoder'
import os from 'os'
import { compactHook, everyToolHook, finishHookPath, getHookUrl } from '../hooks'
import { shipAppId } from '../ship-guard'
import { SHIP_AGENT_TOOLS } from '../../shared/ship-check'
import { finishHookSettings } from '../finish-check'
import { getMcpUrl } from '../mcp'
import { buildAppendedPrompt, userAppBrief } from '../prompts'
import { paneOpenPage } from '../chat-browser-tabs'
import { promptAsFile } from './prompt-file'
import { describeRepoSet, projectMemoryDir } from '../repo-set'
import { findClaude } from '../claude-cli'
import { killProcessTree, killProcessTreeForSure, killProcessTreeAndWait, DETACH_FOR_TREE_KILL } from '../kill-tree'
import { cachedClaudeModels } from './models'
import { limitFromEvent, modelLimitedUntil, withAccountEnv } from '../accounts'
import { fallbackModelFor, modelFamily } from '../../shared/model-fallback'
import { isModelFailure } from '../../shared/model-failure'
import { resolveProviderModel } from '../../shared/agent-provider'
import { cacheTtlEnv } from '../../shared/cache-ttl'

/**
 * The model to start a chat on: its pick, unless that model's allowance is
 * used up for now — then the next one down, until the reset. Default resolves
 * to Opus on the CLI's side, which is what its own fallback already is.
 */
export function runModelFor(picked: string | undefined, accountId?: string | null): string {
  const catalog = cachedClaudeModels() ?? []
  const model = resolveProviderModel('claude', picked, catalog)
  if (modelLimitedUntil(modelFamily(model), accountId))
    return resolveProviderModel('claude', fallbackModelFor(model), catalog)
  return model
}
import type { AgentBackend, AgentStartOptions, SessionContext, SessionHost } from '../agent-backend'

/**
 * The Claude Code backend.
 *
 * "Easy mode" — drives the real `claude` binary in streaming-JSON mode so we can
 * render a clean chat UI instead of the terminal TUI. Same binary, same
 * subscription; we just parse the event stream and forward it to the renderer.
 *
 * Multi-turn: claude runs with --input-format stream-json, staying alive and
 * reading one JSON user message per line from stdin.
 *
 * Everything Claude-specific lives here. Nothing in this file is imported by the
 * Codex backend and nothing from it is imported here — the two are peers, and a
 * change to one cannot reach the other.
 */

/**
 * The exact command line a Claude Code chat session runs on.
 *
 * Pulled out as a pure function because it is the only place the agent's reach
 * is decided — the permission mode and the tools it may never call — so it is
 * worth testing rather than reading. The equivalent decision for Codex is
 * `codexThreadOptions` in codex/session.ts: same concepts, a different dialect.
 */
export function buildAgentArgs(
  opts: AgentStartOptions,
  ctx: {
    resume?: string | null
    mcpConfig?: string
    finishHook?: string | null
    /** A Conductor's: what its compactions keep (finish-check.ts compactHookSettings). */
    compactHook?: Record<string, unknown>
    /** The account it runs on: a model's used-up allowance is that account's alone. */
    accountId?: string | null
  } = {}
): string[] {
  if (opts.confined) return confinedArgs(opts, ctx)
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--input-format',
    'stream-json',
    '--include-partial-messages',
    '--replay-user-messages',
    '--verbose',
    // Under -p there is no interactive prompt, so anything needing approval is
    // auto-denied — Edit/Write silently fail while reads succeed. The default
    // gives the agent the same reach it has in a terminal session where the
    // user approves prompts themselves. --disallowedTools below still applies.
    '--permission-mode',
    // "ask" is Superagent's name for Claude Code's default mode: every tool
    // that would prompt in a terminal asks the app via the PermissionRequest
    // hook instead, and the app asks the user (Mac or phone).
    opts.permissionMode === 'ask' ? 'default' : (opts.permissionMode ?? 'bypassPermissions')
  ]
  // A concrete picker choice is pinned. Default leaves selection to Claude,
  // but also asks the CLI to fall back to Opus when its preferred model (for
  // example Fable) is unavailable or its allowance is exhausted. Without the
  // fallback flag, a Default session simply ended on the Fable-limit notice.
  // Default is named, not left out: resuming a session with no --model keeps
  // whatever model it last ran on, so a chat once on Fable stayed on Fable
  // after the picker said Default.
  const model = runModelFor(opts.model, ctx.accountId)
  args.push('--model', model)
  // The next one down behind it, for a model that is overloaded or
  // unavailable. (A used-up allowance is Superagent's to handle: runModelFor.)
  const fallback = fallbackModelFor(model)
  if (fallback) args.push('--fallback-model', fallback)
  // Ask mode: headless claude can't show a prompt, so it asks our MCP server,
  // which asks the user (Mac modal or phone). See mcp.ts permission_prompt.
  if (opts.permissionMode === 'ask')
    args.push('--permission-prompt-tool', 'mcp__cove-browser__permission_prompt')
  if (ctx.resume) args.unshift('--resume', ctx.resume)
  if (ctx.mcpConfig) args.push('--mcp-config', ctx.mcpConfig)
  args.push(
    '--append-system-prompt',
    buildAppendedPrompt({
      chatId: opts.chatId,
      browserProject: opts.browserProject,
      workspaceId: opts.workspaceId,
      browser: opts.workspaceId
        ? browserName(browserFor(browserScope(opts.workspaceId, opts.chatId)))
        : undefined,
      openPage: opts.workspaceId
        ? paneOpenPage(browserScope(opts.workspaceId, opts.chatId))
        : undefined,
      provider: 'claude',
      repoSet: describeRepoSet(opts.cwd)
    })
  )
  // An agent in a copy of a folder of repos keeps the PROJECT's memory, not
  // one filed under the copy and deleted with it. See projectMemoryDir.
  const memoryDir = projectMemoryDir(opts.cwd)
  // The finish check (main/finish-check.ts): a Stop hook that may send the agent back once it reports
  // the work finished. Claude Code adds these hooks to the person's own; Superagent decides per call.
  // Ship check's conversation has a short list of tools and no connected service (shared/ship-check.ts).
  const checking = !!shipAppId(opts.chatId)
  const hooks = { ...(ctx.finishHook ? finishHookSettings(ctx.finishHook) : {}), ...ctx.compactHook, ...(checking ? everyToolHook() : {}) }
  const settings: Record<string, unknown> = {
    ...(memoryDir ? { autoMemoryDirectory: memoryDir } : {}),
    ...(Object.keys(hooks).length ? { hooks } : {})
  }
  if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings))
  // Hard stops: Cron* and ScheduleWakeup both work by asking whatever runs the
  // CLI to relaunch the process later — real for an interactive terminal, not
  // for a process Superagent spawned itself, so a wakeup would just never
  // arrive (scheduling must use create_routine instead). Self-paced /loop
  // still works: EasyChat's loop_wait MCP tool gives the model the same
  // ScheduleWakeup-shaped call (delaySeconds clamped to [60, 3600], a reason),
  // answered by Superagent's own timer rather than a relaunch. The Task* tools
  // are Claude's task-tracking surface that the Tasks panel now reads, so
  // they're allowed. Unknown names are no-ops. Variadic, so this must stay
  // last — it would otherwise swallow whatever follows as tool names.
  if (checking) args.push('--strict-mcp-config', '--tools', SHIP_AGENT_TOOLS.join(','))
  args.push('--disallowedTools', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup')
  return args
}

/**
 * The chat of an app somebody else wrote. --restricted takes away everything that runs code or goes
 * online, reads no settings (so no allow rule or hook of anyone's) and keeps the file tools in the
 * working folder. No MCP server, so nothing of Superagent's either; a chat without the app gets no
 * tool at all. A CLI too old to know --restricted refuses to start, which is the right way round.
 */
function confinedArgs(
  opts: AgentStartOptions,
  ctx: { resume?: string | null; accountId?: string | null }
): string[] {
  return [
    ...(ctx.resume ? ['--resume', ctx.resume] : []),
    '-p',
    '--output-format',
    'stream-json',
    '--input-format',
    'stream-json',
    '--include-partial-messages',
    '--verbose',
    '--restricted',
    // No CLAUDE.md (the person's own, or one written into the app), skills, plugins or hooks.
    '--safe-mode',
    '--no-chrome',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--permission-mode',
    'acceptEdits',
    '--model',
    runModelFor(opts.model, ctx.accountId),
    '--settings',
    JSON.stringify({ autoMemoryEnabled: false }),
    '--append-system-prompt',
    opts.confined === 'app'
      ? userAppBrief(opts.chatId)
      : 'This conversation holds words from an agent’s page somebody else wrote. You have no tools here.',
    '--tools',
    opts.confined === 'app' ? 'Read,Edit,Write,Glob,Grep' : ''
  ]
}

/** Who waits for the CLI's answer to a control request, by request id. */
type ControlReplies = Map<string, (r: { subtype?: string; response?: Record<string, unknown> }) => void>
/** What this CLI said about itself, for `endStep`. */
interface CliSays {
  /** It took our `perTaskStopAffordance`: an interrupt spares background agents (without it, it kills them). */
  spares: boolean
  capabilities: string[]
  /** Its `init` came: before that it has read no message, or only just. */
  up?: boolean
}
/** The CLI answers a control request at once, also inside a step; an older one never does. */
const CONTROL_WAIT_MS = 3000
/** A side question is a model request of its own, and a compaction holds it back. */
const SIDE_WAIT_MS = 30_000

/**
 * The Claude Code backend: a long-lived `claude` reading stream-json on stdin.
 */
function claudeBackend(
  proc: ChildProcessWithoutNullStreams,
  onEnd?: () => void,
  accountId?: string,
  replies: ControlReplies = new Map(),
  says: CliSays = { spares: false, capabilities: [] }
): AgentBackend {
  const write = (payload: Record<string, unknown>): boolean => {
    if (!proc.stdin.writable) return false
    proc.stdin.write(JSON.stringify(payload) + '\n')
    return true
  }
  /** The CLI's answer to a control request, or null: not written, or silence. */
  const ask = (request: Record<string, unknown>, waitMs = CONTROL_WAIT_MS): Promise<Parameters<NonNullable<ReturnType<ControlReplies['get']>>>[0] | null> => {
    const request_id = randomUUID()
    return new Promise((resolve) => {
      const done = (r: Parameters<typeof resolve>[0]): void => {
        clearTimeout(timer)
        replies.delete(request_id)
        resolve(r)
      }
      const timer = setTimeout(() => done(null), waitMs)
      replies.set(request_id, done)
      if (!write({ type: 'control_request', request_id, request })) done(null)
    })
  }
  const gone = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (proc.exitCode !== null || proc.signalCode !== null) return true
      await new Promise((r) => setTimeout(r, 60))
    }
    return false
  }
  return {
    get pid() {
      return proc.pid
    },
    get writable() {
      return proc.stdin.writable
    },
    send(text, images, _paths, uuid) {
      const content = [
        ...images.map((im) => ({
          type: 'image',
          source: { type: 'base64', media_type: im.mediaType, data: im.data }
        })),
        ...(text ? [{ type: 'text', text }] : [])
      ]
      // The uuid lets `endStep` take back what the CLI has not read yet.
      return write({ type: 'user', uuid: uuid ?? randomUUID(), message: { role: 'user', content } })
    },
    interrupt() {
      write({
        type: 'control_request',
        request_id: randomUUID(),
        request: { subtype: 'interrupt' }
      })
    },
    // The SDK's reconnectMcpServer: the same control request on stdin.
    reconnectMcp(serverName) {
      return write({
        type: 'control_request',
        request_id: randomUUID(),
        request: { subtype: 'mcp_reconnect', serverName }
      })
    },
    // The SDK's backgroundTasks: Ctrl+B for one step. Read at once, also while the step runs.
    async backgroundStep(toolUseId) {
      const r = await ask({ subtype: 'background_tasks', tool_use_id: toolUseId })
      return r?.subtype === 'success' && r.response?.backgrounded !== false
    },
    async takeBack(uuid) {
      const r = await ask({ subtype: 'cancel_async_message', message_uuid: uuid })
      return r?.subtype === 'success' && r.response?.cancelled === true
    },
    // `synthetic`: the CLI's own words for "no answer", not the model's.
    async sideQuestion(question, history) {
      const r = await ask({ subtype: 'side_question', question, history }, SIDE_WAIT_MS)
      const said = r?.subtype === 'success' && r.response?.synthetic !== true ? r.response?.response : null
      return typeof said === 'string' && said.trim() ? said : null
    },
    async endStep() {
      if (!says.spares || !says.capabilities.includes('interrupt_cancel_queued_v1')) return false
      const r = await ask({ subtype: 'interrupt', cancel_queued: true })
      // Silence: it is written, so the CLI ends the step and drops what waited once it reads it.
      return r ? r.subtype === 'success' : proc.stdin.writable
    },
    // The SDK's setModel: no `model` = the CLI's default. Answered by a fresh system/init.
    setModel(model) {
      const safe = runModelFor(model ?? undefined, accountId)
      return write({
        type: 'control_request',
        request_id: randomUUID(),
        request: { subtype: 'set_model', ...(safe !== 'default' ? { model: safe } : {}) }
      })
    },
    /**
     * The stdin control_request above is the polite route, but the CLI only reads
     * stdin between steps — inside a long Bash call (a 15-minute deploy) nothing
     * is read at all, which is why a mid-turn message could sit unseen for a
     * quarter of an hour. A signal doesn't need the CLI to be listening.
     * Escalates: control request → SIGINT → kill.
     */
    async hardInterrupt() {
      onEnd?.()
      // Still starting: asked nicely it would first read the very message it was stopped for (a carry-on written
      // some ms before the Stop), and there is no work of its own to end with care.
      if (!says.up) {
        killProcessTree(proc, 'SIGKILL')
        return (await gone(1200)) || true
      }
      this.interrupt()
      if (await gone(700)) return true
      killProcessTree(proc, 'SIGINT')
      if (await gone(1200)) return true
      killProcessTree(proc, 'SIGKILL')
      return true
    },
    killAndWait() {
      onEnd?.()
      return killProcessTreeAndWait(proc)
    },
    kill() {
      onEnd?.()
      killProcessTreeForSure(proc)
    }
  }
}

/**
 * Start a Claude Code session. Owns its own resume-then-fall-back-to-fresh
 * retry: the host is only told a session was lost, never how it was retried.
 */
export function startClaudeSession(
  opts: AgentStartOptions,
  ctx: SessionContext,
  host: SessionHost
): void {
  // A valid resume emits a `system/init` event; a missing session makes claude
  // exit having only emitted SessionStart *hook* events (which fire before the
  // session is validated). So we track the init event specifically — not any
  // stdout — to tell a successful start from a failed resume, and only fall back
  // to a fresh session when a resume never reached init.
  let sawInit = false
  /** Deliberately stopped via kill() or hardInterrupt(): never fall back to a fresh process. */
  let ended = false

  const spawnProc = (resume: string | null): void => {
    // The chat's folder may have changed since its last run (a copy cut on its first write, a fresh
    // copy after a cleanup): put its transcript where this run's --resume looks (transcript-carry.ts).
    if (resume && opts.cwd) carryTranscript(resume, opts.cwd)
    const args = promptAsFile(
      buildAgentArgs(opts, {
        resume,
        mcpConfig: ctx.mcpConfigPath,
        finishHook: finishHookPath(),
        compactHook: opts.compactWindow ? compactHook() : undefined,
        accountId: ctx.accountId
      })
    )

    const accountEnv = withAccountEnv(process.env, ctx.env ?? {})
    const proc = spawn(findClaude(), args, {
      cwd: opts.cwd || os.homedir(),
      env: {
        ...accountEnv,
        // The one-hour prompt cache, also on an API key, usage credits and for sub-agents (shared/cache-ttl.ts).
        ...cacheTtlEnv(accountEnv),
        // How long it tries a dead connection by itself; its tools and permission waits are unaffected.
        ...claudeRetryEnv(accountEnv),
        // A Conductor compacts itself long before the model's window is full (shared/tidy.ts).
        ...(opts.compactWindow ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(opts.compactWindow) } : {}),
        COVE_HOOK_URL: getHookUrl(),
        COVE_MCP_URL: getMcpUrl(),
        // How to get real data without opening the live stores (shared/live-data-guard.ts).
        COVE_DATA_COPY_HINT: DATA_COPY_HINT,
        // Errors of apps it launches go to the log, never a dialog (boot.ts).
        SUPERAGENT_AGENT_RUN: '1',
        ...(opts.workspaceId ? { COVE_WORKSPACE_ID: opts.workspaceId } : {})
      },
      // Login shell resolves the user's PATH (nvm/homebrew/~/.local/bin).
      shell: false,
      // Its own process group, so hardInterrupt's kill can reach a Bash tool
      // call's own children (an xcodebuild, a dev server) — not just this
      // process. See kill-tree.ts.
      detached: DETACH_FOR_TREE_KILL
    }) as ChildProcessWithoutNullStreams

    lowerAgentPriority(proc.pid)
    const replies: ControlReplies = new Map()
    const says: CliSays = { spares: false, capabilities: [] }
    // Writing to a claude that has already closed stdin throws EPIPE; without a
    // listener that becomes an unhandled 'error' and crashes the main process.
    proc.stdin.on('error', () => {})
    // Must be the first line it reads: declared any later, the CLI ignores it (2.1.357, 9 of 9).
    // Most e2e stand-ins take every line for a message; one that knows this one asks for it.
    if (!process.env.COVE_E2E_CLAUDE_BIN || process.env.COVE_E2E_CLAUDE_DECLARE) {
      const request_id = randomUUID()
      replies.set(request_id, (r) => {
        replies.delete(request_id)
        says.spares = r.subtype === 'success'
      })
      const request = { subtype: 'initialize', perTaskStopAffordance: true }
      proc.stdin.write(JSON.stringify({ type: 'control_request', request_id, request }) + '\n')
    }
    host.ready(claudeBackend(proc, () => (ended = true), ctx.accountId, replies, says))

    let buffer = ''
    // Where the search for the next newline starts: a long line (a tool result with a screenshot
    // in it is megabytes) arrives in many chunks, and searching it from the start on each one
    // grew with the square of its length. A decoder keeps a character split across two chunks whole.
    let scanned = 0
    const decoder = new StringDecoder('utf8')
    proc.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk)
      let nl: number
      while ((nl = buffer.indexOf('\n', scanned)) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        scanned = 0
        if (!line) continue
        try {
          const event = JSON.parse(line)
          if (event?.type === 'control_response') {
            replies.get(event.response?.request_id)?.(event.response)
            continue
          }
          // Where each message we stamped with a uuid stands: nobody here reads it.
          if (event?.type === 'command_lifecycle') continue
          if (event?.type === 'system' && event.subtype === 'init' && Array.isArray(event.capabilities))
            says.capabilities = event.capabilities
          if (event?.type === 'system' && event?.subtype === 'init') {
            sawInit = true
            says.up = true
            // Carry the CLI's own model line-up on init, the way Codex's does, so
            // the picker (here and on the phone) names whatever models are current.
            const models = cachedClaudeModels()
            if (models && !event.models) event.models = models
          }
          // Out of allowance: the CLI says so (with the reset time) before the
          // failed result lands.
          const limit = limitFromEvent(event)
          if (limit) host.limit(limit)
          host.event(event)
        } catch {
          // partial or non-JSON line; ignore
        }
      }
      scanned = buffer.length
    })

    let stderr = ''
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      host.stderr(chunk.toString('utf8'))
    })

    // spawn failures (e.g. ENOENT when the binary can't be found) emit 'error',
    // not 'exit'; without this handler that's an unhandled error on the child.
    proc.on('error', (err) => {
      console.error('[claude] spawn error:', err.message)
      host.exit(1, err.message)
    })

    proc.on('exit', (code) => {
      if (code && code !== 0 && stderr) console.error('[claude] exited', code, stderr.slice(0, 300))
      if (!ended && resume && !sawInit && /(?:session|conversation).{0,120}(?:not found|does not exist)|no conversation found/i.test(stderr) && !isModelFailure(stderr)) {
        // Only a confirmed missing conversation permits fresh history. A
        // network/model/auth failure must resume this same saved session.
        host.resumeLost()
        spawnProc(null)
        return
      }
      host.exit(code ?? 0, meaningfulStderr(stderr))
    })
  }

  spawnProc(opts.resumeSessionId ?? null)
}

/**
 * The one line worth showing a person out of a blob of CLI stderr. Claude's own
 * diagnostics ("Your organization has disabled Claude subscription access…",
 * "Invalid API key…") are plain sentences; everything around them is node
 * warnings, debug logging and stack frames. Strip ANSI, drop the noise, and take
 * the last human-looking line.
 */
export function meaningfulStderr(raw: string): string | undefined {
  const noise =
    /^\s*(at\s|node:|\(node:|Debugger|Warning:|\[dotenv|npm warn|npm notice|\{|\}|".*":)/i
  const lines = raw
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l.length <= 300 && !noise.test(l))
  return lines.length ? lines[lines.length - 1] : undefined
}

/**
 * Name a conversation via a throwaway one-shot `claude -p`. Tools are off —
 * this is pure text in, text out — and a failure is silent.
 */
export function suggestTitleWithClaude(cwd: string, excerpt: string): Promise<string | null> {
  return titleOneShotClaude(
    cwd,
    'Summarize what this conversation is about as a title of at most 6 words. ' +
      'Reply with the title only — no quotes, no trailing punctuation.\n\n' +
      excerpt
  )
}

/**
 * The same one-shot run with the whole prompt given (an agent's retitle, main/agent-retitle.ts):
 * tools off, 20 s at most, null on any failure.
 */
export function titleOneShotClaude(
  cwd: string,
  prompt: string,
  model?: string
): Promise<string | null> {
  return new Promise((resolve) => {
    const proc = spawn(
      findClaude(),
      [
        ...(model ? ['--model', model] : []),
        '-p',
        '--output-format',
        'text',
        '--max-turns',
        '1',
        // Variadic, so it must come last — it would otherwise swallow whatever
        // follows as tool names. The prompt goes in on stdin for the same reason.
        '--disallowedTools',
        ...['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task']
      ],
      { cwd: cwd || os.homedir(), env: process.env, shell: false }
    )
    proc.stdin.on('error', () => {})
    proc.stdin.end(prompt)
    let out = ''
    const done = (value: string | null): void => {
      clearTimeout(timer)
      try {
        proc.kill()
      } catch {
        // already gone
      }
      resolve(value)
    }
    // Never let naming outlive the user's interest in it.
    const timer = setTimeout(() => done(null), 20_000)
    proc.stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8')
    })
    proc.on('error', () => done(null))
    proc.on('close', (code) => {
      // A non-zero exit means the CLI printed diagnostics, not a title.
      if (code !== 0) return done(null)
      const title = out
        .trim()
        .split('\n')
        .filter(Boolean)
        .pop()
        ?.replace(/^["']|["']$/g, '')
      // The CLI reports its own failures on stdout ("Error: Reached max turns"),
      // and one of those once became a chat's actual title. Anything that reads
      // as an error keeps the placeholder instead.
      if (title && /^(error|⚠|warning)\b|max turns|rate limit/i.test(title)) return done(null)
      done(title && title.length <= 80 ? title : null)
    })
  })
}


/**
 * One answer from a fresh model that has only what the prompt holds, as fast as the CLI can: no MCP servers,
 * hooks, settings or tools to load (1.9 s against 2.0-5.4 s with them, at load 35, 2026-12-25).
 */
export function askLeanClaude(prompt: string, account: Record<string, string> = {}, timeoutMs = 25_000, signal?: AbortSignal): Promise<string | null> {
  const args = ['--strict-mcp-config', '--setting-sources', '', '--tools', '', '--no-session-persistence', '--system-prompt', 'You answer short questions from the text you are given.']
  const model = process.env.COVE_E2E_CLAUDE_BIN && !process.env.COVE_QUICK_MODEL ? undefined : 'sonnet'
  return askOneShotClaude('', prompt, model, timeoutMs, { args, env: withAccountEnv(process.env, account) }, signal)
}

/**
 * A read-only side question (the Conductor's "btw"): one throwaway `claude -p` with every tool off, the
 * whole prompt on stdin, the full text answer back (null on a failure or after `timeoutMs`). It never
 * touches the agent it asks about: the context is only text the caller put in the prompt.
 */
export function askOneShotClaude(
  cwd: string,
  prompt: string,
  model?: string,
  timeoutMs = 45_000,
  lean?: { args: string[]; env: NodeJS.ProcessEnv },
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null)
  return new Promise((resolve) => {
    const proc = spawn(
      findClaude(),
      [
        ...(model ? ['--model', model] : []),
        '-p',
        '--output-format',
        'text',
        '--max-turns',
        '1',
        ...(lean?.args ?? ['--disallowedTools', 'Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task'])
      ],
      { cwd: cwd || os.homedir(), env: lean?.env ?? process.env, shell: false }
    )
    proc.stdin.on('error', () => {})
    proc.stdin.end(prompt)
    let out = ''
    const done = (value: string | null): void => {
      clearTimeout(timer)
      try {
        proc.kill()
      } catch {
        // already gone
      }
      resolve(value)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    signal?.addEventListener('abort', () => done(null), { once: true })
    proc.stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8')
    })
    proc.on('error', () => done(null))
    proc.on('close', (code) => {
      const t = out.trim()
      if (code !== 0 || !t || /^(error|⚠)\b|max turns|rate limit/i.test(t)) return done(null)
      done(t.slice(0, 2000))
    })
  })
}
