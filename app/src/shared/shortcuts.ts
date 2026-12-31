/**
 * The app's own keyboard shortcuts, and the one a person may rebind: Toggle
 * Sidebar.
 *
 * Why it is rebindable (2026-11-29): the first binding, ⌘\, is also 1Password's
 * system-wide hotkey (autofill / Quick Access). A global hotkey wins over any
 * app's menu accelerator, so for everyone running 1Password ⌘\ opened
 * 1Password and never reached Superagent. An app cannot beat another app's
 * global hotkey, hence a different default and a way to change it.
 *
 * The default is ⌃⌘S: macOS's own "Show/Hide Sidebar" chord (Finder, Safari,
 * Mail, Notes, Music). ⌘B is Toggle Preview here, ⌘S is the composer's "set
 * aside", ⌘⇧S the snip tool, and ⌥⌘S is one of the "bring Superagent forward"
 * global choices, so none of those is free. Password managers, Raycast and
 * Alfred do not take ⌃⌘S.
 */

export const DEFAULT_SIDEBAR_KEY = 'Control+Command+S'
/** Still works as a second key for people who have nothing else on ⌘\. */
export const ALT_SIDEBAR_KEY = 'CmdOrCtrl+\\'

/** Every shortcut the app itself answers to (menu items and renderer chords), for the list and conflicts. */
export const APP_SHORTCUTS: readonly {
  id: string
  label: string
  accelerator: string
  /** On Windows and Linux, when it is another chord there. */
  other?: string
}[] = [
  { id: 'sidebar', label: 'Toggle sidebar', accelerator: DEFAULT_SIDEBAR_KEY },
  { id: 'palette', label: 'Command palette', accelerator: 'CmdOrCtrl+K' },
  { id: 'settings', label: 'Settings', accelerator: 'CmdOrCtrl+,' },
  { id: 'preview', label: 'Toggle preview', accelerator: 'CmdOrCtrl+B' },
  { id: 'browser-first', label: 'Browser first', accelerator: 'CmdOrCtrl+Shift+B' },
  // Ctrl+Y is Redo where ⌘ is Ctrl; Ctrl+H is every browser's history there.
  { id: 'browser-history', label: 'Browser history', accelerator: 'CmdOrCtrl+Y', other: 'Control+H' },
  { id: 'bookmarks', label: 'Bookmarks', accelerator: 'Alt+CmdOrCtrl+B' },
  { id: 'bookmark-page', label: 'Bookmark this page', accelerator: 'CmdOrCtrl+D' },
  { id: 'ask', label: 'Ask Superagent', accelerator: 'CmdOrCtrl+J' },
  { id: 'whole-chat', label: 'Show the whole chat', accelerator: 'CmdOrCtrl+Shift+J' },
  { id: 'new-project', label: 'New project', accelerator: 'CmdOrCtrl+N' },
  { id: 'new-group', label: 'New group', accelerator: 'CmdOrCtrl+Shift+N' },
  { id: 'new-incognito', label: 'New incognito chat', accelerator: 'Alt+CmdOrCtrl+Shift+N' },
  { id: 'close-tab', label: 'Close tab', accelerator: 'CmdOrCtrl+W' },
  { id: 'reload', label: 'Reload page', accelerator: 'CmdOrCtrl+R' },
  { id: 'reload-hard', label: 'Reload ignoring cache', accelerator: 'CmdOrCtrl+Shift+R' },
  { id: 'zoom-reset', label: 'Actual size', accelerator: 'CmdOrCtrl+0' },
  { id: 'zoom-in', label: 'Zoom in', accelerator: 'CmdOrCtrl+Plus' },
  { id: 'zoom-out', label: 'Zoom out', accelerator: 'CmdOrCtrl+-' },
  { id: 'aside', label: 'Set the message aside (in the composer)', accelerator: 'CmdOrCtrl+S' },
  { id: 'snip', label: 'Snip the browser or simulator', accelerator: 'CmdOrCtrl+Shift+S' },
  { id: 'attach', label: 'Attach the latest screenshots', accelerator: 'CmdOrCtrl+Shift+A' },
  { id: 'stop', label: 'Stop the agent', accelerator: 'CmdOrCtrl+.' },
  {
    id: 'tile',
    label: 'Go to Conductor / project 1–9 (window 1–8 in a split)',
    accelerator: 'CmdOrCtrl+1'
  },
  { id: 'next-tile', label: 'Next window in a split', accelerator: 'CmdOrCtrl+Shift+]' },
  { id: 'prev-tile', label: 'Previous window in a split', accelerator: 'CmdOrCtrl+Shift+[' },
  { id: 'agent-full', label: 'Open the agent as a full chat', accelerator: 'CmdOrCtrl+Shift+O' },
  { id: 'agent-keep', label: 'Keep the agent going until done', accelerator: 'Alt+CmdOrCtrl+K' },
  { id: 'conductor', label: "Open this project's Conductor", accelerator: 'CmdOrCtrl+Shift+C' },
  { id: 'prev-conductor', label: "Previous project's Conductor", accelerator: 'Alt+CmdOrCtrl+Up' },
  { id: 'next-conductor', label: "Next project's Conductor", accelerator: 'Alt+CmdOrCtrl+Down' },
  {
    id: 'move-conductor-up',
    label: 'Move this Conductor up',
    accelerator: 'Control+Alt+CmdOrCtrl+Up'
  },
  {
    id: 'move-conductor-down',
    label: 'Move this Conductor down',
    accelerator: 'Control+Alt+CmdOrCtrl+Down'
  },
  {
    id: 'agents-column',
    label: 'Show or hide the agents column',
    accelerator: 'Control+Command+A'
  },
  { id: 'back-agents', label: 'Back to the agents list', accelerator: 'CmdOrCtrl+[' },
  { id: 'next-agent', label: 'Next agent', accelerator: 'CmdOrCtrl+]' },
  { id: 'question', label: 'Go to the newest question', accelerator: 'CmdOrCtrl+Shift+I' },
  { id: 'focus-composer', label: 'Focus the message box', accelerator: 'CmdOrCtrl+L' },
  // Ctrl+P is "earlier message" in the message box, so it needs ⇧ where ⌘ is Ctrl.
  {
    id: 'prompts',
    label: 'Prompt library',
    accelerator: 'CmdOrCtrl+P',
    other: 'Control+Shift+P'
  },
  { id: 'newest', label: 'Jump to the newest message', accelerator: 'CmdOrCtrl+Down' },
  { id: 'new-chat-here', label: 'New chat in this project', accelerator: 'CmdOrCtrl+T' },
  { id: 'find', label: 'Find', accelerator: 'CmdOrCtrl+F' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', accelerator: 'CmdOrCtrl+/' },
  { id: 'dictate', label: 'Hold to dictate', accelerator: 'Alt+Space' }
]

/** Chords macOS (or its standard menus) owns; refused rather than warned about. */
const RESERVED: readonly { combo: string; why: string }[] = [
  { combo: 'cmd+space', why: 'Spotlight' },
  { combo: 'cmd+alt+space', why: 'Spotlight / Finder search' },
  { combo: 'ctrl+space', why: 'the input-source switcher' },
  { combo: 'cmd+shift+3', why: 'screenshots' },
  { combo: 'cmd+shift+4', why: 'screenshots' },
  { combo: 'cmd+shift+5', why: 'screenshots' },
  { combo: 'cmd+q', why: 'Quit' },
  { combo: 'cmd+h', why: 'Hide' },
  { combo: 'cmd+m', why: 'Minimize' },
  { combo: 'cmd+tab', why: 'the app switcher' },
  { combo: 'cmd+c', why: 'Copy' },
  { combo: 'cmd+v', why: 'Paste' },
  { combo: 'cmd+x', why: 'Cut' },
  { combo: 'cmd+z', why: 'Undo' },
  { combo: 'cmd+a', why: 'Select All' }
]

/** Well-known global hotkeys of other apps that cannot be detected: worth a heads-up, not a ban. */
const KNOWN_GLOBAL: readonly { combo: string; who: string }[] = [
  { combo: 'cmd+\\', who: '1Password (autofill)' },
  { combo: 'cmd+shift+\\', who: '1Password' },
  { combo: 'cmd+alt+\\', who: '1Password' },
  { combo: 'cmd+shift+space', who: '1Password (Quick Access)' },
  { combo: 'alt+space', who: 'Raycast or Alfred' }
]

interface Parsed {
  mods: string[]
  key: string
}

/** An accelerator in any Electron spelling as modifiers (cmd, ctrl, alt, shift) and one lower-case key, or null. */
function parse(accelerator: string): Parsed | null {
  const mods = new Set<string>()
  let key = ''
  for (const p of accelerator.split('+').map((x) => x.trim())) {
    const l = p.toLowerCase()
    if (['cmd', 'command', 'super', 'meta', 'cmdorctrl', 'commandorcontrol'].includes(l))
      mods.add('cmd')
    else if (l === 'ctrl' || l === 'control') mods.add('ctrl')
    else if (l === 'alt' || l === 'option') mods.add('alt')
    else if (l === 'shift') mods.add('shift')
    else if (l !== '' && key === '') key = l
    else return null
  }
  if (key === '') return null
  return { mods: (['cmd', 'ctrl', 'alt', 'shift'] as const).filter((m) => mods.has(m)), key }
}

/** The canonical "cmd+ctrl+alt+shift+key" of an accelerator, or null. */
export function comboOf(accelerator: string): string | null {
  const p = parse(accelerator)
  return p ? [...p.mods, p.key].join('+') : null
}

const NAMED_KEYS = new Set([
  'space',
  'tab',
  'enter',
  'backspace',
  'delete',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
  'plus',
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)
])

