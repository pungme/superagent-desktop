/**
 * The note in front of a message that arrives while the agent works. Its first sentence is how
 * transcript.ts, fold-sends.ts and lost-sends.ts know it, and no `]` may stand before its end.
 */
export const INTERJECTION_OPENING = '[The user sent this WHILE you are still working on the previous request.'

/**
 * Claude is asked for the answer BEFORE its next step: told only to "act on it now" it worked on and
 * the question went unanswered (2026-12-25, "whatis omit (cut) again?" then "bro answer me"). Short,
 * because a longer note between two steps reaches the chat as a summary (progress-update.ts).
 * Codex and Antigravity take "pause" literally: the steered message got a one-line answer and the
 * turn ended, over and over ("why do you keep stopping?"). They are told plainly to carry on.
 */
export function interjectionNote(provider: string | null | undefined): string {
  return provider === 'claude'
    ? `${INTERJECTION_OPENING} ` +
        'Reply to it FIRST, as plain text before your next tool call: one or two short sentences, under 150 characters. ' +
        'If an earlier message of theirs is still without an answer, answer that one too. If you must look something up, ' +
        'say so in a few words, look it up next and answer, just as short, before anything else. If it changes what you should do, act on ' +
        'that now rather than finishing the earlier plan unchanged. Then carry on in this same turn: a reply does not end the work.]\n\n'
    : `${INTERJECTION_OPENING} ` +
        'Do NOT end your turn because of it, and do not stop to reply to it. Take it into ' +
        'account and keep working on the task until it is done: if it asks something, ' +
        'answer in one line and carry straight on; if it changes the plan, follow the new ' +
        'plan. End your turn only when the work is finished or you truly need the user.]\n\n'
}

/** The person's message is in a request the agent has made since: it has been read, not yet answered. */
export const READ_LINE = 'Your message was read. No answer yet'
/** The agent makes room in a full conversation first (one to three minutes); nothing is read meanwhile. */
export const MAKING_ROOM_LINE = 'Tidying up its memory, your message is next'

/**
 * The window wraps a message sent while it believes a turn is running in a
 * "this is a course-correction" note. A message that main folds into a held
 * burst is not mid-turn — it is part of the turn about to start — so the note
 * would only mislead the agent. Takes it off; any other text is returned as is.
 */
export function stripInterjection(text: string): string {
  if (!text.startsWith(INTERJECTION_OPENING)) return text
  const end = text.indexOf(']\n\n')
  return end === -1 ? text : text.slice(end + 3)
}
