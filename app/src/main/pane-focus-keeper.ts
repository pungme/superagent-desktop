/**
 * A page loading in a browser pane (an agent opening a URL, a redirect, a reload) takes the
 * keyboard from the app's own window: the typing cursor still blinks in the message box, but the
 * keys now go to the page, so someone mid-sentence just stops typing ("the text box steals my
 * focus"). The keeper notes when the app's window held the keyboard as a load starts, and gives it
 * back when the load settles, unless the person touched the page meanwhile (a click or a key in it).
 */
export interface PaneFocusKeeperOps {
  /** The app's own page (its message boxes) holds the keyboard, in a focused window. */
  shellHasKeyboard: () => boolean
  /** Give the keyboard back to the app's own page. */
  giveBack: () => void
}

export function createPaneFocusKeeper(ops: PaneFocusKeeperOps): {
  begin: () => void
  userTouchedPane: () => void
  settle: () => boolean
} {
  let armed = false
  return {
    /** A load or an attach is starting. Keeps the first note of a burst of them. */
    begin(): void {
      if (!armed && ops.shellHasKeyboard()) armed = true
    },
    /** The person clicked or typed in the page: it is theirs now. */
    userTouchedPane(): void {
      armed = false
    },
    /** The load finished: true when the keyboard was handed back. */
    settle(): boolean {
      if (!armed) return false
      armed = false
      if (ops.shellHasKeyboard()) return false // nothing was taken
      ops.giveBack()
      return true
    }
  }
}
