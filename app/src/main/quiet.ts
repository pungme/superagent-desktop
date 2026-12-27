import { app, BaseWindow, BrowserWindow, Notification } from 'electron'

/**
 * Tests that must not disturb whoever is using the Mac (COVE_E2E_QUIET=1): the
 * app runs with no window on screen, no Dock icon, no menu-bar icon, no
 * notifications, and never takes focus. Playwright drives the page over CDP,
 * which works the same on a hidden window. External browsers (Brave) run
 * headless too — see external-browser.ts.
 *
 * Done here, once, rather than at each of the dozen places that show or focus
 * something: a test run that pops one window has already failed at its job.
 */
export const QUIET = process.env.COVE_E2E_QUIET === '1'

/** The real thing, kept for the one window a hidden run may still show (the dot). */
export const showInactiveForReal = BrowserWindow.prototype.showInactive

if (QUIET) {
  const noop = function (): void {}
  // A perf spec needs a window that draws, so it shows one for real, through BaseWindow's own
  // showInactive. Whatever it asks for, that window is fully transparent and lets clicks through
  // (it draws all the same). They used to be 2 % opaque, on top of everything: a ghost of another
  // Conductor over the person's own chat (2026-12-25, "theres a weird ghosting here?").
  const setOpacity = BaseWindow.prototype.setOpacity
  const showInactive = BaseWindow.prototype.showInactive
  BaseWindow.prototype.setOpacity = function (): void {
    setOpacity.call(this, 0)
  }
  BaseWindow.prototype.showInactive = function (): void {
    setOpacity.call(this, 0)
    this.setIgnoreMouseEvents(true)
    showInactive.call(this)
  }
  BrowserWindow.prototype.show = noop
  BrowserWindow.prototype.showInactive = noop
  BrowserWindow.prototype.focus = noop
  BrowserWindow.prototype.moveTop = noop
  BrowserWindow.prototype.maximize = noop
  // The sign-in window is a BaseWindow (two views in one), which BrowserWindow's own don't cover.
  BaseWindow.prototype.show = noop
  BaseWindow.prototype.focus = noop
  Notification.prototype.show = noop
  app.focus = noop as typeof app.focus
  void app.whenReady().then(() => app.dock?.hide())
}
