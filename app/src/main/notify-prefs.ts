import { ipcMain } from 'electron'
import { notifyPrefs } from './hooks'
import { kvGet, kvSet } from './store'
import { broadcastToWindows } from './util'

/**
 * "Agent finished" and "Agent needs you" (Settings → General → Notifications). Kept here, not in the
 * window's storage, so the phone can change them while no window is open; hooks.ts and companion/push.ts
 * read `notifyPrefs`.
 */
export interface NotifyPrefs {
  done: boolean
  needsYou: boolean
}
const KEYS = { done: 'notify.done', needsYou: 'notify.needsYou' } as const
/** Where the window kept them until 2026-12-27; the mirror in the store still has the person's choice. */
const OLD = { done: 'cove.notifyDone', needsYou: 'cove.notifyNeedsYou' } as const
const NAMES = ['done', 'needsYou'] as const

/** `tell` false: the window that changed it knows already. */
export function setNotifyPrefs(patch: Partial<NotifyPrefs>, tell = true): NotifyPrefs {
  for (const name of NAMES) {
    const v = patch[name]
    if (typeof v !== 'boolean') continue
    notifyPrefs[name] = v
    kvSet(KEYS[name], v ? '1' : '0')
  }
  if (tell) broadcastToWindows('mac-settings:changed')
  return { ...notifyPrefs }
}

export function startNotifyPrefs(): void {
  for (const name of NAMES) notifyPrefs[name] = (kvGet(KEYS[name]) ?? kvGet(OLD[name])) !== '0'
  ipcMain.handle('notify:get', () => ({ ...notifyPrefs }))
  // hooks.ts puts it in force; this keeps it.
  ipcMain.on('notify:prefs', (_e, prefs: Partial<NotifyPrefs>) => setNotifyPrefs(prefs ?? {}, false))
}
