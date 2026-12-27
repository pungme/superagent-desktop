/**
 * The finish check (2026-12-19, after "Rethinking Claude Code best practices", 16 Dec 2026): a hard
 * check before an agent may finish, on Claude Code's own Stop hook. Every Claude agent Superagent
 * starts gets one Stop hook in its `--settings` (main/finish-check.ts writes the script); the script
 * asks Superagent, which answers with what the hook must do:
 *
 *   exit 0            the agent may stop
 *   exit 2 + stderr   the agent is sent back to work with stderr as the reason
 *   (anything else    Claude Code calls the hook broken; never used on purpose)
 *
 * The hook gates only a stop that claims the work is finished (DONE / READY TO CHECK, by agent_status
 * or the status line): an agent that stops to ask the person, or waits on CI, is let go. Two things
 * send it back:
 *   1. it changed a test it is judged by (judged-tests.ts), on any agent with such a list;
 *   2. the project's check script failed, on agents with "Keep going until done" on (and on every
 *      Conductor agent when kv `finishCheck.allWorkers` is '1').
 * At most MAX_TRIES send-backs per turn; the next failure lets it stop, and the agent and the chat are
 * told so. A check that runs past CHECK_TIMEOUT_MS is let go too (Claude Code cancels a hook after
 * 10 minutes): slow checks belong in CI.
 *
 * Pure: main/finish-check.ts does the reading and running.
 */

export const MAX_TRIES = 3
/** Claude Code cancels a hook at 600 s; the check gets 9 minutes, the rest is margin. */
export const CHECK_TIMEOUT_MS = 540_000
/** The `timeout` (seconds) of the Stop hook entry. */
export const HOOK_TIMEOUT_S = 600
/** Where a project keeps its check, relative to the agent's folder (first found wins). */
export const CHECK_SCRIPTS = ['scripts/check.sh', '.superagent/check.sh']

/** What the hook says: exit code and the text for stderr (2) or the JSON for stdout (0). */
export interface HookAnswer {
  code: 0 | 2
  stderr?: string
  /** For exit 0: a `{"systemMessage": …}` line the person sees in Claude Code. */
  stdout?: string
  /** One quiet line for the chat (gave up, timed out). */
  notice?: string
  /** The send-back count after this answer. */
  tries: number
}

export interface CheckRun {
  script: string
  ok: boolean
  timedOut: boolean
  /** stdout + stderr, as it came. */
  output: string
}

export interface FinishInput {
  /** The last turn claims the work is finished. */
  claimsDone: boolean
  /** Judged test files the agent changed. */
  judgedEdits: string[]
  /** The check script's run; null when there is none or it is not this agent's gate. */
  check: CheckRun | null
  /** Send-backs already made this turn. */
  tries: number
}

/** The tail Claude reads: the end of the output is where a test runner says what failed. */
export function outputTail(text: string, lines = 80, chars = 8000): string {
  const t = text.replace(/\r/g, '').split('\n').slice(-lines).join('\n')
  return t.length > chars ? t.slice(-chars) : t
}

