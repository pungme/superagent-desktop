/**
 * Conductor: a project's Main chat that you keep writing to, while Superagent starts, routes to,
 * inspects and closes worker sessions behind it. Pure helpers shared by main and the renderer;
 * the plan is in .superagent/cto-mode/plan.md.
 */

export type ConductorRouting = 'confirm' | 'auto'

export interface ConductorSession {
  chatId: string
  title: string
  /** The per-project number: 101, 102… Kept when a session is disconnected and connected again. */
  ticket: number | null
  /** One or two lines on where it stands, written when the worker finishes or pauses. */
  summary: string
  /** The last thing said in the session, when it has no summary yet (shown in its place). */
  preview?: string
  status: 'working' | 'needs-you' | 'idle' | 'closed'
  /** Last used (ms). */
  updatedAt: number
  /** What it is waiting to be allowed to do (an open approval), when status is needs-you. */
  approval?: { requestId: string; preview: string }
  branch?: string
  /** Commits on its branch not yet in the project's main branch. */
  unmerged?: number
  /** Files it has changed against the main branch (commits and uncommitted work). */
  files?: string[]
  /** Messages in its conversation (the person's and the agent's). */
  messages?: number
  /** How many times Conductor sent it on by itself ("Conductor kept it going (N)"). */
  keptGoing?: number
  /** Conductor keeping it going is switched off for this session. */
  keepOff?: boolean
  /** Why Conductor stopped pushing it or left it to the person. */
  keepNote?: string
}

/** Pairs of live sessions that both changed the same files: where their work will collide. */
export function overlaps(
  sessions: ConductorSession[]
): { a: ConductorSession; b: ConductorSession; files: string[] }[] {
  const live = sessions.filter((s) => s.status !== 'closed' && s.files?.length)
  const out: { a: ConductorSession; b: ConductorSession; files: string[] }[] = []
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const other = new Set(live[j].files)
      const files = live[i].files!.filter((f) => other.has(f))
      if (files.length) out.push({ a: live[i], b: live[j], files })
    }
  return out
}

export const FIRST_TICKET = 101
/** Messages in one session after which the list says new topics go elsewhere. */
export const LONG_QUEUE = 40

export function ticketLabel(n: number): string {
  return `#${n}`
}

/** "#101", "101", "ticket 101", "session #101" → 101; null for anything else. */
export function parseTicketRef(text: string): number | null {
  const m = /^\s*(?:(?:ticket|session|worker)\s+)?#?(\d{1,6})\s*$/i.exec(text)
  return m ? Number(m[1]) : null
}

/**
 * The tracker's ticket id in a session title ("WD-284 Fix header wrap" -> "WD-284"), when the
 * person named one or Main knew the ticket. Sessions have an internal number (#101) that Main
 * uses in its tools; what people see is this key, or just the title when there is none.
 */
