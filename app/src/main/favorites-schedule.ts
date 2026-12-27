import { ipcMain } from 'electron'
import { getDb, kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'
import {
  LAST_SWEEP_KEY,
  isFavorite,
  restoreFavorite,
  setFavorite,
  sweepFavorites,
  type FavoriteRow
} from './favorites'
import { FAV_AUTO_KEY, FAV_KEEP_KEY, favAutoOn, favKeepDays } from '../shared/favorites'

/**
 * The wiring of Favorites: the star over IPC, and the daily sweep (20 s after
 * launch, then every 30 minutes, adding once per calendar day). The settings are
 * the window's localStorage keys, mirrored into kv.
 */
const FIRST_MS = 20_000
const EVERY_MS = 30 * 60_000

function changed(): void {
  // The tree and the Favorites list (useAllChats) both follow this.
  broadcastToWindows('projects:changed', {})
}

export function runFavoritesSweep(now = Date.now()): ReturnType<typeof sweepFavorites> | null {
  try {
    const last = Number(kvGet(LAST_SWEEP_KEY))
    const res = sweepFavorites(getDb(), {
      now,
      lastSweepDay: Number.isFinite(last) && last > 0 ? last : null,
      auto: favAutoOn(kvGet(FAV_AUTO_KEY)),
      keepDays: favKeepDays(kvGet(FAV_KEEP_KEY))
    })
    if (res.sweptDay != null) kvSet(LAST_SWEEP_KEY, String(res.sweptDay))
    if (res.added.length || res.removed.length || res.touched.length) changed()
    return res
  } catch {
    // A busy or locked store: the next tick tries again.
    return null
  }
}

let timer: ReturnType<typeof setInterval> | null = null

export function startFavorites(): void {
  ipcMain.handle('chat:favorite', (_e, chatId: unknown, on: unknown) => {
    const id = String(chatId ?? '')
    if (!id) return false
    setFavorite(getDb(), id, Boolean(on))
    changed()
    return true
  })
  // Settings changed: a shorter keep takes effect now, turning it on adds yesterday's.
  ipcMain.handle('favorites:sweep', () => Boolean(runFavoritesSweep()))
  setTimeout(() => void runFavoritesSweep(), FIRST_MS)
  if (!timer) timer = setInterval(() => void runFavoritesSweep(), EVERY_MS)
}

/** For the chat's right-click menu. */
export function chatIsFavorite(chatId: string): boolean {
  try {
    return isFavorite(getDb(), chatId)
  } catch {
    return false
  }
}

export function toggleFavorite(chatId: string, on: boolean): void {
  setFavorite(getDb(), chatId, on)
  changed()
}

/** Undo: put back as it was, whoever had made it a favorite. */
export function putFavoriteBack(chatId: string, was: FavoriteRow): void {
  restoreFavorite(getDb(), chatId, was)
  changed()
}
