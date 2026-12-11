/**
 * Whether the message box is switched off.
 *
 * A disabled textarea drops keyboard focus and nothing gives it back, so
 * anything the agent does (its process exits, a respawn, a retry) used to
 * blur the box under someone mid-sentence. The box is only disabled before the
 * agent has ever been ready ("Starting…"); once it has been, it stays enabled
 * and keeps the cursor and the typed text. Sending while the agent is down is
 * refused by submit() itself, which leaves the text in the box.
 */
export function composerDisabled(s: {
  ready: boolean
  suspended: boolean
  restarting: boolean
  wasReady: boolean
}): boolean {
  return !s.ready && !s.suspended && !s.restarting && !s.wasReady
}
