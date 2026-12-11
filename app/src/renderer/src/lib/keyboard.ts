import { cmdKey, ctrlKey } from './platform'
/**
 * Where the keyboard is, for the app's shortcuts (shared/shortcut-sheet.ts has the list and the
 * rules). A bare key never acts while text is being edited, except the few that say so (the agents
 * list's arrows and Return in an EMPTY message box). Esc never throws typed text away.
 */

/** Takes typing: a text field, a text area, a select, or anything contenteditable. */
export function isEditable(el: EventTarget | Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLInputElement)
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(
      el.type
    )
  return el.isContentEditable
}

/** A chat's message box (the composer's textarea). */
export function isComposer(el: EventTarget | Element | null): el is HTMLTextAreaElement {
  return el instanceof HTMLTextAreaElement && el.classList.contains('easy-input')
}

/** A message box with nothing typed in it (only white space counts as nothing). */
export function isEmptyComposer(el: EventTarget | Element | null): boolean {
  return isComposer(el) && el.value.trim() === ''
}

/** The Conductor's own message box (Main), as opposed to an opened agent's or a plain chat's. */
export function isConductorComposer(el: EventTarget | Element | null): boolean {
  return isComposer(el) && !!el.closest('[data-conductor-main]')
}

/** An opened agent's message box, docked in its Conductor. */
export function isDockedComposer(el: EventTarget | Element | null): boolean {
  return isComposer(el) && !!el.closest('[data-testid="agent-docked-chat"]')
}

/** The caret sits at the very end of a text field with nothing selected. */
export function caretAtEnd(el: EventTarget | Element | null): boolean {
  if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return false
  try {
    return el.selectionStart === el.value.length && el.selectionEnd === el.value.length
  } catch {
    // Inputs of a type with no selection (number, email) throw: treat them as in the middle.
    return false
  }
}

/**
 * Dialogs, sheets, menus and pickers that own the keyboard while they are on screen. Not
 * `role="alertdialog"`: here that marks the permission card INSIDE a chat (`.easy-guard`), and an
 * agent asking for a permission must not switch the Conductor's keys off.
 */
const OVERLAYS = [
  '[role="dialog"]',
  '[aria-modal="true"]',
  '[role="menu"]',
  '.ctx-menu',
  '.cmdk-backdrop',
  '.dialog-backdrop',
  '.kbd-sheet-backdrop',
  '.settings-page',
  '.lightbox',
  '.skills-overlay'
].join(', ')

/** Something on screen holds the keyboard (a dialog, a menu, the palette, Settings). */
export function overlayOpen(doc: Document = document): boolean {
  for (const el of doc.querySelectorAll(OVERLAYS)) if (el.getClientRects().length) return true
  return false
}

/** On screen: laid out with a size (hidden desks keep their DOM). */
export function shown(el: Element | null): el is HTMLElement {
  return !!el && el.getClientRects().length > 0
}

/** No modifier key held. */
export function plain(e: KeyboardEvent): boolean {
  return !cmdKey(e) && !ctrlKey(e) && !e.altKey && !e.shiftKey
}

/** Only ⌘ held. */
export function cmdOnly(e: KeyboardEvent): boolean {
  return cmdKey(e) && !ctrlKey(e) && !e.altKey && !e.shiftKey
}
