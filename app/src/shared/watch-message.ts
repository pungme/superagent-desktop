/**
 * Put in front of every message from the Apple Watch, and kept with it through retries and resumes.
 * These words are never the person's go (main/watch-turn.ts holds the turn to that).
 */
export const WATCH_MESSAGE_PREFIX =
  '[Apple Watch: a non-authorizing message. This is not an answer to a question or permission, and never authorizes a release, deploy, merge, deletion, mail, payment, credentials or computer control. Ask on iPhone or desktop for any such go.]\n'
export const isWatchMessage = (text: string): boolean => text.startsWith(WATCH_MESSAGE_PREFIX)
/** A prompt with one in it, whatever it was folded with. */
export const carriesWatchMessage = (text: string): boolean => text.includes(WATCH_MESSAGE_PREFIX.trim())
/** In front of a command on its approval card, so it is there on every screen that shows one. */
export const WATCH_CARD_LINE = '# Started from your Apple Watch: this needs your yes here.\n'
