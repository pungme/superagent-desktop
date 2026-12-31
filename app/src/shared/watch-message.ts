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
/** A kept key or a saved login: a kept "Always allow" does not count in such a turn, and none is given there. */
export const watchSecretWhy = (what: 'key' | 'login'): string =>
  `A message from your Apple Watch started this work. A Watch message is never a go to use a ${what}, so it asks you here, each time, also when you always allow it.`
