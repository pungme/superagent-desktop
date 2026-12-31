import type { BrowserWindow, WebContents } from 'electron'
import {
  APP_PLACE,
  FLOAT_PLACE,
  createKeyboardOwner,
  isNobody,
  isShortcut,
  NOBODY,
  replayKey,
  type KeyboardOwner,
  type Place
} from './pane-key-guard'

/**
 * The rule of pane-key-guard.ts, wired to the window: every page that can hold the keyboard is
 * watched here (`watchPlace`), and nothing else in main decides where typing goes.
 *
 * `webContents.focus()` on a Mac also brings its window forward over whatever app the person is
 * in, so the keyboard is only ever moved here, and only in a window that already has it.
 */
interface Desk {
  window: BrowserWindow
  guard: KeyboardOwner
  places: Map<Place, WebContents>
  /** Who has the keyboard when this place is gone under the person's fingers; the app when it is not here. */
  left: Map<Place, Place>
  /** `rest` came from another window's question (`cameToFront`); `had` had the keyboard here before. */
  inherited: { rest: Place; had: Place } | null
  /** The last key pressed in a question was a shortcut: its time. */
  shortcutAt: number
}
const desks = new Map<BrowserWindow, Desk>()
/** The window of ours that was in front last. */
let front: Desk | null = null
/** What is typed for a sign-in question, or was when it went, is for no other window either: then this, else null. */
function unfinished(d: Desk): Place | null {
  const at = d.guard.owner()
  return d.left.get(at) ?? (isNobody(at) && at !== NOBODY ? at : null)
}

/** Input played into a page by an agent or the phone: never taken for the person's. */
const played = new Map<Place, number>()
export function playingInput(place: Place): () => void {
  played.set(place, (played.get(place) ?? 0) + 1)
  let over = false
  return () => {
    if (over) return
    over = true
    const n = (played.get(place) ?? 1) - 1
    if (n > 0) played.set(place, n)
    else played.delete(place)
  }
}

/** Every press and key a pane gets, whoever made it: an agent knows its own (file-chooser.ts). */
export type InputKind = 'pointerdown' | 'pointerup' | 'keydown' | 'keyup'
let heard: (place: Place, kind: InputKind) => void = () => {}
export function onPaneInput(fn: typeof heard): void {
  heard = fn
}

let log: (what: string, id: string, detail?: string) => void = () => {}
export function logKeyboardWith(fn: typeof log): void {
  log = fn
}

function deskOf(window: BrowserWindow): Desk {
  let d = desks.get(window)
  if (!d) {
    d = { window, guard: createKeyboardOwner(), places: new Map(), left: new Map(), inherited: null, shortcutAt: -Infinity }
    desks.set(window, d)
    window.once('closed', () => desks.delete(window))
    const desk = d
    window.on('focus', () => cameToFront(desk))
    watchPlace(window, APP_PLACE, window.webContents)
    // It can have come to the front before it had a page to watch.
    if (window.isFocused()) cameToFront(desk)
  }
  return d
}

/** Maybe because the page with the question closed its own window: the rest of a password is not for this one. */
function cameToFront(d: Desk): void {
  const rest = front && front !== d ? unfinished(front) : null
  front = d
  if (!rest || unfinished(d)) return
  d.inherited = { rest, had: d.guard.owner() }
  d.guard.pass(rest)
  giveBack(d)
}

/** The person answered the question: windows that only inherited its silence type as before. */
export function questionAnswered(rest: Place): void {
  for (const d of desks.values()) {
    if (d.inherited?.rest !== rest) continue
    const { had } = d.inherited
    d.inherited = null
    if (d.guard.owner() !== rest) continue
    d.guard.pass(isNobody(had) || live(d.places.get(had)) ? had : APP_PLACE)
    giveBack(d)
  }
}

/** A shortcut that takes a question off screen (⌘T, ⌘1) does so within this. */
const SHORTCUT_MS = 1000
/** The person pressed one in the window's question just now: they moved on, no password is half typed. */
export function leftByShortcut(window: BrowserWindow): boolean {
  const d = desks.get(window)
  return !!d && Date.now() - d.shortcutAt <= SHORTCUT_MS
}

const live = (wc: WebContents | undefined): WebContents | null =>
  wc && !wc.isDestroyed() ? wc : null

/** The page the keyboard belongs to now: the app's own when the one that had it is gone, and for nobody (keys stop there). */
function holder(d: Desk): WebContents | null {
  return live(d.places.get(d.guard.owner())) ?? live(d.places.get(APP_PLACE))
}

function giveBack(d: Desk): void {
  if (d.window.isDestroyed() || !d.window.isFocused()) return
  holder(d)?.focus()
}

/** How long a page that took the keyboard is given to show it was the person's click. */
const CLICK_WAIT_MS = 40

