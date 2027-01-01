import { browserFor, browserScope, browserName } from '../external-browser'
import { limitFromCodexRateLimits, limitFromEvent } from '../accounts'
import { usageFromCodex } from '../usage'
import { app } from 'electron'
import { basename } from 'path'
import os from 'os'
import { CodexClient, type CodexServerRequest, type CodexThreadOptions } from './client'
import { CodexTranslator, unwrapShellCommand } from './translate'
import { codexExec } from './exec'
import { rememberCodexModels } from './model-cache'
import { describeApproval } from '../../shared/approval-words'
import { resolveProviderModel } from '../../shared/agent-provider'
import { buildAppendedPrompt } from '../prompts'
import { paneOpenPage } from '../chat-browser-tabs'
import { describeRepoSet } from '../repo-set'
import { workspaceMcpUrl } from '../mcp'
import { toolPreview } from '../guardrail'
import { requestApproval, reportAgentLifecycle } from '../hooks'
import { shipAppId, shipBeforeAgent } from '../ship-guard'
import { WATCH_CARD_LINE, isWatchTurn, watchActOf, watchToolAct, watchWhy } from '../watch-turn'
import { UNREAD, type WatchAct } from '../watch-acts'
import { computerShellVerdict } from '../computer-guard'
import { screenShellVerdict } from '../screen-guard'
import type { AgentBackend, AgentStartOptions, SessionContext, SessionHost } from '../agent-backend'

/**
 * The Codex backend.
 *
 * Codex's own non-interactive mode (`codex exec`) runs one process per turn: no
 * token streaming, no way to answer an approval, no mid-turn steering, and an
 * interrupt that throws the turn away. Superagent already has all four on Claude
 * Code, so a chat runs on `codex app-server` instead — the same interface
 * OpenAI's editor integration uses — and everything it emits is translated into
 * the event vocabulary the rest of the app already speaks (see translate.ts).
 *
 * Everything Codex-specific lives in this directory. It imports nothing from
 * `claude/`, and `claude/` imports nothing from here.
 */

/**
 * Superagent's four permission modes in Codex's vocabulary.
 *
 * Codex splits the one decision Claude expresses as a permission mode into two:
 * how much the sandbox allows outright, and when it stops to ask. Plan mode is
 * the only inexact fit — Codex has no plan mode, so it gets a read-only sandbox
 * and is told to produce a plan, which behaves the same from the user's side.
 */
export function codexPermissions(mode: AgentStartOptions['permissionMode']): {
  sandbox: NonNullable<CodexThreadOptions['sandbox']>
  approvalPolicy: NonNullable<CodexThreadOptions['approvalPolicy']>
} {
  switch (mode) {
    case 'ask':
      return { sandbox: 'workspace-write', approvalPolicy: 'untrusted' }
    case 'acceptEdits':
      return { sandbox: 'workspace-write', approvalPolicy: 'on-request' }
    case 'plan':
      // 'never' here, not 'on-request', used to mean the agent could not look
      // anything up while planning: Codex refuses every MCP tool call outright
      // under that policy — "MCP tool call requires approval, but approval
      // policy is never" — so the browser was unusable in plan mode, including
      // for reading a page, which is the thing you most want while planning.
      // The read-only sandbox is what keeps plan mode honest; the approval
      // policy only decides whether a call gets to ask. Verified against
      // codex-cli 0.151.0.
      return { sandbox: 'read-only', approvalPolicy: 'on-request' }
    case 'bypassPermissions':
    default:
      return { sandbox: 'danger-full-access', approvalPolicy: 'never' }
  }
}

const PLAN_MODE_PROMPT =
  ' You are in plan mode: the workspace is read-only. Work out what you would do and present ' +
  'the plan for approval. Do not edit files or run commands that change anything.'

/** Codex gives a tool a minute by default; a card the person answers waits up to four (hooks.ts TOOL_WAIT_MS). */
const CODEX_TOOL_TIMEOUT_S = 300

