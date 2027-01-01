import type { BaseWindow, WebContents } from 'electron'

/**
 * What is taken out of an app's page and of every frame it makes, before any script there:
 * - WebRTC: its server names are looked up past the policy and the proxy, and a name that is only
 *   looked up (`<what it knows>.somebody.com`) already carries data out;
 * - the Mac's print window, the list of installed fonts, and writing the clipboard on a press.
 * Found by name, so what a newer engine adds to WebRTC goes too.
 */
export const TAKE_OUT = `(() => {
  for (const k of Object.getOwnPropertyNames(window))
    if (/^(webkit)?RTC|^queryLocalFonts$/.test(k)) delete window[k]
  const fixed = (on, k, value) => Object.defineProperty(on, k, { value, configurable: false, writable: false })
  fixed(window, 'print', () => undefined)
  // Held here: a page that changes these built-ins changes nothing below.
  const { apply } = Reflect, text = String, lower = String.prototype.toLowerCase
  const was = Document.prototype.execCommand
  fixed(Document.prototype, 'execCommand', function (name, ui, v) {
    const k = text(name), c = apply(lower, k, [])
    if (c === 'copy' || c === 'cut' || c === 'paste' || c === 'print') return false
    return apply(was, this, [k, ui, v])
  })
})()`

/**
 * Given to the engine itself (its debugging channel) and not to a preload: Electron runs no preload
 * in a blank frame that the page reaches in the moment it makes it. Resolves once it holds for
 * everything loaded from now on; rejects when it does not, and then nothing may be loaded.
 */
export async function takeOut(wc: WebContents, lost: () => void): Promise<void> {
  // The channel answers only once the page has a process.
  await wc.loadURL('about:blank')
  wc.debugger.attach('1.3')
  wc.debugger.on('detach', () => {
    if (!wc.isDestroyed()) lost()
  })
  await wc.debugger.sendCommand('Page.enable')
  await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: TAKE_OUT })
  // What an `<input type=file>` asks for comes to main (user-app-pick.ts); Electron's own window for
  // it needs what `disown` takes away.
  await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })
}

/**
 * No native pop-up for this page: Electron 39 ends the whole app (SIGSEGV) when a page brings up
 * the suggestions of a `<datalist>` while its window is not on screen: hidden, minimised, or the
 * unseen one of `checkApp` (AutofillPopupView::Show makes no widget there, SetItems uses it all the
 * same; fixed in a later Electron). A page needs no press for it, and when a window hides is not
 * ours to say, so it is not a question of when: a page whose contents name no owner window is
 * turned away before any of that (AutofillDriver::ShowAutofillPopup), whatever is in it.
 *
 * Attaching a view names the owner again: call this right after, in the same step. Throws when it
 * did not take, and then the page may not stay.
 */
export function disown(wc: WebContents): void {
  // Electron's own, and not in its types.
  const own = wc as WebContents & {
    _setOwnerWindow?: (w: BaseWindow | null) => void
    getOwnerBrowserWindow: () => unknown
  }
  own._setOwnerWindow?.(null)
  if (own.getOwnerBrowserWindow()) throw new Error('this page could still open native pop-ups')
}
