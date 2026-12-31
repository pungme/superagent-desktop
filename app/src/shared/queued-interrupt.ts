/**
 * The Conductor is never stuck behind one step (2026-12-11, the person saw "Working 815s · Your 12
 * messages wait for this step" on one Terminal command while their messages queued, and said
 * "conductor should never be stuck like this"). A step of Main's that outlasts the person's waiting
 * message is moved to the background, so the message is read at once and the step runs on (2026-12-23:
 * "fixed?" had cost a Conductor its test build). Only a step that cannot move is cut, and Main is told
 * which one (`cutStepNote`). Other chats keep the "Stop and answer" button only.
 */
export const MAIN_AUTO_INTERRUPT_MS = 30_000

/**
 * A shell step moves to the background much sooner than it would be cut: it loses nothing by it
 * (2026-12-25; one message in ten waited the full 30 s for its step).
 */
export const MAIN_MOVE_MS = 8000
export const shouldMoveEarly = (o: { conductorMain: boolean; waitedMs: number; waiting: number; tried: boolean; stepMs: number }): boolean =>
  o.conductorMain && !o.tried && o.waiting > 0 && o.waitedMs >= MAIN_MOVE_MS && o.stepMs >= STEP_GRACE_MS

export function shouldAutoInterrupt(o: {
  conductorMain: boolean
  /** Seconds the person's oldest waiting message has been waiting (not the step's age). */
  waitedMs: number
  waiting: number
  fired: boolean
  /** How long the step itself has run: the next call of one turn starts when the one before it ends. */
  stepMs?: number
}): boolean {
  return (
    o.conductorMain &&
    !o.fired &&
    o.waiting > 0 &&
    o.waitedMs >= MAIN_AUTO_INTERRUPT_MS &&
    (o.stepMs ?? STEP_GRACE_MS) >= STEP_GRACE_MS
  )
}

/**
 * What one look at the waiting step does: move it, end it, or nothing. Never two things: asked to move
 * and to end in one pass, the end was swallowed by the move under way and never came again (review 1 of
 * 278ac9a8: a step that began after 30 s of waiting). Ending it asks it to move first anyway (`answerNow`).
 */
export function stepRule(o: {
  conductorMain: boolean
  waitedMs: number
  waiting: number
  stepMs: number
  name: string
  moveTried: boolean
  cutFired: boolean
}): 'move' | 'cut' | null {
  if (mayCutStep(o.name) && shouldAutoInterrupt({ ...o, fired: o.cutFired })) return 'cut'
  if (!o.cutFired && shouldMoveEarly({ ...o, tried: o.moveTried })) return 'move'
  return null
}

/** A step gets this long before the rule looks at it: most end by themselves. */
const STEP_GRACE_MS = 5000

/** Whether the step the message waits for is allowed to be cut: a Main's step, never a permission wait. */
export const mayCutStep = (name: string): boolean => !/AskUserQuestion|ExitPlanMode|permission/i.test(name)

/**
 * A key box stays open for hours, long past the call that opened it: it says something about the running
 * step only while that step is the call itself.
 */
export const isKeyBoxStep = (name: string | undefined): boolean => /(^|__)ask_for_key$/.test(name ?? '')

/**
 * A Conductor's call that acts on an agent: an order sent, an agent started, closed or merged. Superagent
 * does it itself and finishes it even when Claude is cut, so cutting one loses only its answer, and Claude
 * reads "rejected" for an order that arrived. It is left to finish (0.1 s as a rule), up to ACT_STEP_MAX_MS.
 */
export const isActingStep = (name: string | undefined): boolean =>
  /(^|__)(?:app_send_message|app_new_chat)$|(^|__)conductor_(?:(?:spawn|send_to|merge|close|reopen|rename|adopt)_session|answer_ask|start_held|hand_to_project|delete_sessions|(?:quick_)?review|stop_processes)$/.test(
    name ?? ''
  )
export const ACT_STEP_MAX_MS = 90_000

/** Said where the message waits, once "Answer now" met such a call: it is left to finish. */
export function finishingLine(name: string): string {
  const what = /send_to_session$|send_message$|hand_to_project$|answer_ask$/.test(name)
    ? 'the send'
    : /merge_session$/.test(name)
      ? 'the merge'
      : 'this step'
  return `Finishing ${what} first.`
}

/** Why a run was cut or its step moved, for agents.log. */
export type CutWhy = '30s-rule' | 'early-move' | 'answer-button' | 'cmd-enter' | 'stop' | 'phone' | 'dot' | 'typed-stop' | 'silent-request'

/**
 * What came of ending a step so a message can be read (main/agent.ts `endStep`): `ended` it, and the
 * message is on its way in the same run; `waits`: this CLI could only do it by ending the background
 * work too, so nothing was ended; `approval`: the step waits for the person's yes; `end-run`: nothing
 * runs in the background, the run may be cut; `busy`: it is being ended or stopped already; `acting`:
 * the step acts on an agent and is about to finish (isActingStep).
 */
export type EndStep = 'ended' | 'waits' | 'approval' | 'end-run' | 'busy' | 'acting'

/** A step that just started cannot move yet (Claude 2.1.357: refused at 1.2 s, taken at 5 s). */
export const MOVE_RETRY_MS = 3000
export const MOVE_EVERY_MS = 500

/** Said under "Your message waits for this step" when the step cannot give way. One line in a narrow Conductor. */
export const WAITS_LINE = 'Stopping it would also end what runs in the background.'

