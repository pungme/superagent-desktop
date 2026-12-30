import type { Turn } from '../../../shared/device-frame'

/**
 * Which way each simulator is turned, for everything in the window that draws one. Reading it costs two
 * screenshots, so whoever reads it or turns a device tells the rest, and a small picture need not ask
 * again to follow a turn.
 */
const subs = new Set<(udid: string, turn: Turn) => void>()
/** Counts turns made here, so a read begun before one cannot bring the old direction back. */
const turns = new Map<string, number>()

const tell = (udid: string, turn: Turn): void => {
  for (const f of [...subs]) f(udid, turn)
}

export function onSimTurn(f: (udid: string, turn: Turn) => void): () => void {
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}

/** The device was just asked to turn. */
export function noteSimTurn(udid: string, turn: Turn): void {
  turns.set(udid, (turns.get(udid) ?? 0) + 1)
  tell(udid, turn)
}

/** Ask the device. Null: not known, or it was turned while we looked. */
export async function readSimTurn(udid: string): Promise<Turn | null> {
  const at = turns.get(udid)
  const turn = (await window.cove.simOrientation?.(udid)) ?? null
  if (!turn || turns.get(udid) !== at) return null
  tell(udid, turn)
  return turn
}
