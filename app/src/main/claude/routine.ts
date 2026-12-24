import { spawn } from 'child_process'
import { limitFromEvent, LimitGate, withAccountEnv } from '../accounts'
import { DATA_COPY_HINT } from '../../shared/live-data-guard'
import { getHookUrl } from '../hooks'
import { findClaude } from '../claude-cli'
import { killProcessTree, trackOneShot, DETACH_FOR_TREE_KILL } from '../kill-tree'
import { promptAsFile } from './prompt-file'
import type { RoutineOutcome, RoutineRunOptions, RoutineStep } from '../agent-backend'

/**
 * One routine run on Claude Code: a headless `claude -p` scoped to an offscreen
 * browser pane. Steps are streamed out as they arrive, so the run viewer updates
 * live rather than sitting blank for minutes.
 */

/** Pull the readable steps out of one stream-json `assistant` event. */
export function stepsFromAssistant(event: {
  message?: { content?: Array<Record<string, unknown>> }
}): RoutineStep[] {
  const content = event.message?.content
  if (!Array.isArray(content)) return []
  const steps: RoutineStep[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      steps.push({ kind: 'text', text: block.text })
    } else if (
      block.type === 'thinking' &&
      typeof block.thinking === 'string' &&
      block.thinking.trim()
    ) {
      steps.push({ kind: 'thinking', text: block.thinking })
    } else if (block.type === 'tool_use' && typeof block.name === 'string') {
      // Strip the mcp__cove-browser__ prefix so the tool reads as e.g. "browser_navigate".
      const name = block.name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, '')
      let input: string | undefined
      try {
        input = block.input ? JSON.stringify(block.input).slice(0, 200) : undefined
      } catch {
        input = undefined
      }
      steps.push({ kind: 'tool', name, input })
    }
  }
  return steps
}

/**
 * The full cove-browser tool set. Omissions bite: a routine that tried
 * browser_evaluate to verify its work got every call denied and looped until it
 * timed out. Keep this in sync with the tools mcp.ts registers.
 *
 * browser_upload_file is left out on purpose: it sends a file from this Mac to
 * a web page, and a routine runs with nobody there to be asked.
 */
const ALLOWED_TOOLS = [
  'mcp__cove-browser__browser_navigate',
  'mcp__cove-browser__browser_read_page',
  'mcp__cove-browser__browser_click',
  'mcp__cove-browser__browser_type',
  'mcp__cove-browser__browser_press_key',
  'mcp__cove-browser__browser_hover',
  'mcp__cove-browser__browser_drag',
  'mcp__cove-browser__browser_select_option',
  'mcp__cove-browser__browser_dialog',
  'mcp__cove-browser__browser_scroll',
  'mcp__cove-browser__browser_back',
  'mcp__cove-browser__browser_forward',
  'mcp__cove-browser__browser_reload',
  'mcp__cove-browser__browser_screenshot',
  'mcp__cove-browser__browser_evaluate',
  'mcp__cove-browser__browser_console',
  'mcp__cove-browser__browser_network',
  'mcp__cove-browser__browser_wait_for'
]

/**
 * `only`: a run that gets these tools and nothing else (the clean-up agent): no built-in tool, no other tool
 * server, none of the person's or a project's settings, skills or hooks. The CLI says at its start which tools it
 * has; one that is not on the list ends the run before it can be used.
 */
export interface OnlyTools {
  tools: string[]
  model: string
}

