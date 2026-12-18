/**
 * A page in a browser pane takes the keyboard by itself: an agent opening a URL, a redirect, a
 * reload, a page that focuses its own field. Someone typing in a message box at that moment kept
 * the blinking cursor but their keys went to the page ("the text box steals my focus").
 *
 * The guard decides, from what the person last did, whether the pane may keep the keyboard:
 * - the pane took the keyboard while the person was typing in the app and had not clicked the
 *   page: give it back at once (`paneFocused` → true);
 * - a key reaches the pane in the short time after such a steal: it was typed for the message
 *   box, so it is passed on to it, never dropped (`paneKey` → true).
 * A click in the page makes it the person's: nothing is taken from it after that.
 */

/** A key typed in the app this recently means the person is typing there. */
export const TYPING_MS = 2000
/** Keys reaching the page this soon after it took the keyboard by itself go to the app instead. */
export const STOLEN_MS = 1500

export interface PaneKeyGuard {
  /** A key typed in the app's own page (its message boxes). */
  shellKey: () => void
  /** The person pressed the mouse in the page. */
  paneMouseDown: () => void
  /** The pane took the keyboard. True: hand it straight back to the app. */
  paneFocused: () => boolean
  /** A key arrived in the pane. True: it belongs to the app; pass it on there. */
  paneKey: () => boolean
}

export function createPaneKeyGuard(now: () => number = Date.now): PaneKeyGuard {
  let shellKeyAt = -Infinity
  let paneMouseAt = -Infinity
  let stolenAt = -Infinity
  return {
    shellKey(): void {
      shellKeyAt = now()
    },
    paneMouseDown(): void {
      paneMouseAt = now()
      stolenAt = -Infinity
    },
    paneFocused(): boolean {
      const t = now()
      if (t - shellKeyAt <= TYPING_MS && shellKeyAt > paneMouseAt) {
        stolenAt = t
        return true
      }
      return false
    },
    paneKey(): boolean {
      const t = now()
      if (t - stolenAt <= STOLEN_MS && stolenAt > paneMouseAt) {
        // Still typing: keep the window open for the next key of the same burst.
        stolenAt = t
        shellKeyAt = t
        return true
      }
      return false
    }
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
