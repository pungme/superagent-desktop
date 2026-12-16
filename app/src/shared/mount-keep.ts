/**
 * Which projects the window keeps mounted while hidden (2026-12-16, "why are we using a lot of
 * ram?"). Every project opened or pre-warmed stayed mounted for the life of the window, each with
 * its chats, their transcripts and their pictures: on the real stores, visiting 8 Conductors took
 * the window from 610 to 1,093 MB, the JS heap unchanged (DOM, decoded pictures, layout). A hidden
 * project costs nothing to keep for a quick switch back, so the recent ones stay; the rest are let
 * go and mount again when opened (drawn from the tail first, ~150-400 ms).
 *
 * Never let go: the project on screen, one with a window in the split, one with a chat that is
 * busy (its agent lives in the mounted chat; unmounting hands a running turn to main, but there is
 * no reason to do it mid-turn). Pure: App.tsx gathers the facts.
 */

/** The most recently shown projects stay mounted whatever their age. */
export const KEEP_RECENT_PROJECTS = 3
/** A project shown (or warmed) this recently stays mounted. */
export const HIDDEN_KEEP_MS = 10 * 60_000
/** How often the window looks. */
export const MOUNT_KEEP_TICK_MS = 60_000

export interface KeepFacts {
  /** The project on screen. */
  active?: string
  /** Projects that must stay: a window in the split, a chat busy. */
  pinned: ReadonlySet<string>
  /** When each project was last on screen or warmed. */
  shownAt: Readonly<Record<string, number>>
  now: number
  keepRecent?: number
  keepMs?: number
}

/** The projects of `opened` to keep mounted, in their order. */
export function projectsToKeep(opened: readonly string[], f: KeepFacts): string[] {
  const keepRecent = f.keepRecent ?? KEEP_RECENT_PROJECTS
  const keepMs = f.keepMs ?? HIDDEN_KEEP_MS
  const recent = new Set(
    [...opened].sort((a, b) => (f.shownAt[b] ?? 0) - (f.shownAt[a] ?? 0)).slice(0, keepRecent)
  )
  return opened.filter(
    (id) =>
      id === f.active || f.pinned.has(id) || recent.has(id) || f.now - (f.shownAt[id] ?? 0) < keepMs
  )
}