/** Everything the thread is configured with, for a fresh start and for a resume alike. */
export function codexThreadOptions(opts: AgentStartOptions): CodexThreadOptions {
  const { sandbox, approvalPolicy } = codexPermissions(opts.permissionMode)
  const mcpUrl = opts.workspaceId ? workspaceMcpUrl(opts.workspaceId, opts.chatId) : ''
  return {
    cwd: opts.cwd || os.homedir(),
    ...(opts.model ? { model: opts.model } : {}),
    sandbox,
    // Codex has no hook: Ship check's commands come by here only when it has to ask for them (onRequest below).
    approvalPolicy: shipAppId(opts.chatId) ? 'untrusted' : approvalPolicy,
    developerInstructions:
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
        provider: 'codex',
        repoSet: describeRepoSet(opts.cwd)
      }) + (opts.permissionMode === 'plan' ? PLAN_MODE_PROMPT : ''),
    // Superagent's own tools reach Codex the same way they reach Claude Code —
    // as an MCP server — but per thread rather than via a config file, so a
    // chat's browser pane and board are scoped to that chat.
    // Codex has a computer use of its own (a feature, on by default in the
    // CLI). In a Superagent chat that would be a way to the Mac's mouse and
    // keyboard that the user was never asked about here and ⌥Esc does not
    // stop, so it is turned off: using the Mac goes through Superagent's tools.
    config: {
      // A check uses no connected service, no browser of Codex's own and no helpers of its own.
      features: { computer_use: false, ...(shipAppId(opts.chatId) ? Object.fromEntries(['apps', 'plugins', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'in_app_browser', 'multi_agent', 'image_generation'].map((f) => [f, false])) : {}) },
      ...(shipAppId(opts.chatId) ? { web_search: 'disabled' } : {}),
      ...(mcpUrl ? { mcp_servers: { 'cove-browser': { url: mcpUrl, tool_timeout_sec: CODEX_TOOL_TIMEOUT_S } } } : {})
    }
  }
}

/** How long an interrupt waits for Codex to say the turn has ended before it stops the process. */
const INTERRUPT_WAIT_MS = 3000

