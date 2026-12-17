import { normalKeyCombo, SENDS_REASON, QUITS_REASON, QUITS_FRONT_REASON } from './computer-use'

/**
 * The timed review pause (the Dot's style): before a lower-tier risk the person
 * sees what is about to happen with a short countdown, and can Cancel or say
 * "Do now". It proceeds on its own only for the two classes named here.
 * Permanent delete, Empty Trash, payments, credentials and logout / restart
 * keep the blocking ask (computer-use.ts riskyControl / riskyShortcut).
 */

export const PAUSE_DEFAULT_MS = 4000
export const PAUSE_MIN_MS = 1000
export const PAUSE_MAX_MS = 15_000

/** A pause length from a setting, kept inside what makes sense. */
export function clampPauseMs(ms: number | null | undefined): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return PAUSE_DEFAULT_MS
  return Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, Math.round(ms)))
}

/** Whether a risk's reason belongs to the tier that gets a countdown. */
export function isPauseReason(reason: string | null | undefined): boolean {
  return reason === SENDS_REASON || reason === QUITS_REASON || reason === QUITS_FRONT_REASON
}

/**
 * Apps where ⌘↩ (and Mail's ⇧⌘D) sends what is being written: mail and chat.
 * Matched on the bundle id's start.
 */
const SENDING_APPS = [
  'com.apple.mail',
  'com.apple.MobileSMS',
  'com.tinyspeck.slackmacgap',
  'com.microsoft.Outlook',
  'com.microsoft.teams',
  'ru.keepcoder.Telegram',
  'net.whatsapp.WhatsApp',
  'com.hnc.Discord',
  'com.readdle.smartemail',
  'com.google.Chrome.app.', // Gmail / chat web apps installed as apps
  'com.apple.iChat'
]

/**
 * Chat apps where a plain Return sends (Mail's Return is a new line, so it is not here).
 * Typing a Return into one, or pressing it, is a Send by another road.
 */
const SEND_ON_RETURN = [
  'com.apple.MobileSMS',
  'com.tinyspeck.slackmacgap',
  'com.microsoft.teams',
  'ru.keepcoder.Telegram',
  'net.whatsapp.WhatsApp',
  'com.hnc.Discord',
  'com.apple.iChat'
]

/** Whether pressing Return, or typing text with a line break in it, sends in the app in front. */
export function returnSends(frontBundleId: string | null | undefined): boolean {
  if (!frontBundleId) return false
  const id = frontBundleId.toLowerCase()
  return SEND_ON_RETURN.some((p) => id.startsWith(p.toLowerCase()))
}

/** The reason for a key combo that sends in the app in front, or null. */
export function sendShortcutReason(
  combo: string,
  frontBundleId: string | null | undefined
): string | null {
  if (!frontBundleId) return null
  const id = frontBundleId.toLowerCase()
  if (!SENDING_APPS.some((p) => id.startsWith(p.toLowerCase()))) return null
  const k = normalKeyCombo(combo)
  if (k === 'cmd+return' || k === 'cmd+enter') return SENDS_REASON
  if ((k === 'return' || k === 'enter') && returnSends(frontBundleId)) return SENDS_REASON
  if (k === 'cmd+shift+d' && id.startsWith('com.apple.mail')) return SENDS_REASON
  return null
}

/**
 * What to do with a risk: 'pause' (countdown, proceeds when it runs out),
 * 'ask' (blocking yes, today's behaviour) or 'none'. Anything unsure asks.
 */
export function reviewMode(opts: {
  reason: string | null
  alwaysAsk: boolean
  /** A countdown can be shown (the dot is on screen). */
  canShow: boolean
  /** The front app is off limits, or the control reads like a login, password or card: always ask. */
  sensitive?: boolean
}): 'pause' | 'ask' | 'none' {
  if (!opts.reason) return 'none'
  if (opts.alwaysAsk || opts.sensitive || !opts.canShow || !isPauseReason(opts.reason)) return 'ask'
  return 'pause'
}

/** What the countdown says. */
export function pauseText(what: string, reason: string): string {
  return `${what}: it ${reason}.`
}

/** Words that put a control in the credentials class, whatever app it is in. */
export function looksSensitive(text: string): boolean {
  return /password|passcode|passkey|sign[ -]?in|log[ -]?in|credential|credit card|card number|payment|\bpay\b|keychain|2fa|verification code/i.test(
    text
  )
}
