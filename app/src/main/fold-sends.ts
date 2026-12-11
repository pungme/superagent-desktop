import { describeNotice, isSystemNotice, type NoticeKind } from '../shared/system-notice'

/**
 * Folding a quick burst of messages into one turn.
 *
 * Two messages sent back to back used to reach the agent as two separate user
 * messages on its stdin, and it answered each — two replies to what the person
 * meant as one thought. The fix lives here, in main, on the single path the
 * Mac window, the phone, and its held-until-idle queue all take (sendToAgent).
 *
 * The rule:
 *  - A message to a chat that is idle is HELD for FOLD_WINDOW_MS. Another
 *    message arriving inside that window joins it, and each join restarts the
 *    window, up to FOLD_MAX_MS from the first. When the window ends, the agent
 *    gets everything held as ONE message.
 *  - A message to a chat whose turn is already running is written at once (the
 *    agent picks it up at its next step, as before).
 *  - A message that answers a question the agent asked (a choice button, a card)
 *    is never held and never folded: whatever is held goes out first, then it.
 *
 * Each message still announces itself (its own bubble, its own log entry) the
 * moment it is sent; only the write to the agent is shared. Nothing is
 * reordered or dropped: parts stay in arrival order.
 */

/** Quiet time after the latest message before the held ones go out. */
export const FOLD_WINDOW_MS = 1000
/** The longest the first message of a burst is held, however many follow. */
export const FOLD_MAX_MS = 3000

/**
 * Superagent's own agent-event notices to the Conductor (finished, ready, needs-you, watch, stalled,
 * promise, heartbeat…) used to stand alone: five events in a minute were five separate turns and five
 * separate messages, each repeating the others (2026-12-11, the Windows work: installer, Git, landing
 * page, review). They now fold into one turn with a longer quiet window.
 */
export const NOTICE_WINDOW_MS = 4000
export const NOTICE_MAX_MS = 15000

const FOLDABLE_NOTICE_KINDS: ReadonlySet<NoticeKind> = new Set([
  'needs-you',
  'stopped',
  'ready',
  'no-evidence',
  'review-needed',
  'verdict',
  'overlap',
  'promise',
  'finished',
  'keep-going',
  'watch',
  'heartbeat',
  'stalled-work'
])

/** A routine agent-event notice that may wait a few seconds to join the next one. */
export function isFoldableNotice(text: string): boolean {
  if (!isSystemNotice({ text, source: 'superagent' })) return false
  return FOLDABLE_NOTICE_KINDS.has(describeNotice(text).kind)
}

/** The quiet window and the cap for what is held: notices alone wait longer than the person's words. */
export function windowsFor(allNotices: boolean): { windowMs: number; maxMs: number } {
  return allNotices
    ? { windowMs: NOTICE_WINDOW_MS, maxMs: NOTICE_MAX_MS }
    : { windowMs: FOLD_WINDOW_MS, maxMs: FOLD_MAX_MS }
}

/** Added after several notices folded into one turn. */
export const FOLDED_NOTICES_NOTE =
  '[Superagent] The updates above arrived together. Answer them in ONE reply: group by topic (one short status per topic, related agents together, what happens next), never one paragraph per update, nothing repeated from your last message. Reply exactly [quiet] if nothing is new for the person.'

export type FoldAction =
  /** Write this message now, with whatever is held flushed ahead of it. */
  | 'write-now'
  /** Start holding: nothing is held yet and the chat is idle. */
  | 'hold'
  /** Join what is held and restart the window. */
  | 'fold'
  /** The held burst has reached its cap: flush it, then hold this one fresh. */
  | 'flush-then-hold'

export function decideFold(input: {
  /** An answer to an ask, or any send that must stand alone. */
  standalone: boolean
  /** The chat's turn is running (read BEFORE this message announces itself). */
  turnRunning: boolean
  /** Something is already held for this chat. */
  held: boolean
  /** How long the oldest held message has waited. */
  heldForMs: number
  /** The cap that applies to what is held (default: the person's burst cap). */
  maxMs?: number
}): FoldAction {
  if (input.standalone) return 'write-now'
  if (input.held) return input.heldForMs >= (input.maxMs ?? FOLD_MAX_MS) ? 'flush-then-hold' : 'fold'
  if (input.turnRunning) return 'write-now'
  return 'hold'
}

export interface FoldPart {
  text: string
  images: { mediaType: string; data: string }[]
  paths: string[]
}

/** Several held messages as the single one the agent receives. */
export function mergeParts(parts: FoldPart[]): FoldPart {
  return {
    text: parts
      .map((p) => p.text)
      .filter((t) => t.length > 0)
      .join('\n\n'),
    images: parts.flatMap((p) => p.images),
    paths: parts.flatMap((p) => p.paths)
  }
}

const INTERJECTION_OPENING = '[The user sent this WHILE you are still working on the previous request.'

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

/**
 * Whether a message is a pick from an open ask block: the text is one of its option labels, or
 * several of them joined the way a multi-choice sends them (", ", " · ", newlines). The phone
 * sends a tapped option as plain `chat.send` text, so this is how main knows it must stand alone.
 * Free text typed under "Other…" cannot be told from any typed message and may fold.
 */
export function answersAsk(
  spec: { options: { label: string }[] } | null | undefined,
  text: string
): boolean {
  if (!spec?.options?.length) return false
  const norm = (t: string): string => t.trim().replace(/\s+/g, ' ').toLowerCase()
  const labels = new Set(spec.options.map((o) => norm(o.label)).filter(Boolean))
  const whole = norm(text)
  if (!whole) return false
  if (labels.has(whole)) return true
  const pieces = text
    .split(/\s*(?:,|·|\n)\s*/)
    .map(norm)
    .filter(Boolean)
  return pieces.length > 1 && pieces.every((x) => labels.has(x))
}
