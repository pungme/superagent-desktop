import { blanksIn, nextBlank, placePrompt, tidyText } from '../../../shared/prompt-library'
import { useStore } from '../state'
import { shown } from './keyboard'

/**
 * Puts a prompt into a message box from outside it, the way typing would: the browser's own
 * "insert text" (so ⌘Z takes it out again) and the box's own change handler. Nothing here runs
 * while a person types; only a prompt with [blanks] listens for Tab, and only until they are filled.
 */

/** How a box says what it holds as it would be sent (@mentions with their whole paths). */
const texts = new WeakMap<HTMLTextAreaElement, () => string>()

export function registerBox(el: HTMLTextAreaElement, text: () => string): void {
  texts.set(el, text)
}

const shownBoxes = (): HTMLTextAreaElement[] =>
  [...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')].filter(shown)

const chatOf = (el: Element): string | undefined =>
  el.closest<HTMLElement>('[data-chat-view]')?.dataset.chatView

/**
 * The message box of the selected chat: the one keys, paste and dictation go to (EasyChat's
 * `focused`, marked `data-selected`). Not the box that last had the cursor: in a split, or with an
 * agent opened beside Main, a chat is selected by a click anywhere in it or by key.
 */
export function currentBox(): HTMLTextAreaElement | null {
  const all = shownBoxes()
  return all.find((el) => el.closest('[data-selected]')) ?? all[0] ?? null
}

export function boxText(el: HTMLTextAreaElement | null): string {
  if (!el) return ''
  return tidyText(texts.get(el)?.() ?? el.value)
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
 * `box`: it is in. `beside`: it is in, and the chat that floated over the page (Browser first) is
 * beside it again, because the floating chat has one line and could not show it. `busy`: the box
 * took nothing all this time (starting, dictation). `away`: the chat it was for is not on screen.
 * `none`: no message box on screen at all.
 */
export type Inserted = 'box' | 'beside' | 'busy' | 'away' | 'none'
/** `chat`: the chat it was for, to try that one again. */
export interface InsertedIn {
  how: Inserted
  chat?: string
}

/** The words typed in the floating chat's own line; '' when there are none or it does not answer. */
function floatingWords(): Promise<string> {
  return new Promise((resolve) => {
    const done = (text: string): void => {
      clearTimeout(t)
      off()
      resolve(text)
    }
    const off = window.cove.onFloatAction((a) => a.type === 'draft' && done(a.text.trim()))
    const t = setTimeout(() => done(''), 600)
    window.cove.floatTake(false)
  })
}

/**
 * Inserts into the chat given (its box, or its id), else the selected one, waiting a little for one that is starting
 * or taking dictation. The chat is settled at the start: another one selected meanwhile does not
 * get it.
 */
export async function insertPrompt(
  text: string,
  into: HTMLTextAreaElement | string | null = null
): Promise<InsertedIn> {
  // Never from inside React's own work (a key handler, an effect): the box would be given its old
  // text back between two lines of the prompt, and that empties what ⌘Z can undo.
  await null
  const started = Date.now()
  let chat = into === null || typeof into === 'string' ? (into ?? undefined) : chatOf(into)
  let seen = false
  let beside = false
  for (;;) {
    const el = chat ? shownBoxes().find((b) => chatOf(b) === chat) : currentBox()
    if (el) {
      chat ??= chatOf(el)
      seen = true
    }
    if (el?.closest('[data-floating]')) {
      beside = true
      useStore.getState().setBrowserFirst(false)
    } else if (el && !el.disabled && !el.readOnly && !el.dataset.dictating) {
      const words = beside ? await floatingWords() : ''
      if (words) {
        // They go in first, on their own, so ⌘Z takes out the prompt and leaves them.
        const { at, add, start } = placePrompt(el.value, el.value.length, words)
        el.focus()
        put(el, at, add)
        window.cove.floatTake(true)
        select(el, start + words.length, start + words.length)
        await sleep(60)
      }
      insertInto(el, text)
      return { how: beside ? 'beside' : 'box', chat }
    }
    // No box at all is not worth a long wait; one that is starting is.
    if (Date.now() - started > (seen ? 15_000 : 1_200))
      return { how: !chat ? 'none' : el ? 'busy' : 'away', chat }
    await sleep(60)
  }
}

/** What a person does in the box, as opposed to the box taking the text. */
const THEIRS = ['keydown', 'pointerdown', 'beforeinput', 'compositionstart'] as const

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
  // what is there then, unless the person did something meanwhile (on a busy Mac these two frames
  // take a while: a word they selected, or a place they clicked, must stay).
  const seen = el.value
  const at0 = el.selectionStart
  const at1 = el.selectionEnd
  let busy = false
  const theirs = (): void => void (busy = true)
  for (const t of THEIRS) el.addEventListener(t, theirs)
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      for (const t of THEIRS) el.removeEventListener(t, theirs)
      if (busy || !el.isConnected || document.activeElement !== el) return
      const moved = el.selectionStart !== at0 || el.selectionEnd !== at1
      if (el.value === seen ? !moved : names.size) land()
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
