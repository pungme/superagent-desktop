/**
 * Opening a project's Conductor puts the keyboard in its message box (2026-12-01: "when select the
 * conductor can we default to text box focus please"). Only when nothing else holds the person's
 * typing: a rename field, a search box, Settings, an open dialog or menu keep their focus.
 */

/** Where focus sits while someone types, or a dialog / menu is open: never taken from. */
const BUSY_INSIDE =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], .modal, .settings'

/** Open anywhere on screen, these keep the keyboard even when focus has fallen to the page. */
const OPEN_OVERLAY = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '[role="menu"]',
  '.ctx-menu',
  '.dialog-backdrop',
  '.cmdk-backdrop',
  '.cal-modal-backdrop',
  '.skill-sheet-backdrop',
  '.skills-overlay',
  '.easy-send-menu-backdrop'
].join(', ')

function editable(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLInputElement) {
    // A checkbox, radio or button does not take typing.
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(
      el.type
    )
  }
  return el instanceof HTMLElement && el.isContentEditable
}

/**
 * May the Conductor's composer (`own`) take the keyboard now? Yes when focus is on the page, or on
 * whatever was clicked to get here (a sidebar row, a button); no while the person types somewhere
 * else or a dialog or menu is open.
 */
export function mayTakeFocus(own: HTMLElement | null, doc: Document = document): boolean {
  if (!own || !own.isConnected) return false
  const active = doc.activeElement
  if (active === own) return false
  // Only one on screen counts: some stay mounted hidden.
  for (const el of doc.querySelectorAll(OPEN_OVERLAY)) if (el.getClientRects().length) return false
  if (!active || active === doc.body || active === doc.documentElement) return true
  if (editable(active)) return false
  if (active.closest(BUSY_INSIDE)) return false
  return true
}

/**
 * Put the keyboard back in `el` after something finished (a message sent, a dictation cleaned up):
 * only when the person has not started typing in another field meanwhile.
 */
export function refocus(el: HTMLElement | null | undefined, doc: Document = document): boolean {
  if (!el || !el.isConnected) return false
  const active = doc.activeElement
  if (active && active !== el && editable(active)) return false
  el.focus()
  return true
}
