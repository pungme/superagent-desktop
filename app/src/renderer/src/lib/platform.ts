/**
 * Which OS the window runs on, for the few places the renderer differs: the
 * Command key is Ctrl on Windows and Linux, there are no traffic lights, and a
 * handful of Mac-only features (iOS Simulator, Apple Mail, computer use, lid
 * awake) say so instead of offering a button that cannot work.
 */
const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent

export const isWindows = /Windows/.test(ua)
export const isLinux = !isWindows && /Linux/.test(ua) && !/Android/.test(ua)
/** Anything else is the Mac, the app's home (and what unit tests in Node see). */
export const isMac = !isWindows && !isLinux
/** What to call the computer in words the person reads: "this Mac" / "this PC". */
export const THIS_COMPUTER = isMac ? 'this Mac' : 'this PC'

/**
 * The two modifier roles. On a Mac the app's chords use ⌘ and a few ⌃. On
 * Windows/Linux Ctrl plays ⌘'s part and the Windows key ⌃'s, so every
 * `e.metaKey` / `e.ctrlKey` check in a key handler reads these instead and the
 * same rule ("⌘ and not ⌃") holds on both.
 */
export function cmdKey(e: { metaKey?: boolean; ctrlKey?: boolean }, mac = isMac): boolean {
  return !!(mac ? e.metaKey : e.ctrlKey)
}
export function ctrlKey(e: { metaKey?: boolean; ctrlKey?: boolean }, mac = isMac): boolean {
  return !!(mac ? e.ctrlKey : e.metaKey)
}
/** KeyboardEvent.key of the ⌘ role's own key. */
export const CMD_KEY_NAME = isMac ? 'Meta' : 'Control'

/** The app's main modifier is down: ⌘ on a Mac, Ctrl elsewhere. */
export function modDown(e: { metaKey: boolean; ctrlKey: boolean }, mac = isMac): boolean {
  return mac ? e.metaKey : e.ctrlKey
}

/**
 * A shortcut label in the OS's words: "⌘⇧B" stays on a Mac and reads
 * "Ctrl+Shift+B" on Windows. Text that is not a key hint is left alone.
 */
export function keyLabel(label: string, mac = isMac): string {
  if (mac || !/[⌘⌥⌃⇧]/.test(label)) return label
  return label.replace(/[⌃⌥⇧⌘]+(?:[^\s|/,·)]+)?/g, (chord) => {
    const mods: string[] = []
    let i = 0
    for (; i < chord.length; i++) {
      const c = chord[i]
      if (c === '⌃' || c === '⌘') mods.includes('Ctrl') || mods.push('Ctrl')
      else if (c === '⌥') mods.push('Alt')
      else if (c === '⇧') mods.push('Shift')
      else break
    }
    const key = chord.slice(i)
    return [...mods, ...(key ? [key] : [])].join('+')
  })
}

/** Mark <html> so CSS can tell the platforms apart (`html.platform-win`). */
export function markPlatform(root: HTMLElement = document.documentElement): void {
  root.classList.add(isMac ? 'platform-mac' : isWindows ? 'platform-win' : 'platform-linux')
}

const LABEL_ATTRS = ['title', 'data-tip', 'aria-keyshortcuts', 'placeholder']

/**
 * On Windows/Linux, rewrite ⌘/⌥/⇧/⌃ hints in tooltips and placeholders as they
 * appear ("New chat (⌘N)" → "New chat (Ctrl+N)"). Attributes only: the text of
 * messages is never touched. A no-op on a Mac.
 */
export function translateKeyHints(root: Document = document): () => void {
  if (isMac || typeof MutationObserver === 'undefined') return () => {}
  const fix = (el: Element): void => {
    for (const a of LABEL_ATTRS) {
      const v = el.getAttribute(a)
      if (v && /[⌘⌥⌃⇧]/.test(v)) el.setAttribute(a, keyLabel(v))
    }
  }
  const sweep = (node: Node): void => {
    if (!(node instanceof Element)) return
    fix(node)
    node.querySelectorAll('[title],[data-tip],[placeholder]').forEach(fix)
  }
  sweep(root.documentElement)
  const mo = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes' && m.target instanceof Element) fix(m.target)
      else m.addedNodes.forEach(sweep)
    }
  })
  mo.observe(root.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: LABEL_ATTRS
  })
  return () => mo.disconnect()
}
