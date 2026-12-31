/**
 * The click a new tab came from, until that tab has shown a page: a link that opens a tab only to be a file is
 * the person's own download, and its row belongs to the page they clicked in.
 */
export interface Opener {
  /** The pane the link was in. */
  id: string
  at: number
  /** Their click or key, by its time. Null: none that was fresh, so a file from it has to ask. */
  gesture: number | null
}

export const OPENED_MS = 10_000

export function createTabOpeners(now: () => number = Date.now): {
  opened: (tabId: string, from: string, gesture: number | null) => void
  of: (tabId: string) => Opener | undefined
  /** The press behind the tab's first file; undefined: it was not opened from a page just now. */
  gestureOf: (tabId: string) => number | null | undefined
  forget: (tabId: string) => void
} {
  const all = new Map<string, Opener>()
  return {
    opened: (tabId, from, gesture) => void all.set(tabId, { id: from, at: now(), gesture }),
    of: (tabId) => all.get(tabId),
    gestureOf: (tabId) => {
      const o = all.get(tabId)
      return o && now() - o.at < OPENED_MS ? o.gesture : undefined
    },
    forget: (tabId) => void all.delete(tabId)
  }
}
