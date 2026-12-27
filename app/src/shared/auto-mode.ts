/**
 * What the old "Auto" / "Keep going" switch sent and was answered. "Until done"
 * (shared/keep-until-done.ts) took its place on 2026-12-27; kept so conversations from before still
 * draw those rounds as a chip and hide the sentinel.
 */
export const AUTO_DONE = 'AUTO_DONE'
export const AUTO_PROMPT =
  'Auto mode: is there anything else left to do on this task? If there is, do the next ' +
  'thing now. If you need a decision or something from me, ask me as a question (end with a ' +
  'question mark) and stop. If everything ' +
  `is finished, reply with exactly ${AUTO_DONE} and nothing else.`

/** Whether a reply is the agent saying it is finished. */
export function saidDone(reply: string): boolean {
  return (
    reply
      .trim()
      .split('\n')[0]
      ?.trim()
      .replace(/[.!*`]/g, '') === AUTO_DONE
  )
}
