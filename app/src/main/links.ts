import { app, ipcMain, shell } from 'electron'
import { isWebLink } from '../shared/link-open'

/**
 * Links the person clicks in the window (shared/link-open.ts decides where).
 * The window shows web links in its own pane; these are the ways out to the
 * Mac's default browser: ⌘-click and the link's right-click menu
 * (appContextTemplate in browser.ts).
 *
 * Only http(s) is handed to the system here: anything else (a deep link, a
 * file) never comes through these channels, so a page cannot use them to run
 * an app's URL scheme.
 */

/** Test runs record instead of opening the person's real browser (COVE_USER_DATA). */
const opened: string[] = []
export const openedExternally = (): string[] => [...opened]

export function openInSystemBrowser(url: string): boolean {
  if (!isWebLink(url)) return false
  if (!app.isPackaged && process.env.COVE_USER_DATA) {
    opened.push(url)
    return true
  }
  void shell.openExternal(url)
  return true
}

export function registerLinkIpc(): void {
  ipcMain.on('link:open-external', (_e, url: string) => {
    openInSystemBrowser(String(url))
  })
  ipcMain.handle('link:opened-externally', () => openedExternally())
}
