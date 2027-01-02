/**
 * The worker's structured status (`agent_status` tool) and the protocol text Superagent adds for an
 * agent, never for the person's eyes. Pure: main, the window and tests share it.
 *
 * 2026-12-01: every follow-up to an agent carried a visible "As in your brief: end with one status
 * line…" paragraph, drawn as if the person wrote it, and the states were read from prose (mid-turn
 * narration was taken for "finished / needs you" again and again, a hidden ask was missed). Now:
 *
 * - The protocol is in the worker's system prompt (`WORKER_PROTOCOL`, once per agent), and any extra
 *   per-task protocol goes in the hidden turn prefix. Old transcripts still hold the paragraphs:
 *   `withoutProtocol` takes them out of what is drawn (window and phone).
 * - A worker calls `agent_status` at the end of each turn. Its call rides in the `tool` event
 *   (`agentStatus`) and is folded into the turn's last reply as the protocol text the judges already
 *   read (`withStatus`): its ask as an ```ask block, its state as the status line. So every reader
 *   (state, finish report, ask card, ask sync, nudge gate) takes the call first, and a turn without
 *   a call is read from its words as before.
 */
import { DONE_BY_TOOL, statusLine } from './conductor-state'
import { cutFrom, extraWords, fieldText, joinCut, markLong, OPTION_FIELDS, parseChoiceSpec, QUESTION_FIELDS, tooDeep } from './ask-block'
import { askSig } from './ask-link'
import { plainOf } from './ask-plain'
import { describeWait, parseWait, type WaitSpec } from './agent-wait'

export type StatusState = 'done' | 'needs_you' | 'waiting_on' | 'ready_to_check' | 'working'
export const STATUS_STATES: StatusState[] = [
  'done',
  'needs_you',
  'waiting_on',
  'ready_to_check',
  'working'
]

export interface StatusAsk {
  /** Stable only for the same proposed work, revision and target. */
  scope?: string
  question: string
  options: { label: string; hint?: string; cut?: string }[]
  /** What was shortened for display, for the risk check (`ChoiceSpec.cut`). */
  cut?: string
  multiple?: boolean
  /** What the agent does once the person chose, in one line. */
  next?: string
  /** A technical question in plain words (shared/ask-plain.ts). */
  plain?: string
  /** Not all of it was read: a field that is no text or nested too deep, a choice without a label, too much text (`ChoiceSpec.unread`). */
  unread?: true
}

export interface AgentStatusCall {
  state: StatusState
  /** One line: where the work stands. */
  summary: string
  ask?: StatusAsk
  /** What it waits on, for waiting_on ("CI", "a build slot", "Apple's review"). */
  waiting_on?: string
  /** The same wait in a form Superagent checks itself (shared/agent-wait.ts). */
  wait?: WaitSpec
  /**
   * An earlier question of its own no longer matters (answered in words, decided by what it found,
   * or the work went on): Superagent closes it everywhere, so it is never relayed or shown again.
   */
  withdraw_ask?: boolean
}

/** The line the folded text carries for a withdrawn ask (shared/ask-link.ts `resolvesAsk` reads it). */
export const ASK_WITHDRAWN = 'ASK WITHDRAWN'

/** The tool's short name; Claude sees it as `mcp__cove-browser__agent_status`. */
export const AGENT_STATUS_TOOL = 'agent_status'

export function isStatusTool(name: string | undefined): boolean {
  return !!name && /(?:^|__)agent_status$/.test(name)
}

const clip = (s: unknown, n: number): string =>
  typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : ''

/** A call's input, checked and trimmed; null when it is not one. A stored call is read with it once more (`statusOfRow`),
 *  so what the first reading noted (`cut`, `unread`) is kept. */