export function runClaudeRoutine(opts: RoutineRunOptions, only?: OnlyTools): Promise<RoutineOutcome> {
  return new Promise((resolve) => {
    const proc = spawn(
      findClaude(),
      // Neither prompt rides on the command line, where another agent's
      // `pkill -f <a word in it>` would find this process. See prompt-file.ts.
      promptAsFile([
        '-p',
        // stream-json (not plain json) so we capture the thinking + tool calls as
        // they happen, for the run transcript the user can inspect.
        '--output-format',
        'stream-json',
        '--verbose',
        ...(opts.resume ? ['--resume', opts.resume.sessionId] : []),
        '--append-system-prompt',
        opts.systemPrompt,
        '--mcp-config',
        opts.mcpConfigPath,
        '--max-turns',
        String(opts.maxTurns),
        ...(only
          ? ['--model', only.model, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--permission-mode', 'dontAsk']
          : []),
        // Variadic, so this must stay last — it would otherwise swallow whatever
        // follows as tool names.
        '--allowedTools',
        ...(only?.tools ?? ALLOWED_TOOLS)
      ]),
      {
        cwd: opts.cwd,
        env: {
          ...withAccountEnv(process.env, opts.accountEnv ?? {}),
          COVE_HOOK_URL: getHookUrl(),
          COVE_DATA_COPY_HINT: DATA_COPY_HINT,
          // Errors of apps it launches go to the log, never a dialog (boot.ts).
          SUPERAGENT_AGENT_RUN: '1',
          COVE_WORKSPACE_ID: opts.paneId
        },
        // Its own process group, so a timeout or quitting the app stops the
        // tools it started too, not just the CLI.
        detached: DETACH_FOR_TREE_KILL
      }
    )
    trackOneShot(proc)
    // The routine's own prompt goes in on stdin, which `-p` reads when it is
    // given no prompt argument.
    proc.stdin?.on('error', () => {})
    proc.stdin?.end(opts.resume ? opts.resume.carryOn : opts.prompt)

    const steps: RoutineStep[] = []
    let summary = '(no summary)'
    let isError = false
    let finished = false
    let tokens = 0
    let buffer = ''
    let sessionId: string | null = null
    let limit: ReturnType<LimitGate['result']> = null
    const gate = new LimitGate()

    const consume = (chunk: string): void => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        try {
          const event = JSON.parse(line)
          if (typeof event?.session_id === 'string') sessionId = event.session_id
          if (only && event?.type === 'system' && event.subtype === 'init') {
            const extra = (event.tools as string[] | undefined)?.filter((t) => !only.tools.includes(t))
            if (!extra || extra.length) {
              isError = true
              summary = `Stopped: it had other tools (${extra?.slice(0, 5).join(', ') ?? 'unknown'}).`
              killProcessTree(proc)
              return
            }
          }
          // A usage limit is held until the turn's result says it ended the run.
          const said = event && typeof event === 'object' ? limitFromEvent(event) : null
          if (said) {
            gate.hold(said)
            if (event.type === 'assistant') gate.limitSaid()
          } else if (event?.type === 'assistant') gate.said()
          if (event?.type === 'assistant') {
            const added = stepsFromAssistant(event)
            if (added.length) {
              steps.push(...added)
              opts.onSteps(steps)
            }
          } else if (event?.type === 'result') {
            finished = true
            if (typeof event.result === 'string' && event.result.trim()) {
              summary = event.result.slice(0, 500)
            }
            isError = event.is_error === true
            limit = gate.result(event)
            const u = event.usage
            if (u && typeof u === 'object') {
              tokens =
                (u.input_tokens ?? 0) +
                (u.output_tokens ?? 0) +
                (u.cache_creation_input_tokens ?? 0) +
                (u.cache_read_input_tokens ?? 0)
            }
          }
        } catch {
          // partial or non-JSON line; ignore
        }
      }
    }

    const timer = setTimeout(() => {
      killProcessTree(proc)
      resolve({
        ok: false,
        summary: `Timed out after ${Math.round(opts.timeoutMs / 60000)} minutes.`,
        steps,
        tokens,
        sessionId
      })
    }, opts.timeoutMs)

    proc.stdin.on('error', () => {})
    proc.stdout.on('data', (c) => consume(c.toString()))
    proc.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, summary: `Failed to launch: ${e.message}`, steps, tokens })
    })
    proc.on('exit', () => {
      clearTimeout(timer)
      // The clean-up agent falls back to its rules when the CLI died without an answer.
      resolve({ ok: !isError && !limit && (finished || !only), summary, steps, tokens, limit, sessionId })
    })
  })
}
