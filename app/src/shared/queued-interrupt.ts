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

/**
 * Whether what just arrived is from the run this window cut (`cutId`): the CLI ends the cut turn with
 * one failed result and any message queued in it with a second, and only the first was expected. The
 * second read as an error of ours: "Send continue to retry", or a silent "continue" to the dying run,
 * which brought it back beside the new one (2026-12-22). `currentId` is null until the next run is up.
 */
export const fromCutRun = (cutId: string | null, currentId: string | null): boolean =>
  cutId !== null && (currentId === null || currentId === cutId)

/** Add a message to what the next run is sent, unless this very message (its id, not its words) is there. */
export function queueOnce<T extends { id?: string }>(list: T[], item: T): boolean {
  if (item.id !== undefined && list.some((p) => p.id === item.id)) return false
  list.push(item)
  return true
}
