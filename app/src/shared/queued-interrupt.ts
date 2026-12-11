/**
 * The Conductor is never stuck behind one step (2026-12-11, the person saw "Working 815s · Your 12
 * messages wait for this step" on one Terminal command while their messages queued, and said
 * "conductor should never be stuck like this"). Main's tools are short lookups and calls; a step of
 * its that outlasts the person's waiting message is stopped by Superagent itself and the queued
 * words are sent at once, the same thing the "Stop and answer" button does. Other chats keep the
 * button only (a build or test run in an agent is real work).
 */
export const MAIN_AUTO_INTERRUPT_MS = 30_000

export function shouldAutoInterrupt(o: {
  conductorMain: boolean
  /** Seconds the person's oldest waiting message has been waiting (not the step's age). */
  waitedMs: number
  waiting: number
  fired: boolean
}): boolean {
  return o.conductorMain && !o.fired && o.waiting > 0 && o.waitedMs >= MAIN_AUTO_INTERRUPT_MS
}

/** Whether the step the message waits for is allowed to be cut: a Main's step, never a permission wait. */
export const mayCutStep = (name: string): boolean => !/AskUserQuestion|ExitPlanMode|permission/i.test(name)
