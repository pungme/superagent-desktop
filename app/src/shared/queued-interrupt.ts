/**
 * The Conductor is never stuck behind one step (2026-12-11, the person saw "Working 815s · Your 12
 * messages wait for this step" on one Terminal command while their messages queued, and said
 * "conductor should never be stuck like this"). A step of Main's that outlasts the person's waiting
 * message is moved to the background, so the message is read at once and the step runs on (2026-12-23:
 * "fixed?" had cost a Conductor its test build). Only a step that cannot move is cut, and Main is told
 * which one (`cutStepNote`). Other chats keep the "Stop and answer" button only.
 */
export const MAIN_AUTO_INTERRUPT_MS = 30_000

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
  /(^|__)conductor_(?:(?:spawn|send_to|merge|close|reopen|rename|adopt)_session|answer_ask|start_held|hand_to_project|delete_sessions|(?:quick_)?review|stop_processes)$/.test(
    name ?? ''
  )
export const ACT_STEP_MAX_MS = 90_000

/** Why a run was cut or its step moved, for agents.log. */
export type CutWhy = '30s-rule' | 'answer-button' | 'cmd-enter' | 'stop' | 'phone' | 'dot'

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

/** The quiet line for a pause or stop of ours, or null. Chats saved before 2026-12-23 hold the older words. */
export function pauseLineOf(text: string | undefined): string | null {
  if (text === '⏹ Interrupted — picking up your message.') return PAUSED_LINE
  if (text === '⏹ Interrupted.') return STOPPED_LINE
  return text === MOVED_LINE || text === PAUSED_LINE || text === STOPPED_LINE ? text : null
}

/** One call that was open when its turn was cut, in the order Claude made them (it runs them one by one). */
export interface CutCall {
  /** What it was: the command, or the tool with the agent it named and its words. */
  what: string
  /** It acts on an agent: Superagent knows whether it ran (main/acting-calls.ts). */
  acting?: boolean
  /** Its answer, when it ran to the end. */
  answer?: string
  /** It had been started. Only known for an acting call. */
  began?: boolean
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max)

/**
 * Said to a Conductor in front of the message its step was cut for: what it lost, and to take it up again.
 * An order to an agent is named with whether it went out: one that never ran is sent once more, one that
 * did is never repeated (2026-12-24: a send waiting behind a deploy read "rejected", like a refusal).
 */
export function cutStepNote(step: string | CutCall[]): string {
  const calls = typeof step === 'string' ? [{ what: step } as CutCall] : step
  const work = calls.filter((c) => !c.acting)
  const orders = calls.filter((c) => c.acting)
  const lines: string[] = []
  if (work.length) {
    lines.push(
      `[Superagent: the step you were running was cut to pass on the person's message: ${oneLine(work[0].what, 600)}`,
      ...work.slice(1, 6).map((c) => `Called with it, and it did not finish either: ${oneLine(c.what, 200)}`),
      'Answer the message first. Then, unless it changes the plan, start that step again: it did not finish. If it changes something outside this Mac, check first how far it got.'
    )
  } else lines.push("[Superagent: your turn was cut to pass on the person's message. Answer the message first.")
  for (const c of orders.slice(0, 8)) {
    const what = oneLine(c.what, 240)
    if (c.answer !== undefined) lines.push(`This one DID go through, do not repeat it: ${what} (answer: ${oneLine(c.answer, 160)})`)
    else if (c.began) lines.push(`This one had started and its answer had not come: ${what}. Look at the agent first (conductor_inspect_session); repeat it only if it did not arrive.`)
    else lines.push(`This one never ran, the person did not refuse it: ${what}. Unless the message changes the plan, do it again, once.`)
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
