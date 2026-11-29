import { ipcMain } from 'electron'
import { kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'
import { buildMenu } from './menu'
import { cleanAccelerator, DEFAULT_SIDEBAR_KEY, sidebarKeyFrom } from '../shared/shortcuts'

/**
 * The key that folds the sidebar, stored per Mac. The View menu item carries it
 * (menu accelerators work wherever focus is, even in a native pane), so a change
 * rebuilds the menu on the spot: no restart.
 */
const KEY = 'app.sidebarKey'

export function sidebarKey(): string {
  return sidebarKeyFrom(kvGet(KEY))
}

export function setSidebarKey(accelerator: string | null): string {
  // null, or one that is not a usable shortcut: back to the default.
  const clean = accelerator === null ? null : cleanAccelerator(accelerator)
  kvSet(KEY, clean && clean !== DEFAULT_SIDEBAR_KEY ? clean : '')
  buildMenu()
  const now = sidebarKey()
  broadcastToWindows('app:sidebar-key', now)
  return now
}

export function registerSidebarKeyIpc(): void {
  ipcMain.handle('app:sidebar-key', () => sidebarKey())
  ipcMain.handle('app:set-sidebar-key', (_e, accelerator: string | null) =>
    setSidebarKey(typeof accelerator === 'string' ? accelerator : null)
  )
}