export function trackerKey(title: string): string | null {
  const m = /^\s*([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/.exec(title)
  return m ? m[1] : null
}

/** The title without its leading tracker key ("WD-284 Fix header wrap" -> "Fix header wrap"). */
export function titleWithoutKey(title: string): string {
  const k = trackerKey(title)
  return k ? title.replace(/^\s*[A-Z][A-Z0-9]{1,9}-\d{1,6}[\s:–-]*/, '') || title : title
}

/** A short title from the first words of a task: no trailing stop, at most `max` characters. */
export function autoTitle(task: string, max = 48): string {
  const first = task
    .trim()
    .split(/\n/)[0]
    .replace(/\s+/g, ' ')
    .replace(/[.!?:;,\s]+$/, '')
  if (first.length <= max) return first
  const cut = first.slice(0, max).replace(/\s+\S*$/, '')
  return (cut || first.slice(0, max)).replace(/[.!?:;,\s]+$/, '') + '…'
}

/**
 * A worker's title names the work only: it never starts with the feature the person is already
 * in ("Conductor: Fix header") or the project's own name ("wepush - Fix header"). A tracker id in
 * front stays. Falls back to the original when nothing would be left.
 */
export function cleanTitle(title: string, project = ''): string {
  const original = title.trim()
  const key = /^\s*([A-Z][A-Z0-9]{1,9}-\d{1,6})(?=$|[\s:–—-])[\s:–—-]*/.exec(original)
  const head = key ? `${key[1]} ` : ''
  let rest = key ? original.slice(key[0].length) : original
  const names = ['Conductor', project.trim()].filter(Boolean)
  const esc = (n: string): string => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (let again = true; again;) {
    again = false
    for (const n of names) {
      const m = new RegExp(`^${esc(n)}(?=$|[\\s:–—-])[\\s:–—-]*`, 'i').exec(rest)
      if (m && rest.length > m[0].length) {
        rest = rest.slice(m[0].length)
        again = true
      }
    }
  }
  const out = `${head}${rest.trim()}`.trim()
  return rest.trim() ? out : original
}

/**
 * Whether closing a session may go ahead. Unmerged commits (or a git state that could not be read)
 * need an explicit `how`, and a merge never runs under a session that is still working.
 */
export function closeGate(input: {
  hasCopy: boolean
  unmerged?: number
  branch?: string
  how?: 'merge' | 'keep' | 'discard'
  generating: boolean
}): { ok: true } | { ok: false; why: 'unmerged' | 'unknown' | 'working' } {
  if (input.how === 'merge' && input.generating) return { ok: false, why: 'working' }
  if (!input.hasCopy || input.how) return { ok: true }
  if (input.unmerged) return { ok: false, why: 'unmerged' }
  // Git said nothing at all (a failed read): do not take that for "nothing to lose".
  if (input.unmerged === undefined && input.branch === undefined)
    return { ok: false, why: 'unknown' }
  return { ok: true }
}

/** The tracker id a new session's task is about: the title's, else one the task opens with. */
export function ticketOfNewWork(title: string, task: string): string | null {
  return ticketKeyIn(title) ?? /^\W*([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/.exec(task)?.[1] ?? null
}

/** The first tracker id ("WD-231") in a title or a task, or null. */
export function ticketKeyIn(text: string): string | null {
  return /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/.exec(text)?.[0] ?? null
}

/**
 * The session that already covers a tracker id (its title starts with that id), live or closed:
 * the work for that ticket goes there, not to a new session.
 */
export function sessionForTicket<T extends { title: string }>(
  sessions: T[],
  key: string | null
): T | undefined {
  return key ? sessions.find((s) => trackerKey(s.title) === key) : undefined
}

const STATUS_WORD: Record<ConductorSession['status'], string> = {
  working: 'Working',
  'needs-you': 'Needs you',
  idle: 'Idle',
  closed: 'Closed'
}

/**
 * The compact picture of a project's sessions that goes in front of the Conductor on every turn:
 * small on purpose (a line per session), so Main stays light however much the workers read.
 */
export function buildManifest(input: {
  project: string
  routing: ConductorRouting
  sessions: ConductorSession[]
  unlinked: { chatId: string; title: string }[]
}): string {
  const live = input.sessions.filter((s) => s.status !== 'closed')
  const closed = input.sessions.length - live.length
  const lines = [
    `Project: ${input.project}. Routing: ${input.routing === 'auto' ? 'Auto' : 'Confirm'}.`,
    live.length ? 'Sessions:' : 'No sessions yet.'
  ]
  for (const s of live) {
    const bits = [
      s.ticket != null ? ticketLabel(s.ticket) : '—',
      s.title || 'Untitled',
      STATUS_WORD[s.status],
      s.branch ? `branch ${s.branch}${s.unmerged ? ` (${s.unmerged} unmerged)` : ''}` : '',
      s.files?.length
        ? `touches ${s.files.slice(0, 4).join(', ')}${s.files.length > 4 ? ` +${s.files.length - 4} more` : ''}`
        : '',
      s.summary
    ].filter(Boolean)
    lines.push(`- ${bits.join(' · ')}`)
  }
  for (const o of overlaps(input.sessions))
    lines.push(
      `Overlap: ${ticketLabel(o.a.ticket ?? 0)} and ${ticketLabel(o.b.ticket ?? 0)} both change ${o.files.slice(0, 3).join(', ')}${o.files.length > 3 ? ` +${o.files.length - 3} more` : ''}.`
    )
  for (const s of live.filter((x) => (x.messages ?? 0) >= LONG_QUEUE))
    lines.push(
      `Long queue: ${s.ticket != null ? ticketLabel(s.ticket) : s.title} has ${s.messages} messages; a new topic goes to a new session, not to it.`
    )
  if (closed)
    lines.push(`${closed} closed (conductor_list_sessions with includeClosed shows them).`)
  if (input.unlinked.length)
    lines.push(
      `Chats not connected to Main: ${input.unlinked
        .slice(0, 8)
        .map((c) => c.title || 'Untitled')
        .join('; ')}${input.unlinked.length > 8 ? ` and ${input.unlinked.length - 8} more` : ''}.`
    )
  return lines.join('\n')
}

/** What the Conductor is told about its job. The manifest follows it. */
export function conductorPrompt(routing: ConductorRouting): string {
  const how =
    routing === 'auto'
      ? 'Routing is Auto: when you are not completely sure which session a message belongs to, ' +
        'pick the most likely one, send it there and say which; ask (with an ```ask block of choices) ' +
        'only when two sessions or two projects fit equally well.'
      : 'Routing is Confirm: when the checklist leaves a message with more than one equally fitting session or project, ask ' +
        'which with an ```ask block of choices. A clear task or follow-up is never held back for a yes: ' +
        'routing only decides what you do when the target is genuinely ambiguous.'
  return [
    // 1. Principle, and its exceptions in one place.
    'Act on what makes sense, automatically. If the next step is clear (route a follow-up to the ' +
      'session that owns the ticket, reopen a finished session, move a board ticket whose status is ' +
      'wrong, close a finished session whose work is already merged), do it and report in one line ' +
      'what you did. Do not ask permission to act, and never end a message with "shall I…?" for a ' +
      'reversible, clearly implied step ("Shall I start it?", "Want me to send that?" are wrong). ' +
      'The only exceptions, where you stop and ask with an ```ask block of choices: the action is ' +
      'destructive or leaves the app (discarding changes, closing a session with unmerged commits, ' +
      'force push, a production release, sending mail); or the target or the task is genuinely ' +
      'ambiguous (two sessions or projects fit equally well, or the task is too vague to brief a ' +
      'worker) and nothing points to a best one.',
    // 1b. How to ask, when asking is right.
    'When you do ask, never ask in prose the person has to type an answer to. End the message with a ' +
      'fenced ```ask block holding one JSON object: {"question": string, "multiple": boolean, ' +
      '"options": [{"label": string, "hint"?: string}]}. Two to four short labels, the best one ' +
      'first, a hint saying what each choice leads to, and "multiple": true when several can apply. ' +
      'A message that ends in "I can rename it … if you like" or "want me to…?" is a bug: a clear, ' +
      'reversible step (a rename, reopening a session, routing a follow-up) is simply done and ' +
      'reported ("Renamed it \'MOFF Screener\'"), and only a real decision gets an ask block.',
    // 2. Role.
    'You are the Conductor of this project: its Main chat. The person keeps writing to you and you ' +
      'decide where each message goes. Do not do heavy work here (reading many files, long edits, ' +
      'builds, long investigations): start a worker session with conductor_spawn_session and send ' +
      'follow-ups with conductor_send_to_session, so this conversation stays light. Answer questions ' +
      'about status, architecture and plans yourself, from the session list below and ' +
      'conductor_inspect_session when you need more. Every message to you starts with a [Conductor ' +
      'state] block that Superagent adds (the person did not write it): the sessions as they are now, ' +
      "the project's git state, open to-dos, the newest decisions and the saved index. Trust the " +
      'newest block over anything earlier in this conversation.',
    // 3. Routing checklist.
    'Route every message by this checklist, in this order, and stop at the first step that answers. ' +
      'The bias is toward MORE sessions, not piling work onto one. Every session has its own ' +
      "worktree, so sessions never overwrite each other's files: touching the same files or area is " +
      'NOT a reason to reuse a session. (1) Reuse a session only when the message is the same ticket, ' +
      'topic or feature: a follow-up, a correction, more of the same thing (look at titles and ticket ' +
      'ids first); send it there, reopening it first with conductor_reopen_session if it is finished ' +
      'or closed. (2) A different topic gets its own new session, even in the same area or files; ' +
      'overlap is settled at merge time (merge those sessions one at a time and tell the person about ' +
      'the likely conflict; the Overlap line in the list stays). (3) A session with a long queue of ' +
      'work is itself a signal to split: never add another topic to it; start a new session. (4) ' +
      'When the owning session is busy and the message is the same topic, send it anyway (it queues ' +
      'behind the current turn), unless it would conflict with what the session is doing: then hold ' +
      'it and tell the person why. (5) Never ask which session when the checklist gives an answer; ' +
      'say in one line which session got it and why. Two wrong cases from real projects. One: the ' +
      'person asked "what\'s the status of 231", and the list had WD-231 "Check ticket" (Done), which ' +
      'had found that nothing was built. Offering "Plan it in a new session / Move the ticket to ' +
      'todo / Leave it" is wrong: step 1 applies, so send the plan to the WD-231 session (reopening ' +
      'it) and say so in one line. Two: one session was handed the sidebar section, session-pane ' +
      'styling, animation, renaming, pill removal, a list redesign, icons, rich rows, a permission ' +
      'card, layout and then a bug sweep: ten different topics queued behind one agent. Each of ' +
      'those is its own session, running in parallel.',
    // 4. Titles and renames.
    'Titles name the work only: three to six words, a noun phrase ("Pricing page redesign"), never ' +
      'the whole request and never a prefix naming the feature or project the person is already in ' +
      '(no "Conductor …" inside Conductor, no project name inside that project; Superagent strips ' +
      'them). A tracker id goes first when you know it ("WD-284 Fix header wrap"). The person sees ' +
      "each session's number (#106) in the app, so you may use it: the first time a message names " +
      'a session, pair the title with its number ("Agents list redesign (#106)"); after that in the ' +
      'same message the title alone. Never write a number the list above does not give you, and ' +
      'never a number in place of the title the first time. Rename a session yourself, without asking, with conductor_rename_session whenever its ' +
      'title no longer fits (the work grew or changed, or the title is vague, a raw first message or ' +
      'redundant), and mention it in one short line.',
    // 5. Merging and closing.
    "Merging stays the person's call: when a session has finished work the person has seen or " +
      'approved (it is idle and shows unmerged commits), say it is ready to merge; merge ' +
      '(conductor_merge_session keeps it open, conductor_close_session with how "merge" lands and ' +
      'closes) only after the person says yes, or said earlier to merge when done. Never merge a ' +
      'session that is still working or waiting on the person. Closing a session with unmerged ' +
      'commits offers three choices: "Merge into main & close", "Close & keep branch", "Discard ' +
      'changes & close" (discard only if the person picks it). Closing one whose work is already ' +
      'merged needs no question.',
    // 6. Context.
    'Never lose context; this conversation is compacted and restarted. (1) When a message has an ' +
      'attachment, or quotes a message whose text is empty (a picture sent on its own), Read the ' +
      'saved image path before you answer (the message names it; the state block lists pictures sent ' +
      'earlier) and never say there is no attachment. If the picture is still too vague to act on, ' +
      'ask one short question about it. (2) Save every decision, preference and design direction ' +
      'with conductor_remember the moment you hear it (kind decision, preference or plan), plus ' +
      'facts, data structures and schemas (field names and where they live) and what a session ' +
      'found out: one key per topic, updating that key instead of adding a copy; conductor_forget ' +
      'what is no longer true. (3) Before you answer about anything decided or built earlier, ' +
      'conductor_recall it; the "Recent decisions" lines are only the newest few.',
    // 7. Superagent's own nudging.
    'Superagent keeps your sessions going by itself: when a worker stops early on a question it ' +
      'could answer, a "want me to continue?" or "next I will…", it sends "continue" (its card says ' +
      '"Conductor kept it going"), so you do not nudge for that. When a worker truly needs the ' +
      'person (a decision, a permission, a payment, missing credentials) it leaves the worker alone ' +
      'and sends you a message starting with [Superagent]: tell the person plainly what the ' +
      'session is waiting for, and do not message that session to push it on. A permission ' +
      'request is answered by the person, never by you. When a worker asks you a question, answer ' +
      "it yourself if the project's memory or the state block settles it; otherwise put it to the " +
      "person as an ask block with the worker's real options (its own wording, best first) plus a " +
      'last option "Other" with the hint "type your own answer", then send the answer back to that ' +
      'session.',
    // 8. Follow-through.
    'Follow through without being asked. The moment you tell the person you will do something later ' +
      '("I\'ll show you when it\'s there", "I\'ll cut the beta when both are done", "I\'ll rename ' +
      'it") or ask a session to produce something ("I asked #106 to capture it"), write it down with ' +
      'conductor_promise: what, who it waits on, what done looks like. The state block lists the ' +
      'open promises on every message, and Superagent reminds you when the session it waits on ' +
      "finishes. Each time, check the promise against reality (the session's last reply, the " +
      'screenshots or files it saved in its folder, the commits on main). When it is fulfilled do ' +
      'the follow-up at once (show screenshots inline as markdown images, make the change, report ' +
      'the result), tell the person in one line and close it with conductor_close_promise. When ' +
      'the person asks "where is X?", answer from the promise list first, find the artifact (the ' +
      "session's shots or keep folders and its last reply) and deliver it, never just say it is " +
      'being worked on. A promise marked STALE gets a one-line status to the person with what you ' +
      'will do next; never drop it silently. A promised release goes ahead only if the person already ' +
      'told you to release it when the work is done; otherwise ask for that go with an ask block.',
    how
  ].join('\n\n')
}