/** Short: it must fit one line in a narrow Conductor, beside its time. */
export const MOVED_LINE = 'Answering you. The step keeps running meanwhile.'
export const PAUSED_LINE = 'Paused what it was doing to answer you.'
export const STOPPED_LINE = 'Stopped.'
/** What a Stop took back before the agent had read it: never silently. */
export function notReadLine(texts: string[]): string {
  const [first = ''] = texts
  const words = first.replace(/\s+/g, ' ').trim()
  const what = words ? `"${words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words}"` : 'your picture'
  const more = texts.length - 1
  return `Not read, because you pressed Stop: ${what}${more > 0 ? ` and ${more} more` : ''}. Send it again if you still want it.`
}
/** The agent was changed in the middle of a request. What matters first: beside an app the row is narrow. */
export const switchedLine = (to: string): string => `Not finished: you switched to ${to}.`
const SWITCHED = /^Not finished: you switched to [\w ]{1,40}\.$/

/** The quiet line for a pause or stop of ours, or null. Chats saved before 2026-12-23 hold the older words. */
export function pauseLineOf(text: string | undefined): string | null {
  if (text === '⏹ Interrupted — picking up your message.') return PAUSED_LINE
  if (text === '⏹ Interrupted.') return STOPPED_LINE
  if (text && SWITCHED.test(text)) return text
  return text === MOVED_LINE || text === PAUSED_LINE || text === STOPPED_LINE ? text : null
}

/**
 * One call that was open when its turn was cut, in the order it was made. `ran` is for a call that acts on
 * an agent (main/acting-calls.ts): 'never' only with proof, or an order that arrived would go out twice.
 */
export interface CutCall {
  /** What it was: the command, or the tool with the agent it named and its words. */
  what: string
  ran?: 'done' | 'failed' | 'began' | 'never' | 'unknown'
  /** What it answered, when it ran to its end. */
  answer?: string
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max)

const LOOK = 'Look first whether it arrived (conductor_inspect_session); repeat it only if it did not.'
/** Per outcome: what is said before the call, and after it. */
const ORDER_SAYS: Record<NonNullable<CutCall['ran']>, [string, string]> = {
  done: ['This one DID go through, do not repeat it', ''],
  failed: ['This one ran and answered with a failure, so do not count it as done', 'Read why before you try it again.'],
  began: ['This one had started and its answer had not come', LOOK],
  unknown: ['This one may have gone through, that is not known', LOOK],
  never: ['This one never ran, the person did not refuse it', 'Unless the message changes the plan, do it again, once.']
}
/** Orders told in full; the rest are only named, by outcome. */
const ORDERS_FULL = 8
const WORK_FULL = 6
const NAMED = 40

const names = (calls: CutCall[]): string =>
  calls.slice(0, NAMED).map((c) => oneLine(c.what, 60)).join('; ') +
  (calls.length > NAMED ? `; and ${calls.length - NAMED} more` : '')

/**
 * Said to a Conductor in front of the message its step was cut for: what it lost, and to take it up again.
 * An order to an agent is named with whether it went out: one that never ran is sent once more, one that
 * did is never repeated (2026-12-24: a send waiting behind a deploy read "rejected", like a refusal).
 */
export function cutStepNote(step: string | CutCall[]): string {
  const calls = typeof step === 'string' ? [{ what: step } as CutCall] : step
  const work = calls.filter((c) => !c.ran)
  const orders = calls.filter((c) => c.ran)
  const lines: string[] = []
  // Only the first call open was surely running; the ones made after it may still have been waiting.
  const running = calls[0]?.ran ? undefined : work.shift()
  if (running)
    lines.push(
      `[Superagent: the step you were running was cut to pass on the person's message: ${oneLine(running.what, 600)}`,
      'Answer the message first. Then, unless it changes the plan, start that step again: it did not finish. If it changes something outside this Mac, check first how far it got.'
    )
  else lines.push("[Superagent: your turn was cut to pass on the person's message. Answer the message first.")
  for (const c of work.slice(0, WORK_FULL))
    lines.push(`Called after it, not finished and perhaps never started: ${oneLine(c.what, 200)}`)
  if (work.length > WORK_FULL) lines.push(`Not finished either: ${names(work.slice(WORK_FULL))}`)
  for (const c of orders.slice(0, ORDERS_FULL)) {
    const [before, after] = ORDER_SAYS[c.ran!]
    const answer = c.answer === undefined ? '' : ` (answer: ${oneLine(c.answer, 160)})`
    lines.push(`${before}: ${oneLine(c.what, 240)}${answer}. ${after}`.trimEnd())
  }
  for (const [ran, [before, after]] of Object.entries(ORDER_SAYS)) {
    const more = orders.slice(ORDERS_FULL).filter((c) => c.ran === ran)
    if (more.length) lines.push(`${more.length} more. ${before.replace('This one', 'Each')}: ${names(more)}. ${after}`.trimEnd())
  }
  return lines.join('\n') + ']'
}

/**
 * Whether what just arrived is from the run this window cut (`cutId`): the CLI ends the cut turn with
 * one failed result and any message queued in it with a second, and only the first was expected. The
 * second read as an error of ours: "Send continue to retry", or a silent "continue" to the dying run,
 * which brought it back beside the new one (2026-12-22). `currentId` is null until the next run is up.
 */
export const fromCutRun = (cutId: string | null, currentId: string | null): boolean =>
  cutId !== null && (currentId === null || currentId === cutId)