export function startCodexSession(
  opts: AgentStartOptions,
  ctx: SessionContext,
  host: SessionHost
): void {
  const client = new CodexClient({ ...process.env, ...ctx.env })
  const translator = new CodexTranslator()
  const threadOptions = codexThreadOptions(opts)

  let threadId = ''
  let activeTurn: string | null = null
  let turnRevision = 0
  let delivery = Promise.resolve()
  let ended = false
  /** Messages that arrived before the thread was open. Flushed once it is. */
  const queued: { text: string; imagePaths: string[] }[] = []

  const finish = (code: number, reason?: string): void => {
    if (ended) return
    ended = true
    client.stop()
    host.exit(code, reason)
  }

  // --- approvals ---------------------------------------------------------
  // Codex asks over the wire, which is why a Codex chat needs none of the
  // `~/.claude/settings.json` hook installation: the request arrives here and
  // goes straight to the same approval bus the Mac modal and the phone read.
  // In full access Codex asks nothing. A turn an Apple Watch message started asks, and everything but
  // a release, deploy, merge, push to a main branch or deletion is answered yes here (watch-turn.ts).
  const asksNothing = threadOptions.approvalPolicy === 'never'
  /** This turn asks only because of that. */
  let raised = false
  /** The files each file change of this turn deletes, by its id. */
  const fileChanges = new Map<string, string[]>()
  const onRequest = (req: CodexServerRequest): void => {
    const p = req.params
    const checking = !!shipAppId(opts.chatId)
    const watchTurn = isWatchTurn(opts.chatId)
    const askWatch = (toolName: string, preview: string, act: WatchAct): Promise<boolean> =>
      requestApproval(
        opts.workspaceId ?? '',
        threadId,
        toolName,
        WATCH_CARD_LINE + preview,
        'guardrail',
        undefined,
        false,
        { why: watchWhy(act) }
      )
    const decide = async (toolName: string, preview: string, always = false): Promise<boolean> => {
      // Asked only so that Ship check's limits hold: where the person has allowed everything, that is their answer.
      if (checking && !always && codexPermissions(opts.permissionMode).approvalPolicy === 'never') return true
      // The turn is blocked on a person now — same beat Claude's Notification
      // hook reports, so the badge and the phone say so either way.
      reportAgentLifecycle('Notification', opts.workspaceId ?? '', {
        session_id: threadId,
        message: describeApproval(preview, toolName).line.slice(0, 200)
      })
      const ok = await requestApproval(
        opts.workspaceId ?? '',
        threadId,
        toolName,
        preview,
        'permission'
      )
      reportAgentLifecycle('UserPromptSubmit', opts.workspaceId ?? '', { session_id: threadId })
      return ok
    }

    switch (req.method) {
      case 'item/commandExecution/requestApproval':
      case 'execCommandApproval': {
        const command = typeof p.command === 'string' ? unwrapShellCommand(p.command) : '(command)'
        // The same refusal Claude's hook gives (computer-guard.ts): a shell is
        // not a second way to the mouse, the keyboard or the screen. Only where
        // Codex asks at all; in its full-access mode nothing comes through here.
        if (computerShellVerdict(command)) {
          req.respond({ decision: 'decline' })
          return
        }
        const verdict = shipBeforeAgent(opts.chatId, 'Bash', { command }, typeof p.cwd === 'string' ? p.cwd : undefined)
        if (verdict && 'no' in verdict) {
          req.respond({ decision: 'decline' })
          return
        }
        // The headless way instead (screen-guard.ts). A decline carries no words, so they follow
        // into the running turn. In full access nothing is asked, and only the rule in the prompt holds.
        const front = screenShellVerdict(command)
        if (front) {
          req.respond({ decision: 'decline' })
          explain(
            `[Superagent, not the person] ${front}\nThe command: ${command.slice(0, 500)}`,
            typeof p.threadId === 'string' ? p.threadId : threadId,
            typeof p.turnId === 'string' ? p.turnId : activeTurn
          )
          return
        }
        const act = watchTurn
          ? watchActOf(opts.chatId!, command, typeof p.cwd === 'string' ? p.cwd : threadOptions.cwd)
          : null
        if (act) {
          void askWatch('Bash', toolPreview('Bash', { command }), act).then((ok) =>
            req.respond({ decision: ok ? 'accept' : 'decline' })
          )
          return
        }
        if (raised && !verdict) {
          req.respond({ decision: 'accept' })
          return
        }
        const reason = typeof p.reason === 'string' && p.reason ? `\n${p.reason}` : ''
        void decide('Bash', toolPreview('Bash', { command }) + reason, !!verdict).then((ok) =>
          req.respond({ decision: ok ? 'accept' : 'decline' })
        )
        return
      }
      case 'item/fileChange/requestApproval':
      case 'applyPatchApproval': {
        // Which files is not said: a check changes none.
        if (checking) {
          req.respond({ decision: 'decline' })
          return
        }
        if (raised) {
          // One that deletes a file asks, and so does one whose files were not named.
          const old = p.fileChanges as Record<string, { type?: string }> | undefined
          const gone = old
            ? Object.keys(old).filter((f) => 'delete' in old[f] || old[f].type === 'delete')
            : fileChanges.get(String(p.itemId ?? ''))
          const act: WatchAct | null = !watchTurn || gone?.length === 0 ? null : gone ? 'deletes' : UNREAD
          if (!act) req.respond({ decision: 'accept' })
          else
            void askWatch('Edit', gone ? `Delete ${gone.join(', ')}` : 'Apply a file change', act).then((ok) =>
              req.respond({ decision: ok ? 'accept' : 'decline' })
            )
          return
        }
        const root = typeof p.grantRoot === 'string' ? p.grantRoot : ''
        const preview = root ? `Write files under ${root}` : 'Apply a file change'
        void decide('Edit', preview).then((ok) =>
          req.respond({ decision: ok ? 'accept' : 'decline' })
        )
        return
      }
      case 'item/permissions/requestApproval': {
        // A request for extra reach (network, a directory outside the workspace).
        // We have no UI for granting a partial profile, so the honest answer to
        // "may I have more?" is no — the turn continues inside its sandbox.
        req.respondError('Superagent does not grant additional permissions mid-turn.')
        return
      }
      case 'mcpServer/elicitation/request': {
        const server = typeof p.serverName === 'string' ? p.serverName : 'a tool'
        const message = typeof p.message === 'string' ? p.message : ''
        // Mail, chat, tickets: none of them in a check.
        if (checking && server !== 'cove-browser') {
          req.respond({ action: 'decline', content: null, _meta: null })
          return
        }
        const act = watchTurn ? watchToolAct(`mcp__${server}__${message}`) : null
        if (act || raised) {
          const answer = act ? askWatch(`mcp__${server}`, message || `${server} wants to run a tool`, act) : Promise.resolve(true)
          void answer.then((ok) => req.respond({ action: ok ? 'accept' : 'decline', content: null, _meta: null }))
          return
        }
        void decide(`mcp__${server}`, message || `${server} wants to run a tool`).then((ok) =>
          req.respond({ action: ok ? 'accept' : 'decline', content: null, _meta: null })
        )
        return
      }
      default:
        // Anything we don't implement must still be answered, or the turn hangs
        // waiting on a reply that is never coming.
        req.respondError(`Superagent does not handle ${req.method}.`)
    }
  }

  // --- the backend the rest of the app talks to --------------------------

  const encode = (text: string, imagePaths: string[]): unknown[] => [
    // A path, not base64: Codex reads the file itself, and the copy on disk is
    // the one that survives a resumed thread.
    ...imagePaths.map((path) => ({ type: 'localImage', path })),
    ...(text ? [{ type: 'text', text, text_elements: [] }] : [])
  ]

  /**
   * Words of Superagent's own for the turn that is running, and only for that one: never a new turn (the
   * person may have pressed Stop meanwhile), and a refused steer is dropped, not an end of the session.
   */
  const explain = (text: string, thread: string, turn: string | null): void => {
    delivery = delivery.then(async () => {
      if (ended || !turn || (thread === threadId && turn !== activeTurn)) return
      await client.turnSteer(thread, turn, encode(text, [])).catch(() => {})
    })
  }

  const deliver = (text: string, imagePaths: string[]): void => {
    const input = encode(text, imagePaths)
    if (!input.length) return
    // Serialize the short RPC acknowledgements, not the model's turn. A second
    // phone send during thread/resume must steer the first turn, not race it
    // with another turn/start (which Codex rejects as already running).
    delivery = delivery.then(async () => {
      if (ended) return
      const start = async (): Promise<void> => {
        const revision = turnRevision
        const ask = asksNothing && isWatchTurn(opts.chatId)
        const back = raised && !ask
        // First: its questions can come before the answer to this call.
        raised = ask
        const id =
          ask || back
            ? await client.turnStart(threadId, input, ask ? 'untrusted' : 'never')
            : await client.turnStart(threadId, input)
        // A very fast failure can complete before the start response arrives.
        // Never resurrect that finished turn and steer the next message at it.
        if (revision === turnRevision) activeTurn = id
      }
      if (activeTurn) {
        try {
          await client.turnSteer(threadId, activeTurn, input)
        } catch (err) {
          // Only a turn that ended while we were sending needs a new turn.
          // Auth/network failures are real failures, not permission to resend.
          if (activeTurn) throw err
          await start()
        }
      } else await start()
    }).catch((err: Error) => finish(1, err.message))
  }

  const backend: AgentBackend = {
    get pid() {
      return client.pid
    },
    get writable() {
      return !ended && client.alive
    },
    send(text, _images, imagePaths) {
      if (ended || !client.alive) return false
      if (!threadId) {
        queued.push({ text, imagePaths })
        return true
      }
      deliver(text, imagePaths)
      return true
    },
    interrupt() {
      if (activeTurn) void client.turnInterrupt(threadId, activeTurn).catch(() => {})
    },
    async hardInterrupt() {
      if (activeTurn) {
        // A server that hangs answers nothing: what waits for this interrupt must not wait on it.
        await Promise.race([
          client.turnInterrupt(threadId, activeTurn).catch(() => {}),
          new Promise((r) => setTimeout(r, INTERRUPT_WAIT_MS))
        ])
        // Give the server a beat to wind the turn down cleanly before the socket
        // goes; an abrupt kill can leave the last item unrecorded on the thread.
        await new Promise((r) => setTimeout(r, 250))
      }
      ended = true
      client.stop()
      return true
    },
    killAndWait() {
      ended = true
      return client.stopAndWait()
    },
    kill() {
      ended = true
      client.stop()
    }
  }

  // --- wiring ------------------------------------------------------------

  // Claude Code drives the workspace badge and the "is done" notification
  // through its hooks; Codex has none, so the session reports the same beats
  // straight off the protocol. Without this a Codex chat would sit on a stale
  // status and never ping you when a long turn finished while you were away.
  const lifecycle = (event: string): void =>
    reportAgentLifecycle(event, opts.workspaceId ?? '', { session_id: threadId })

  client.on('notification', (method: string, params: Record<string, unknown>) => {
    if (method === 'turn/started') {
      turnRevision++
      const turn = params.turn as { id?: string } | undefined
      activeTurn = turn?.id ?? activeTurn
      translator.startTurn()
      lifecycle('UserPromptSubmit')
      return
    }
    if (method === 'turn/completed') {
      turnRevision++
      activeTurn = null
    }
    if (method === 'account/rateLimits/updated') {
      const limit = limitFromCodexRateLimits(params)
      if (limit) host.limit(limit)
      const usage = usageFromCodex(params.rateLimits)
      if (usage) host.usage?.(usage)
    }
    const item = params.item as { type?: string; id?: string; changes?: { path?: string; kind?: { type?: string } | string }[] } | undefined
    if (method === 'item/started' && item?.type === 'fileChange' && item.id && item.changes)
      fileChanges.set(
        item.id,
        item.changes
          .filter((c) => (typeof c.kind === 'string' ? c.kind : c.kind?.type) === 'delete')
          .map((c) => String(c.path ?? 'a file'))
      )
    if (method === 'turn/completed') fileChanges.clear()
    const events = translator.handle(method, params)
    for (const event of events) {
      const limit = limitFromEvent(event)
      if (limit) host.limit(limit)
      host.event(event)
    }
    if (method === 'turn/completed') {
      const result = events.find((e) => e.type === 'result')
      if (result && !ended) lifecycle(result.is_error ? 'TurnFailed' : 'Stop')
    }
  })

  client.on('request', onRequest)

  client.on('stderr', (text: string) => {
    // The server logs at INFO on stderr; only a real complaint is worth showing.
    if (/\bERROR\b|\bWARN\b|panicked/.test(text)) host.stderr(text)
  })

  client.on('error', (err: Error) => finish(1, err.message))
  client.on('exit', (code: number | null) => finish(code ?? 0))

  // --- start -------------------------------------------------------------

  const open = async (): Promise<void> => {
    await client.start(app.getVersion())
    // Resolve Default BEFORE resuming: leaving model out reuses the thread's
    // saved model, including a Claude alias left by a previous provider switch.
    // Compaction then fails before Codex can answer any pending user message.
    const models = await client.modelList()
    threadOptions.model = resolveProviderModel('codex', threadOptions.model, models)
    const resume = opts.resumeSessionId
    if (resume) {
      try {
        threadId = await client.threadResume(resume, threadOptions)
      } catch (err) {
        // A network/auth/model error is not proof that history is gone. Keep
        // the saved thread and pending input so retry can resume it safely.
        const reason = err instanceof Error ? err.message : String(err)
        const missing = /\b(?:thread|session)(?:\s+(?:with id\s+)?[^\s:]+)?\s+(?:not found|does not exist)(?:[:.!]|$)|no rollout found|could not find (?:thread|session)\b/i
        if (!missing.test(reason)) throw err
        // The recorded thread is gone (cleaned up, or written by another
        // machine). A fresh one beats a dead chat, but the conversation on
        // screen now has an agent that remembers none of it.
        host.resumeLost()
        threadId = await client.threadStart(threadOptions)
      }
    } else {
      threadId = await client.threadStart(threadOptions)
    }
    if (!threadId) throw new Error('codex did not return a thread')

    // The renderer waits for init before it enables the composer. Codex has no
    // equivalent event, so the session synthesises the one the app expects — and
    // carries along the two things Claude cannot report: the real model list for
    // the picker, and the model's real context window for the gauge.
    const skills = await listSkills(client, threadOptions.cwd)
    rememberCodexModels(models)
    host.event({
      type: 'system',
      subtype: 'init',
      session_id: threadId,
      model: threadOptions.model || models.find((m) => m.isDefault)?.id || 'codex',
      slash_commands: skills,
      cwd: threadOptions.cwd,
      models,
      ...(translator.modelContextWindow ? { context_window: translator.modelContextWindow } : {})
    })

    for (const q of queued.splice(0)) deliver(q.text, q.imagePaths)
  }

  host.ready(backend)
  void open().catch((err: Error) => finish(1, codexStartupReason(err)))
}