/**
 * A stored or typed accelerator as the one we keep, or null when it is not a
 * usable shortcut: it needs ⌘ or ⌃ (a bare letter or ⇧/⌥ + letter would break
 * typing), and one key.
 */
export function cleanAccelerator(accelerator: unknown): string | null {
  if (typeof accelerator !== 'string') return null
  const p = parse(accelerator)
  if (!p) return null
  if (!p.mods.includes('cmd') && !p.mods.includes('ctrl')) return null
  if (!(/^[a-z0-9]$/.test(p.key) || NAMED_KEYS.has(p.key) || "`-=[];',./\\".includes(p.key)))
    return null
  const name = { cmd: 'Command', ctrl: 'Control', alt: 'Alt', shift: 'Shift' } as const
  const k = p.key.length === 1 ? p.key.toUpperCase() : p.key[0].toUpperCase() + p.key.slice(1)
  return [...p.mods.map((m) => name[m as keyof typeof name]), k].join('+')
}

/** The stored choice, the default when it is missing or unusable. */
export function sidebarKeyFrom(saved: unknown): string {
  return cleanAccelerator(saved) ?? DEFAULT_SIDEBAR_KEY
}

/** The key a keydown means, in an Electron accelerator's spelling; null while only modifiers are down or the chord is not allowed. */
export function acceleratorFromEvent(e: {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}): string | null {
  let key: string
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3)
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5)
  else {
    const map: Record<string, string> = {
      Backslash: '\\',
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      Space: 'Space',
      Tab: 'Tab',
      Enter: 'Enter',
      Backspace: 'Backspace',
      Delete: 'Delete',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right'
    }
    key = map[e.code] ?? (/^F([1-9]|1[0-2])$/.test(e.code) ? e.code : '')
  }
  if (!key) return null
  const mods = [
    e.metaKey ? 'Command' : '',
    e.ctrlKey ? 'Control' : '',
    e.altKey ? 'Alt' : '',
    e.shiftKey ? 'Shift' : ''
  ].filter(Boolean)
  return cleanAccelerator([...mods, key].join('+'))
}

