/**
 * Releasing a conversation's claim on a simulator. A claim ("in use by <chat>") kept a device from
 * every clean-up for ever: on 2026-11-30 21 shut-down simulators all counted as in use by conversations
 * that were finished or closed. Pure: main/sim-cleanup.ts feeds it the facts.
 *
 * A claim goes when its device is not booted (a booted one is shut down first, by the reclaimer) and
 *  - its conversation is gone or closed, or
 *  - its agent finished (Done), or
 *  - its agent is not working, nothing shows the device, and the claim has not been used for IDLE_MS.
 */

export const CLAIM_IDLE_MS = 30 * 60_000

export interface Claim {
  udid: string
  chatId: string
  /** When the conversation last used the device (ms). */
  at: number
}

export function claimsToRelease(input: {
  claims: Claim[]
  booted: ReadonlySet<string>
  exists: (chatId: string) => boolean
  closed: (chatId: string) => boolean
  done: (chatId: string) => boolean
  generating: (chatId: string) => boolean
  /** A pane or phone is showing the device. */
  shown: (udid: string) => boolean
  now: number
  idleMs?: number
}): Claim[] {
  const idle = input.idleMs ?? CLAIM_IDLE_MS
  return input.claims.filter((c) => {
    if (input.booted.has(c.udid.toUpperCase()) || input.shown(c.udid)) return false
    if (!input.exists(c.chatId) || input.closed(c.chatId)) return true
    if (input.generating(c.chatId)) return false
    return input.done(c.chatId) || input.now - c.at > idle
  })
}
