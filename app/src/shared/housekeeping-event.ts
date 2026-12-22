/**
 * A line the cleanup used to post into a Conductor's chat ("Freed the folder of 1 finished agent…",
 * "#12 … got a fresh folder…", "Cleaned up N old worktrees…"). Its id starts with `cleanup-`. They
 * are no longer written (2026-12-22, "This message is so confusing man"); the ones already stored
 * are sent to the phone as a `housekeeping` event, which it skips (an unknown kind) while the
 * numbering stays without a gap.
 */
export function isHousekeepingEvent(data: unknown): boolean {
  const d = data as { kind?: unknown; id?: unknown } | null
  return !!d && d.kind === 'assistant' && typeof d.id === 'string' && d.id.startsWith('cleanup-')
}