/** Watch a page that can hold the keyboard: the app's own, the floating chat, a browser pane. `left`: see Desk. */
export function watchPlace(window: BrowserWindow, place: Place, wc: WebContents, left?: Place): void {
  const d = deskOf(window)
  if (d.places.get(place) === wc) return
  d.places.set(place, wc)
  if (left) d.left.set(place, left)
  let wait: ReturnType<typeof setTimeout> | undefined
  wc.once('destroyed', () => {
    clearTimeout(wait)
    if (d.places.get(place) !== wc) return
    d.places.delete(place)
    d.left.delete(place)
    if (d.guard.owner() !== place) return
    d.inherited = null
    d.guard.give(left ?? APP_PLACE)
  })
  // Not 'input-event': that one never fires for a click inside a frame from another site, which is
  // what half the fields of a console page are.
  wc.on('before-mouse-event', (_e, ev) => {
    if (ev.type === 'mouseDown') heard(place, 'pointerdown')
    else if (ev.type === 'mouseUp') heard(place, 'pointerup')
    if (ev.type !== 'mouseDown' || played.has(place)) return
    clearTimeout(wait)
    d.guard.mouseDown(place)
    if (place !== APP_PLACE && window.isFocused() && !wc.isFocused()) wc.focus()
  })
  wc.on('focus', () => {
    if (!d.guard.paneFocused(place)) return
    // A click gives the page the keyboard a moment BEFORE it says it was a click: look again
    // then. Keys that reach the page meanwhile are passed on below.
    clearTimeout(wait)
    wait = setTimeout(() => {
      if (wc.isDestroyed() || !d.guard.paneFocused(place)) return
      log('key-guard', place, 'focus handed back')
      giveBack(d)
    }, CLICK_WAIT_MS)
  })
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' || input.type === 'rawKeyDown') heard(place, 'keydown')
    else if (input.type === 'keyUp') heard(place, 'keyup')
    if (played.has(place)) return
    const down = input.type === 'keyDown' || input.type === 'rawKeyDown'
    if (!down && d.guard.owner() === place) return
    if (!down && place === APP_PLACE) return
    const shortcut = down && isShortcut(input, process.platform === 'darwin')
    if (shortcut && isNobody(d.guard.owner())) d.guard.give(APP_PLACE)
    // In a question: any other key after it says they are still typing there.
    if (down && left && d.guard.owner() === place) d.shortcutAt = shortcut ? Date.now() : -Infinity
    if (!d.guard.key(place, input.key, input.isAutoRepeat)) return
    const out = replayKey(input)
    e.preventDefault()
    giveBack(d)
    if (isNobody(d.guard.owner())) return
    const to = holder(d)
    if (to) for (const ev of out) to.sendInputEvent(ev)
  })
}

/** Put the keyboard somewhere because the person asked (a shortcut, a command). */
export function giveKeyboard(window: BrowserWindow, place: Place): void {
  const d = deskOf(window)
  d.guard.give(place)
  if (!window.isDestroyed()) holder(d)?.focus()
}

/**
 * A page of ours lies over one that has the keyboard (a sign-in question), or goes again: whoever types is typing
 * for the one on top. Only from the places in `from`: the keyboard is never taken from the chat. In a window that
 * is not in front nothing gets the focus; `to` has it when the person is back. A `to` that is gone: nobody has it.
 */
export function passKeyboard(window: BrowserWindow, from: Place[], to: Place): void {
  const d = window.isDestroyed() ? undefined : desks.get(window)
  if (!d || !from.includes(d.guard.owner())) return
  d.inherited = null
  d.guard.pass(isNobody(to) || live(d.places.get(to)) ? to : NOBODY)
  giveBack(d)
}

/**
 * The person is back in the window, or a page is on screen again: whoever had the keyboard has it.
 * A page taken out of the window while they were away lost it, and nothing else would return it.
 */
export function restoreKeyboard(window: BrowserWindow): void {
  const d = desks.get(window)
  if (!d || window.isDestroyed() || !window.isFocused()) return
  const to = holder(d)
  if (to && !to.isFocused()) to.focus()
}

/** Typing goes to a sign-in question, or to nobody: only the person's own click or key gives it to a page. */
export function keyboardKept(window: BrowserWindow): boolean {
  const d = desks.get(window)
  return !!d && (isNobody(d.guard.owner()) || !!unfinished(d))
}

export function hasKeyboard(window: BrowserWindow, place: Place): boolean {
  return desks.get(window)?.guard.owner() === place
}

/** The person clicked or typed in this page just now: a window it opens is theirs. */
export function personActedIn(window: BrowserWindow, place: Place): boolean {
  return !!desks.get(window)?.guard.actedIn(place)
}

/** Which click or key of theirs that was (its time), so it can be used for one thing only. */
export function personGesture(window: BrowserWindow, place: Place): number | null {
  return desks.get(window)?.guard.gesture(place) ?? null
}

/** The tabs of one chat's browser are one place to an agent: `<workspace>::<chat>[::t<n>]`. */
const chatOf = (id: string): string => id.split('::').slice(0, 2).join('::')

function typingWith(paneId: string): boolean {
  const mine = chatOf(paneId)
  for (const d of desks.values())
    if (
      !d.window.isDestroyed() &&
      d.window.isFocused() &&
      d.guard.typingIn((p) => p !== APP_PLACE && p !== FLOAT_PLACE && chatOf(p) === mine)
    )
      return true
  return false
}

export const PERSON_TYPING =
  'The person is typing in this browser right now, so nothing was done: acting would move their cursor. Do something else first, or try again in a little while.'

/**
 * An agent is about to click, type or load in a page. If the person is typing in that very page
 * (or another tab of the same browser), wait for a pause; still typing after that, say so.
 */
export async function waitForPersonToPause(paneId: string, maxMs = 15_000): Promise<void> {
  const until = Date.now() + maxMs
  while (typingWith(paneId)) {
    if (Date.now() >= until) throw new Error(PERSON_TYPING)
    await new Promise((r) => setTimeout(r, 200))
  }
}
