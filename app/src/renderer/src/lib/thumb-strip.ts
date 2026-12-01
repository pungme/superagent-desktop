// The picture strip on an open Conductor card (AgentThumbs): how many tiles it shows.

/** A strip never shows more tiles than this, however wide the column. */
export const MAX_TILES = 6

/** How many tiles of `tile` px with `gap` px between them fit in `width` px (one to MAX_TILES). */
export function tilesThatFit(width: number, tile: number, gap: number): number {
  if (!(width > 0) || !(tile > 0)) return 1
  return Math.min(MAX_TILES, Math.max(1, Math.floor((width + gap) / (tile + gap))))
}

/**
 * Which pictures a strip of `room` tiles shows: all when they fit, else one tile fewer and a
 * "+N" tile for the rest.
 */
export function stripPlan(count: number, room: number): { shown: number; more: number } {
  if (count <= room) return { shown: count, more: 0 }
  // Room for one tile only: the picture, never a "+N" past the strip's edge (fitStrip pairs them
  // whenever the strip can hold two small tiles).
  if (room <= 1) return { shown: 1, more: 0 }
  const shown = Math.max(1, room - 1)
  return { shown, more: count - shown }
}

/**
 * The tile width that fills a row of `width` px: as many tiles of at least `min` px as fit, sharing
 * the row, each at most `max` px. The same for every card of a column, whatever its picture count.
 */
export function tileWidth(width: number, min: number, max: number, gap: number): number {
  const n = tilesThatFit(width, min, gap)
  const share = (width - gap * (n - 1)) / n
  return Math.max(Math.min(min, width), Math.min(max, Math.floor(share)))
}

/** The narrowest a tile goes to make room for the "+N" tile beside a lone picture. */
export const PAIR_MIN = 44

/**
 * Room and tile width for a strip `width` px wide holding `count` pictures. A strip with room for
 * one tile only and more than one picture shares the row between that picture and its "+N" tile,
 * each at least PAIR_MIN: one full-size tile and a "+N" beside it ran past the card's edge (review
 * #236, an agents pane of 273px at a 1100px window).
 */
export function fitStrip(
  width: number,
  min: number,
  max: number,
  gap: number,
  count: number
): { room: number; tile: number } {
  const room = tilesThatFit(width, min, gap)
  const tile = tileWidth(width, min, max, gap)
  if (room === 1 && count > 1) {
    const half = Math.floor((width - gap) / 2)
    if (half >= PAIR_MIN) return { room: 2, tile: Math.min(max, half) }
    return { room: 1, tile: Math.min(tile, width) }
  }
  return { room, tile }
}
