import { blanksIn, nextBlank, placePrompt } from '../../../shared/prompt-library'
import { isComposer, shown } from './keyboard'

/**
 * Puts a prompt into a message box from outside it, the way typing would: the browser's own
 * "insert text" (so ⌘Z takes it out again) and the box's own change handler. Nothing here runs
 * while a person types; only a prompt with [blanks] listens for Tab, and only until they are filled.
 */

let last: HTMLTextAreaElement | null = null
/** How a box says what it holds as it would be sent (@mentions with their whole paths). */
const texts = new WeakMap<HTMLTextAreaElement, () => string>()

export function registerBox(el: HTMLTextAreaElement, text: () => string): void {
  texts.set(el, text)
}

/** Remembers the message box the person was last in: the one a prompt goes to. */
export function watchBoxes(): () => void {
  const on = (e: FocusEvent): void => {
    if (isComposer(e.target)) last = e.target
  }
  document.addEventListener('focusin', on)
  return () => document.removeEventListener('focusin', on)
}

export function setBox(el: HTMLTextAreaElement): void {
  last = el
}

/** The message box on screen: the one last used, else the first there is. */
export function currentBox(): HTMLTextAreaElement | null {
  if (last?.isConnected && shown(last)) return last
  return (
    [...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')].find(shown) ?? null
  )
}

export function boxText(el: HTMLTextAreaElement | null): string {
  if (!el) return ''
  return (texts.get(el)?.() ?? el.value).trim()
}

/** Past this the browser's insert is slow (it builds every line as an undo step). */
const NATIVE_INSERT_MAX = 30_000

function put(el: HTMLTextAreaElement, at: number, add: string): void {
  el.setSelectionRange(at, at)
  const want = el.value.slice(0, at) + add + el.value.slice(at)
  if (add.length <= NATIVE_INSERT_MAX && document.execCommand('insertText', false, add)) return
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, want)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Selects a range and scrolls it into view (a textarea only does so when it gets the focus). */
function select(el: HTMLTextAreaElement, start: number, end: number): void {
  el.setSelectionRange(start, end)
  el.blur()
  el.focus()
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Inserts into the message box on screen, waiting a little for one that is still starting or taking
 * dictation. False when there is none to take it (Today, an empty start screen).
 */
export async function insertPrompt(text: string): Promise<boolean> {
  const started = Date.now()
  for (;;) {
    const el = currentBox()
    if (el && !el.disabled && !el.readOnly) {
      insertInto(el, text)
      return true
    }
    // No box at all is not worth a long wait; one that is starting is.
    if (Date.now() - started > (el ? 15_000 : 1_200)) return false
    await sleep(60)
  }
}

export function insertInto(el: HTMLTextAreaElement, text: string): void {
  el.focus()
  // With words selected it goes after them: nothing typed is ever replaced.
  const { at, add, start } = placePrompt(el.value, el.selectionEnd, text)
  put(el, at, add)
  const names = new Set(blanksIn(text).map((b) => b.raw))
  const land = (): void => {
    const first = nextBlank(el.value, { start, end: start }, names)
    if (first) select(el, first.start, first.end)
    else select(el, start + text.length, start + text.length)
  }
  land()
  // The box may shorten an @path as it takes the text, and grows on the next frame: land again on
  // what is there then, unless a key was pressed meanwhile.
  const seen = el.value
  let typed = false
  const key = (): void => void (typed = true)
  el.addEventListener('keydown', key, { once: true })
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      el.removeEventListener('keydown', key)
      if (!typed && el.isConnected && document.activeElement === el) {
        if (el.value === seen || names.size) land()
      }
    })
  )
  if (names.size) fillBlanks(el, names)
}

let stop: (() => void) | null = null

/** Tab / ⇧Tab walk the blanks that are left; after the last one Tab goes to the end, then is Tab again. */
function fillBlanks(el: HTMLTextAreaElement, names: Set<string>): void {
  stop?.()
  const onKey = (e: KeyboardEvent): void => {
    if (!el.value.trim()) return end()
    if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
    // The @file and / menu takes Tab while it is open.
    if (el.closest('.easy-input-row')?.querySelector('.easy-mention-menu')) return
    e.preventDefault()
    e.stopPropagation()
    const next = nextBlank(
      el.value,
      { start: el.selectionStart, end: el.selectionEnd },
      names,
      e.shiftKey ? -1 : 1
    )
    if (next) return select(el, next.start, next.end)
    select(el, el.value.length, el.value.length)
    end()
  }
  const end = (): void => {
    el.removeEventListener('keydown', onKey)
    if (stop === end) stop = null
  }
  el.addEventListener('keydown', onKey)
  stop = end
}