export function parseStatusCall(input: unknown): AgentStatusCall | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const state = String(o.state ?? '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_') as StatusState
  if (!STATUS_STATES.includes(state)) return null
  const out: AgentStatusCall = { state, summary: clip(o.summary, 300) }
  const waiting = clip(o.waiting_on, 160)
  if (waiting) out.waiting_on = waiting
  const wait = parseWait(o.wait)
  if (wait) out.wait = wait
  if (o.withdraw_ask === true) out.withdraw_ask = true
  const a = o.ask as Record<string, unknown> | undefined
  if (a && typeof a === 'object' && Array.isArray(a.options)) {
    // A field that is no text, or a choice without a label, is not shown here: the question then says that not all of it was read.
    const lost = (v: unknown): boolean => v != null && typeof v !== 'string'
    const unread =
      tooDeep(a) ||
      (a.unread != null && a.unread !== false) ||
      lost(a.next) ||
      lost(a.cut) ||
      (a.options as unknown[]).some((x) =>
        x && typeof x === 'object' ? Array.isArray(x) || !clip((x as { label?: unknown }).label, 120) || lost((x as { hint?: unknown }).hint) || lost((x as { cut?: unknown }).cut) : lost(x)
      )
    const all = (a.options as unknown[])
      .map((x) =>
        typeof x === 'string'
          ? { label: clip(x, 120), ...cutFrom([x, clip(x, 120)]) }
          : x && typeof x === 'object'
            ? {
                label: clip((x as { label?: unknown }).label, 120),
                ...(clip((x as { hint?: unknown }).hint, 200)
                  ? { hint: clip((x as { hint?: unknown }).hint, 200) }
                  : {}),
                ...cutFrom(
                  [(x as { label?: unknown }).label, clip((x as { label?: unknown }).label, 120)],
                  [(x as { hint?: unknown }).hint, clip((x as { hint?: unknown }).hint, 200)],
                  [(x as { cut?: unknown }).cut, undefined],
                  [extraWords(x, OPTION_FIELDS, (x as { cut?: unknown }).cut), undefined]
                )
              }
            : { label: '' }
      )
      .filter((x) => x.label) as StatusAsk['options']
    const options = all.slice(0, 8)
    const question = clip(a.question, 400)
    const gone = cutFrom(
      [a.question, question],
      [a.next, clip(a.next, 200)],
      [a.cut, undefined],
      [extraWords(a, QUESTION_FIELDS, a.cut), undefined],
      ...all.slice(8).flatMap((x): [unknown, undefined][] => [[x.label, undefined], [x.hint, undefined], [x.cut, undefined]])
    )
    if (question && options.length) {
      out.ask = markLong<StatusAsk>({
        question,
        options,
        ...gone,
        ...(unread ? { unread: true as const } : {}),
        ...(!tooDeep(a.scope) && fieldText(a.scope)?.trim() ? { scope: fieldText(a.scope) } : {}),
        ...(a.multiple === true ? { multiple: true } : {}),
        ...(clip(a.next, 200) ? { next: clip(a.next, 200) } : {}),
        ...(plainOf({ plain: a.plain, question }) ? { plain: plainOf({ plain: a.plain, question }) } : {})
      })
    }
  }
  return out
}

/** The ask as the ```ask block the person's cards and the old readers know. */
export function askBlockOf(ask: StatusAsk): string {
  const json = {
    question: ask.question,
    ...(ask.scope ? { scope: ask.scope } : {}),
    ...(ask.next ? { next: ask.next } : {}),
    ...(ask.plain ? { plain: ask.plain } : {}),
    ...(ask.unread ? { unread: true } : {}),
    ...(ask.cut ? { cut: ask.cut } : {}),
    multiple: !!ask.multiple,
    options: ask.options
  }
  return '```ask\n' + JSON.stringify(json) + '\n```'
}

/** The DONE line of an agent_status call (shared/conductor-state.ts reads it as final). */
export { DONE_BY_TOOL }

/** The call as the one status line the judges read (shared/conductor-state.ts `statusLine`). */
export function statusLineOf(call: AgentStatusCall): string {
  const what = call.summary || ''
  switch (call.state) {
    case 'done':
      // Marked as the tool's, so the judges take it as said: no words of the report override it.
      return DONE_BY_TOOL
    case 'needs_you':
      return `NEEDS YOU: ${what || 'your answer'}`
    case 'ready_to_check':
      return `READY TO CHECK: ${what || 'your check'}`
    case 'waiting_on':
      return `WAITING ON ${call.waiting_on || (call.wait ? describeWait(call.wait) : '') || what || 'a reply'}`
    case 'working':
      // Its turn ended while it says it still works: a wait on its own run, so the stall watcher
      // sends it on when nothing of it runs (conductor-stall `ownWorkWait`), never a finish.
      return 'WAITING ON its own run (still working)'
  }
}

