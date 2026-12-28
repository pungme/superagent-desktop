/**
 * A split changed on the phone while the Mac may have changed it too. The phone sends the windows it wants
 * and the ones it knew of (`was`); the rest of what the Mac has now was opened there, and stays.
 */
export interface MergeTile {
  ws: string
  chat: string
}

export const SPLIT_TILES = 8

export function mergeTiles<T extends MergeTile>(
  mac: { tiles: T[]; focus?: unknown; fr?: unknown },
  wanted: T[],
  /** Not told: the phone's list is the whole of it. */
  was?: string[]
): { tiles: T[]; focus: number; fr: unknown } | null {
  const on = (list: MergeTile[], chat: string): boolean => list.some((t) => t.chat === chat)
  const knew = was ?? mac.tiles.map((t) => t.chat)
  const tiles = [
    // Closed on the Mac meanwhile: it stays closed.
    ...wanted.filter((t) => on(mac.tiles, t.chat) || !knew.includes(t.chat)),
    // Opened on the Mac meanwhile.
    ...mac.tiles.filter((t) => !knew.includes(t.chat) && !on(wanted, t.chat))
  ]
  // Too few for a split, or too many: neither side's windows are dropped for the other's.
  if (tiles.length < 2 || tiles.length > SPLIT_TILES) return null
  const had = mac.tiles[Number(mac.focus) || 0]?.chat
  const at = tiles.findIndex((t) => t.chat === had)
  return {
    tiles,
    focus: at >= 0 ? at : Math.min(Number(mac.focus) || 0, tiles.length - 1),
    // The widths are per place: kept while the places are.
    fr: tiles.length === mac.tiles.length ? (mac.fr ?? null) : null
  }
}