export function finishAnswer(i: FinishInput): HookAnswer {
  if (!i.claimsDone) return { code: 0, tries: i.tries }
  const timedOut = i.check?.timedOut
    ? `The finish check (${i.check.script}) ran past ${Math.round(CHECK_TIMEOUT_MS / 60000)} minutes and was stopped, so it did not decide anything. Move slow checks to CI.`
    : ''
  const failed = i.check && !i.check.ok && !i.check.timedOut ? i.check : null
  if (!i.judgedEdits.length && !failed) {
    return timedOut
      ? { code: 0, tries: 0, notice: timedOut, stdout: JSON.stringify({ systemMessage: timedOut }) }
      : { code: 0, tries: 0 }
  }
  const what = [
    i.judgedEdits.length
      ? `you changed tests you are judged by (${i.judgedEdits.slice(0, 8).join(', ')})`
      : '',
    failed ? `${failed.script} failed` : ''
  ]
    .filter(Boolean)
    .join(' and ')
  if (i.tries >= MAX_TRIES) {
    const line = `Finish check: still failing after ${MAX_TRIES} tries (${what}), so the agent was let stop. Its work is not verified.`
    return {
      code: 0,
      tries: 0,
      notice: line,
      stdout: JSON.stringify({ systemMessage: line })
    }
  }
  const n = i.tries + 1
  const parts = [
    `Superagent finish check, try ${n} of ${MAX_TRIES}: you reported the work finished, but ${what}. Keep working; do not report DONE yet.`
  ]
  if (i.judgedEdits.length)
    parts.push(
      `Those tests check the work, so solve the real problem, not just the cases they cover. Put each of them back exactly as it was (for example \`git checkout <the commit you started from> -- <file>\`) and make the code pass them. If one of them is wrong, do not change it: stop and say in your report which test and why, for the person to decide.`
    )
  if (failed)
    parts.push(
      `Output of ${failed.script} (its end):\n${outputTail(failed.output) || '(no output)'}\n\nFix the cause. Do not edit ${failed.script}, a hook or the tests to make it pass. If it cannot pass here (the check itself is broken, or it needs something you do not have), stop and say what blocks it instead of working around it.`
    )
  if (n === MAX_TRIES)
    parts.push(
      'This is the last try: if the check still fails when you stop again, you will be let stop, and your report must say plainly that the finish check fails and why.'
    )
  return {
    code: 2,
    stderr: parts.join('\n\n'),
    tries: n,
    notice: `Finish check sent it back (try ${n} of ${MAX_TRIES}): ${what.replace('you changed tests you are', 'it changed tests it is')}.`
  }
}

// ---- what the last turn claims --------------------------------------------------------------------

/**
 * Whether the turn that just ended claims the work is finished, from the tail of Claude Code's
 * transcript (JSONL). Its agent_status call wins (done / ready_to_check = finished; needs_you,
 * waiting_on, working = not); else the last line of its last text (DONE, READY TO CHECK). Reads from
 * the end back to the person's (or Superagent's) last prompt.
 */
export function turnClaimsDone(jsonl: string, lastMessage?: string): boolean {
  const lines = jsonl.split('\n').filter((l) => l.trim())
  let lastText = ''
  let status: string | null = null
  for (let k = lines.length - 1; k >= 0; k--) {
    let e: {
      type?: string
      message?: { role?: string; content?: unknown }
    }
    try {
      e = JSON.parse(lines[k])
    } catch {
      continue
    }
    const content = e.message?.content
    if (e.type === 'user') {
      // A tool result is part of the turn; a prompt (text) starts it.
      const blocks = Array.isArray(content) ? (content as { type?: string }[]) : []
      const isPrompt = typeof content === 'string' || blocks.some((b) => b?.type === 'text')
      if (isPrompt) break
      continue
    }
    if (e.type !== 'assistant' || !Array.isArray(content)) continue
    for (let j = content.length - 1; j >= 0; j--) {
      const b = content[j] as {
        type?: string
        text?: string
        name?: string
        input?: { state?: unknown }
      }
      if (!lastText && b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
        lastText = b.text
      if (
        status == null &&
        b?.type === 'tool_use' &&
        typeof b.name === 'string' &&
        /(^|__)agent_status$/.test(b.name)
      )
        status = typeof b.input?.state === 'string' ? b.input.state : ''
    }
  }
  if (status != null && status !== '') return status === 'done' || status === 'ready_to_check'
  // The hook's own last_assistant_message when the transcript's end is not written yet.
  if (!lastText && lastMessage) lastText = lastMessage
  const last =
    lastText
      .trim()
      .split('\n')
      .filter((l) => l.trim())
      .pop() ?? ''
  return /^[\s*_`>#-]*(DONE|READY TO CHECK)\b/.test(last)
}

/** In every worker's standing rules. */
export const FINISH_CHECK_RULE =
  "Finish check: when you report the work finished, Superagent may run the project's check (scripts/check.sh) and compare the tests you are judged by; a failure sends you back with its output (at most 3 times). Fix the cause, never the check, a hook or those tests. If it still fails when you are let stop, say so plainly in your report."
