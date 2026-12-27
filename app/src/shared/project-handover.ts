/**
 * One Conductor handing the person's message to another project's Conductor (2026-12-19: the
 * person asked the superagent Conductor about opencrew's landing page; it tried a new chat in
 * opencrew, which sat silent for 300 s on an approval card, then an app_send_message card the person
 * declined: "should be smart enough to send to conductor").
 *
 * The message arrives in the other project's Main chat as the person's own words, its first line a
 * quiet marker saying where it came from. The marker is plain text so every surface (the window,
 * the phone, the model) reads it the same; the window draws it as a small label.
 */

const MARK = /^\[From the (.{1,80}?) Conductor\]\s*\n+/

/** The text that lands in the other project's Main chat. */
export function handoverText(fromProject: string, words: string): string {
  const from =
    fromProject
      .replace(/[\]\n\r]/g, ' ')
      .trim()
      .slice(0, 80) || 'other'
  return `[From the ${from} Conductor]\n\n${words.trim()}`
}

/** A handed-over message split into where it came from and the person's words, or null. */
export function parseHandover(text: string): { from: string; body: string } | null {
  const m = text.match(MARK)
  return m ? { from: m[1], body: text.slice(m[0].length) } : null
}

/** How recent the person's own message must be for a hand-off to carry their words. */
export const HANDOVER_PERSON_WINDOW_MS = 30 * 60_000

/**
 * Whether Main may hand a message on now: the person wrote to it lately (a hand-off carries their
 * words, so a turn woken by a report or a watch, with nobody asking, cannot start one), and that
 * message was not itself handed over by another Conductor (no ping-pong between projects).
 */
export function handoverAllowed(
  personMessages: readonly { text: string; ts: number }[],
  now = Date.now()
): { ok: true } | { ok: false; why: string } {
  const latest = personMessages[personMessages.length - 1]
  if (!latest || now - latest.ts > HANDOVER_PERSON_WINDOW_MS)
    return {
      ok: false,
      why: 'There is no recent message from the person to hand on. Only their own words go to another project.'
    }
  const handed = parseHandover(latest.text)
  if (handed)
    return {
      ok: false,
      why: `This message was handed to you by the ${handed.from} Conductor: work on it here, or tell the person in one line why it is not for this project. Do not send it back or on.`
    }
  return { ok: true }
}