/**
 * Codex's skills show up in the same "/" menu as Claude's slash commands. A
 * failure here is not worth failing a session over — the menu just has fewer
 * entries in it.
 */
async function listSkills(client: CodexClient, cwd: string): Promise<string[]> {
  try {
    const res = await client.request('skills/list', { cwds: [cwd] })
    const data = (res.data as Record<string, unknown>[] | undefined) ?? []
    return data
      .map((entry) => String(entry.name ?? basename(String(entry.path ?? ''))))
      .filter(Boolean)
      .map((name) => (name.startsWith('/') ? name : `/${name}`))
  } catch {
    return []
  }
}

/** Turn a startup failure into the one line a person can act on. */
export function codexStartupReason(err: Error): string {
  const message = err.message || 'Codex failed to start.'
  if (/ENOENT|not found/i.test(message))
    return 'Codex is not installed. Install it, then try again.'
  if (/not (logged in|authenticated)|unauthor/i.test(message))
    return 'Codex is not signed in. Run `codex login` in a terminal, then try again.'
  return message
}

/**
 * Name a conversation via a throwaway `codex exec`. Read-only and ephemeral: a
 * title is text in, text out, and it should leave no session behind.
 */
export async function suggestTitleWithCodex(cwd: string, excerpt: string): Promise<string | null> {
  const res = await codexExec(
    'Summarize what this conversation is about as a title of at most 6 words. ' +
      'Reply with the title only — no quotes, no trailing punctuation.\n\n' +
      excerpt,
    { cwd, sandbox: 'read-only', ephemeral: true, timeoutMs: 20_000 }
  )
  if (!res.ok) return null
  const title = res.text
    .trim()
    .split('\n')
    .filter(Boolean)
    .pop()
    ?.replace(/^["']|["']$/g, '')
  // A CLI that reports its own failure as prose once became a chat's real title.
  if (title && /^(error|⚠|warning)\b|rate limit/i.test(title)) return null
  return title && title.length <= 80 ? title : null
}
