/**
 * Who the keyboard belongs to in the app's window: the place the PERSON last put it, by a click or
 * by typing there. The app's own page, the floating chat, or one page in a browser pane.
 *
 * A page takes the keyboard by itself all the time (an agent opening a URL, a reload, a page that
 * focuses its own field), and that must never move it. The first version of this guard asked "did
 * they type in the app in the last 2 seconds?" instead, and was itself the thief (2026-12-22,
 * "superagent is hijacking textfield from me while typing"):
 * - someone who typed in the app and then clicked a field on the page had the keyboard pulled back
 *   to the message box, and what they typed for the page landed there, which armed it again;
 * - a pause of more than 2 seconds mid-sentence left the message box unprotected;
 * - an agent's click in the page counted as the person's and switched the protection off.
 * So there is no clock here: only the person's own click or key moves the keyboard.
 */

/** The app's own page; the floating chat; anything else is a pane's id. */
export const APP_PLACE = 'app'
export const FLOAT_PLACE = 'float'
export type Place = string
/**
 * Nobody: every key is dropped, in our own pages too, until the person clicks somewhere or presses a shortcut.
 * `nobody:<whose>`: something they were typing in was taken away under their fingers (a sign-in question), and the
 * rest of it is for nothing else. Only the same thing, back again, may take it from there.
 */
export const NOBODY = 'nobody'
export const nobodyBut = (whose: string): Place => `${NOBODY}:${whose}`
export const isNobody = (p: Place): boolean => p === NOBODY || p.startsWith(`${NOBODY}:`)
/** A shortcut (⌘L, ⌘W): the person's own move. Not one that edits: a password pasted goes on being dropped. */
export const isShortcut = (i: { key: string; meta?: boolean; control?: boolean; alt?: boolean }, mac: boolean): boolean =>
  !!(mac ? i.meta : i.control && !i.alt) && /^[^\sacvxyz]$/i.test(i.key)

/** Someone who typed a key this recently is typing: an agent waits rather than act in that page. */
export const TYPING_MS = 2500
/** Tab at the end of the app's own controls walks into the page: that is the person moving. */
export const TAB_MS = 300
/** A click or key in a page this recently is why it is opening a window. */
export const ACTED_MS = 3000

const ours = (p: Place): boolean => p === APP_PLACE || p === FLOAT_PLACE

export interface KeyboardOwner {
  owner: () => Place
  /** Put there on purpose: a shortcut, a command. */
  give: (place: Place) => void
  /** Put there without the person: what they clicked or typed before says nothing about this place. */
  pass: (place: Place) => void
  /** The person pressed the mouse there. */
  mouseDown: (place: Place) => void
  /** A key arrived there. Null: it is where it belongs. Otherwise the place it was typed for. */
  key: (place: Place, key?: string, repeat?: boolean) => Place | null
  /** A page took the keyboard. Null: it may. Otherwise the place to hand it back to. */
  paneFocused: (place: Place) => Place | null
  /** The person is in the middle of typing in one of the places `match` names. */
  typingIn: (match: (place: Place) => boolean) => boolean
  /** The person clicked or typed there a moment ago. */
  actedIn: (place: Place) => boolean
  /** That click or key, as its time: one of theirs is one gesture. A key held down is still one. */
  gesture: (place: Place) => number | null
}

export function createKeyboardOwner(now: () => number = Date.now): KeyboardOwner {
  let owner: Place = APP_PLACE
  let keyAt = -Infinity
  let tabAt = -Infinity
  let actedAt = -Infinity
  let gestureAt = -Infinity
  const move = (place: Place): void => {
    if (place !== owner) keyAt = tabAt = -Infinity
    owner = place
  }
  return {
    owner: () => owner,
    give: move,
    pass(place): void {
      move(place)
      actedAt = gestureAt = -Infinity
    },
    mouseDown(place): void {
      move(place)
      tabAt = -Infinity
      actedAt = gestureAt = now()
    },
    key(place, key, repeat): Place | null {
      // Only a page can hold the keyboard without the person: our own pages take it when asked to.
      if (isNobody(owner)) return owner
      if (place !== owner && !ours(place)) {
        keyAt = now()
        return owner
      }
      move(place)
      keyAt = actedAt = now()
      if (!repeat) gestureAt = actedAt
      tabAt = key === 'Tab' ? keyAt : -Infinity
      return null
    },
    paneFocused(place): Place | null {
      if (place === owner) return null
      if (ours(owner) && now() - tabAt <= TAB_MS) {
        move(place)
        return null
      }
      return owner
    },
    typingIn: (match) => match(owner) && now() - keyAt <= TYPING_MS,
    actedIn: (place) => place === owner && now() - actedAt <= ACTED_MS,
    gesture: (place) => (place === owner && now() - gestureAt <= ACTED_MS ? gestureAt : null)
  }
}

/** Electron's `before-input-event` input, the parts a re-sent key needs. */
export interface KeyInput {
  type: string
  key: string
  shift?: boolean
  control?: boolean
  alt?: boolean
  meta?: boolean
  isAutoRepeat?: boolean
}

type Modifier = 'shift' | 'control' | 'alt' | 'meta' | 'isautorepeat'
/** A key as `webContents.sendInputEvent` takes it (keyCode in accelerator names). */
export interface KeyEventOut {
  type: 'keyDown' | 'char' | 'keyUp'
  keyCode: string
  modifiers: Modifier[]
}

const NAMED: Record<string, string> = {
  ' ': 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Escape',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown'
}

/**
 * The events that replay one stolen key in the app: a key down (plus the typed character for a
 * printable key without ⌘ / ⌃), or a key up. Empty for a lone modifier or a key it cannot name.
 */
export function replayKey(input: KeyInput): KeyEventOut[] {
  const modifiers: Modifier[] = []
  if (input.shift) modifiers.push('shift')
  if (input.control) modifiers.push('control')
  if (input.alt) modifiers.push('alt')
  if (input.meta) modifiers.push('meta')
  if (input.isAutoRepeat) modifiers.push('isautorepeat')
  const printable = [...input.key].length === 1
  const keyCode = NAMED[input.key] ?? (printable ? input.key : '')
  if (!keyCode) return []
  if (input.type === 'keyUp') return [{ type: 'keyUp', keyCode, modifiers }]
  if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return []
  const out: KeyEventOut[] = [{ type: 'keyDown', keyCode, modifiers }]
  if (printable && !input.control && !input.meta)
    out.push({ type: 'char', keyCode: input.key, modifiers })
  return out
}