/**
 * Whether a keydown is the sidebar key (the person's, or ⌘\), so the page can let it through to the
 * View menu untouched. On a Mac a key goes to the page first and reaches the menu's accelerator only
 * when no handler called preventDefault: the composer's ⌘S (Save for later) also matched ⌃⌘S and
 * swallowed it, so the sidebar key did nothing whenever the message box had the keyboard.
 */
export function isSidebarKeyEvent(
  e: Parameters<typeof acceleratorFromEvent>[0],
  sidebarKey: string,
  mac = true
): boolean {
  const acc = acceleratorFromEvent(e)
  if (!acc) return false
  const got = comboOf(acc)
  // CmdOrCtrl is ⌃ off the Mac.
  const alt = mac ? comboOf(ALT_SIDEBAR_KEY) : comboOf('Control+\\')
  return got !== null && (got === comboOf(sidebarKey) || got === alt)
}

const SYMBOLS: Record<string, string> = {
  space: 'Space',
  plus: '+',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  enter: '↩',
  backspace: '⌫',
  delete: '⌦',
  tab: '⇥'
}

/** How a shortcut is written for a person, in macOS order (⌃⌥⇧⌘): "⌃⌘S". */
export function acceleratorLabel(accelerator: string): string {
  const p = parse(accelerator)
  if (!p) return ''
  const sym = { ctrl: '⌃', alt: '⌥', shift: '⇧', cmd: '⌘' } as const
  const mods = (['ctrl', 'alt', 'shift', 'cmd'] as const)
    .filter((m) => p.mods.includes(m))
    .map((m) => sym[m])
    .join('')
  const k = SYMBOLS[p.key] ?? p.key.toUpperCase()
  return mods + (k.length > 1 && /^[A-Za-z]/.test(k) ? ' ' : '') + k
}

export interface Clash {
  kind: 'app' | 'system' | 'global'
  /** What already has it, for the sentence. */
  who: string
}

/** An app shortcut's chord on this system, as Electron spells it. */
export function acceleratorOf(id: string, mac = true): string {
  const s = APP_SHORTCUTS.find((x) => x.id === id)!
  return mac ? s.accelerator : (s.other ?? s.accelerator.replace('CmdOrCtrl', 'Control'))
}

/** What this accelerator would collide with, other than `except` (the shortcut being set). */
export function clashOf(accelerator: string, except = 'sidebar', mac = true): Clash | null {
  const combo = comboOf(accelerator)
  if (!combo) return null
  const sys = RESERVED.find((r) => r.combo === combo)
  if (sys) return { kind: 'system', who: sys.why }
  const own = APP_SHORTCUTS.find(
    (s) => s.id !== except && comboOf(acceleratorOf(s.id, mac)) === combo
  )
  if (own) return { kind: 'app', who: own.label }
  const g = KNOWN_GLOBAL.find((r) => r.combo === combo)
  if (g) return { kind: 'global', who: g.who }
  return null
}