/** The text's own trailing status line(s), cut off: the call says where it stands instead. */
function withoutStatusLine(text: string): string {
  const lines = text.replace(/\s+$/, '').split('\n')
  // Only the last few non-empty lines can be the status line (statusLine reads the last 3).
  for (let guard = 0; guard < 3 && lines.length; guard++) {
    let i = lines.length - 1
    while (i >= 0 && !lines[i].trim()) i--
    if (i < 0) break
    const last = lines[i]
    if (/```/.test(last) || !statusLine(last)) break
    lines.splice(i)
  }
  return lines.join('\n').replace(/\s+$/, '')
}

/** The reply's own last block takes the summary the call gives for the same question, when it has none. */
function withPlain(text: string, ask: StatusAsk | undefined): string {
  if (!ask?.plain) return text
  const last = [...text.matchAll(/```ask\s*\n([\s\S]*?)```/g)].pop()
  const own = last && parseChoiceSpec(last[1])
  if (!last || !own || plainOf(own) || askSig(own) !== askSig(ask)) return text
  return (
    text.slice(0, last.index) +
    '```ask\n' +
    // With what is not shown of it, for the risk checks.
    JSON.stringify({ ...own, plain: ask.plain, ...joinCut(own.cut, ask.cut), ...(ask.unread ? { unread: true } : {}) }) +
    '\n```' +
    text.slice(last.index + last[0].length)
  )
}

/**
 * A turn's last reply with its `agent_status` call folded in: the call's ask as an ```ask block (when
 * the reply has none of its own) and the call's state as the status line (the reply's own status
 * line, if any, gives way). An empty reply reads as the call's summary.
 */
export function withStatus(text: string, call: AgentStatusCall | null | undefined): string {
  if (!call) return text
  let body = withoutStatusLine(text ?? '')
  if (!body.trim()) body = call.summary
  const hasAsk = /```ask\b/.test(body)
  // A call without an ask while the reply still holds one: the call says where it stands; an ask
  // block left in the words would outrank it (judgeReply), so it is only kept for needs_you.
  if (hasAsk && !call.ask && call.state !== 'needs_you')
    body = body
      .replace(/```ask\s*\n[\s\S]*?```/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  const parts = [hasAsk ? withPlain(body, call.ask).trim() : body.trim()]
  if (call.ask && !hasAsk) parts.push(askBlockOf(call.ask))
  // A withdrawn ask (and not replaced by a new one) closes the earlier question for every reader.
  if (call.withdraw_ask && !call.ask) parts.push(ASK_WITHDRAWN)
  parts.push(statusLineOf(call))
  return parts.filter(Boolean).join('\n\n')
}

/** A stored chat event row as main's readers get it (store.ts). */
export interface EventRow {
  chatId?: string
  seq: number
  ts: number
  kind: string
  data: string
}

/** The status call a stored `tool` event carries, or null. */
export function statusOfRow(r: Pick<EventRow, 'kind' | 'data'>): AgentStatusCall | null {
  // Most tool rows carry none: not parsed to find that out.
  if (r.kind !== 'tool' || !r.data.includes('"agentStatus"')) return null
  try {
    const d = JSON.parse(r.data) as { name?: string; agentStatus?: unknown }
    return isStatusTool(d.name) ? parseStatusCall(d.agentStatus) : null
  } catch {
    return null
  }
}

/**
 * Stored rows with every `agent_status` call folded into its turn's last reply (oldest first in and
 * out). A turn is what follows a `user` row; the call applies to the last assistant row of its
 * turn, or, when the turn wrote nothing, becomes that turn's reply at the call's place. The call's
 * own row goes; every other row is left as it was.
 */
export function foldStatusRows<R extends EventRow>(rows: R[]): R[] {
  if (!rows.some((r) => r.kind === 'tool')) return rows
  const out: R[] = []
  let turn: R[] = []
  let call: { call: AgentStatusCall; row: R } | null = null
  const flush = (): void => {
    if (call) {
      let at = -1
      for (let i = turn.length - 1; i >= 0; i--)
        if (turn[i].kind === 'assistant') {
          at = i
          break
        }
      if (at >= 0) {
        const r = turn[at]
        try {
          const d = JSON.parse(r.data) as { text?: string }
          turn[at] = {
            ...r,
            data: JSON.stringify({ ...d, text: withStatus(d.text ?? '', call.call) })
          }
        } catch {
          // a broken row stays as it was
        }
      } else {
        const r = call.row
        const synthetic = {
          ...r,
          kind: 'assistant',
          data: JSON.stringify({
            kind: 'assistant',
            id: `status-${r.seq}`,
            text: withStatus('', call.call)
          })
        }
        // At the call's place among the turn's rows (by seq).
        const i = turn.findIndex((x) => x.seq > r.seq)
        if (i < 0) turn.push(synthetic)
        else turn.splice(i, 0, synthetic)
      }
    }
    out.push(...turn)
    turn = []
    call = null
  }
  for (const r of rows) {
    if (r.kind === 'user') {
      flush()
      out.push(r)
      continue
    }
    if (r.kind === 'tool') {
      const c = statusOfRow(r)
      if (c) {
        call = { call: c, row: r }
        continue
      }
    }
    turn.push(r)
  }
  flush()
  return out
}

/**
 * What a worker is told once, in its system prompt. The status words stay the ones the judges and
 * the old status lines use, so a worker that cannot call the tool (another backend, or a process
 * started before it had the tool) still ends with the line.
 */
export const STATUS_TOOL_RULE =
  'At the end of every turn, as your last step, call the agent_status tool: once, after your report, with a one-line summary and the state. Superagent reads where you stand from that call, never from your narration. ' +
  'done = nothing is left to do at all, not just that you finished the latest instruction: the work is checked, its commits are on main (or released / live when that was the task), no question, offer, follow-up or open item remains, nothing of yours still runs, and nothing waits on the person; only then start your report with the word "Done", otherwise start it with what is left. ' +
  'ready_to_check = your side is finished and verified by you, and what is left truly needs a person: a real physical device, a sign-in or credentials, a payment, or a release / merge / deploy go (so work that waits for the go to land is this, not done); name that one thing. Never a screen or a test you could check yourself: the Conductor checks these reports and sends failures back. ' +
  "needs_you = a decision, a go, an answer or access, always with the ask. waiting_on = CI, a build, a review, a deploy, someone's reply: say which. working = your turn ends while your own work still runs. " +
  'Never done while something still runs, is unchecked, unmerged or waits for a go. ' +
  'When a question you asked stops mattering (the person answered in words, what you found settles it, or you carried on without it), call it with withdraw_ask: true (or a new ask, which replaces it) so Superagent closes it everywhere and nobody relays it again. ' +
  'Only if you have no agent_status tool, end your report with one status line of its own instead: "DONE", "READY TO CHECK: <the one thing only a person can do>", "WAITING ON <what>" or "NEEDS YOU: <what you need>".'

/**
 * Paragraphs Superagent adds for an agent (protocol, never the person's words), by how they open.
 * Older wordings are kept so transcripts from before 2026-12-01 draw without them.
 */
const PROTOCOL_OPENERS: RegExp[] = [
  /^As in your brief: end with one status line\b/,
  /^Done means nothing is left to do at all\b/,
  /^End every report with one status line of its own\b/,
  /^When you need a decision, a go or an answer from the person, end your message with an ```ask block\b/,
  /^Progress: keep a task list \(TodoWrite\b/,
  /^Checks: keep them light\. For a small fix run only the tests\b/,
  /^Verification \(required before you report done\): test with REAL-shaped data\b/,
  /^Do not change the ticket's status, tags, assignee, dates or description\.$/,
  /^At the end of every turn, as your last step, call the agent_status tool\b/,
  /^Keep a to-do list with the agent_todos tool\b/,
  /^Verify your own work before you report\b/
]

/** The same rules anywhere in a message. Made once: this runs over whole transcripts. */
const OPENERS_ANYWHERE = PROTOCOL_OPENERS.map(
  (re) => new RegExp(re.source.replace(/^\^/, ''), re.flags)
)

/** Whether this paragraph is Superagent's protocol for the agent. */
export function isProtocolParagraph(p: string): boolean {
  const t = p.trim()
  return !!t && PROTOCOL_OPENERS.some((re) => re.test(t))
}

/**
 * A message to an agent as the person should see it: Superagent's protocol paragraphs taken out.
 * Only whole paragraphs that open with a known rule go, so a brief quoting a rule mid-sentence
 * keeps it. Returns the text unchanged when there is nothing to take out.
 */
export function withoutProtocol(text: string): string {
  if (
    !text ||
    !OPENERS_ANYWHERE.some((re) => re.test(text))
  )
    return text
  // Code fences can hold blank lines: split only outside them.
  const paras: string[] = []
  let cur: string[] = []
  let fence = false
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence
    if (!fence && !line.trim() && cur.length) {
      paras.push(cur.join('\n'))
      cur = []
      continue
    }
    cur.push(line)
  }
  if (cur.length) paras.push(cur.join('\n'))
  const kept = paras.filter((p) => !isProtocolParagraph(p))
  if (kept.length === paras.length) return text
  return kept.join('\n\n').replace(/\s+$/, '')
}
