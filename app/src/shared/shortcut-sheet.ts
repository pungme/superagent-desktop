/**
 * Every keyboard shortcut Superagent answers to, written for people: the cheat sheet (⌘/ or
 * Help → Keyboard Shortcuts) draws this list, and `APP_SHORTCUTS` (shortcuts.ts) is checked
 * against it so a rebindable key never lands on one of these.
 *
 * Rules the set follows (2026-12-01, "shortcut for a lot of things please"):
 * - Mac-standard where macOS or Safari already has a meaning (⌘, ⌘N ⌘W ⌘F ⌘L ⌘T ⌘[ ⌘] ⌘/).
 * - ⌘ chords are menu items (main/menu.ts), so they work while a page or the simulator holds the
 *   keyboard and are listed with their key in the menu bar.
 * - Bare keys (arrows, Return, Esc, digits, /, ?) never fire while text is being edited; the
 *   agents list's arrows only when the message box is empty or not focused.
 * - Esc never stops a running turn in the Conductor (it means "back" there); stop is ⌘.
 */

export interface SheetKey {
  /** The keys as a person reads them, e.g. ['⌘', '⇧', 'C'] or ['↑', '↓']. One entry per alternative group. */
  keys: string[][]
  /** On Windows and Linux, when it is another chord there. */
  other?: string[][]
  label: string
  /** When it applies, in a few words ("in the agents list"). */
  when?: string
}

export interface SheetSection {
  title: string
  items: SheetKey[]
}

export const SHORTCUT_SHEET: readonly SheetSection[] = [
  {
    title: 'Conductor',
    items: [
      { keys: [['⌘', '⇧', 'C']], label: "Open this project's Conductor" },
      {
        keys: [['⌘', '⇧', 'O']],
        label: 'Open the agent as a full chat',
        when: 'with an agent open'
      },
      {
        keys: [['⌥', '⌘', 'K']],
        label: 'Keep the agent going until done',
        when: 'with an agent open'
      },
      {
        keys: [
          ['⌥', '⌘', '↑'],
          ['⌥', '⌘', '↓']
        ],
        label: "Previous / next project's Conductor"
      },
      {
        keys: [
          ['⌃', '⇥'],
          ['⌃', '⇧', '⇥']
        ],
        label: "Next / previous project's Conductor",
        when: 'outside a split'
      },
      {
        keys: [['⌘', '1–9']],
        label: 'Go to Conductor 1–9',
        when: "in the sidebar's order, then projects without one"
      },
      {
        keys: [
          ['⌃', '⌥', '⌘', '↑'],
          ['⌃', '⌥', '⌘', '↓']
        ],
        label: 'Move this Conductor up / down',
        when: 'or drag its card in the sidebar'
      },
      {
        keys: [['↑'], ['↓']],
        label: 'Move through the agents',
        when: 'message box not focused'
      },
      {
        keys: [
          ['⌥', '↑'],
          ['⌥', '↓']
        ],
        label: 'Move through the agents',
        when: 'even while typing'
      },
      { keys: [['↩']], label: 'Open the selected agent' },
      { keys: [['Esc'], ['⌘', '[']], label: 'Back to the agents list', when: 'in an opened agent' },
      { keys: [['⌘', ']']], label: 'Next agent / reopen the last one' },
      { keys: [['⌃', '⌘', 'A']], label: 'Show or hide the agents column' }
    ]
  },
  {
    title: 'Questions waiting on you',
    items: [
      { keys: [['⌘', '⇧', 'I']], label: 'Go to the newest question' },
      { keys: [['1–9']], label: 'Pick that option', when: 'on a question' },
      { keys: [['Esc']], label: 'Not now', when: 'on a question' }
    ]
  },
  {
    // renderer/src/lib/approval-keys.ts: on the Conductor's strip above Main's message box and on
    // a chat's own request card, wherever the request shows and that chat has the keyboard.
    title: 'Permission requests',
    items: [
      { keys: [['⌘', '↩']], label: 'Allow', when: 'message box not focused' },
      { keys: [['⌘', '⌫'], ['Esc']], label: 'Deny', when: 'Esc while the request has focus' },
      { keys: [['⌘', 'I']], label: 'Open the agent that asks', when: 'in the Conductor' },
      {
        keys: [
          ['⌘', '⇧', '↑'],
          ['⌘', '⇧', '↓']
        ],
        label: 'Previous / next request',
        when: 'when several agents wait'
      }
    ]
  },
  {
    title: 'Chat',
    items: [
      { keys: [['⌘', 'L'], ['/']], label: 'Focus the message box' },
      { keys: [['⌘', '↓']], label: 'Jump to the newest message' },
      { keys: [['⌘', '.']], label: 'Stop the agent' },
      { keys: [['⌘', '↩']], label: 'Send now, interrupting the agent', when: 'while it works' },
      {
        keys: [['↑'], ['↓']],
        label: 'Earlier messages you sent',
        when: 'in the message box, Conductor too'
      },
      { keys: [['⌘', 'S']], label: 'Set the message aside', when: 'in the message box' },
      {
        keys: [['⌘', 'P']],
        other: [['Ctrl', 'Shift', 'P']],
        label: 'Prompt library: insert, save and edit prompts'
      },
      {
        keys: [['⇥'], ['⇧', '⇥']],
        label: 'Next / previous [blank]',
        when: 'after inserting a prompt that has some'
      },
      { keys: [['⌘', '⇧', 'A']], label: 'Attach the latest screenshots' },
      { keys: [['⌘', '⇧', 'S']], label: 'Snip the browser or simulator' },
      { keys: [['⌥', 'Space']], label: 'Hold to dictate' }
    ]
  },
  {
    title: 'Chats & projects',
    items: [
      { keys: [['⌘', 'T']], label: 'New chat in this project' },
      { keys: [['⌘', 'N']], label: 'New project' },
      { keys: [['⌘', '⇧', 'N']], label: 'New group' },
      { keys: [['⌥', '⌘', '⇧', 'N']], label: 'New incognito chat' },
      { keys: [['⌘', 'K']], label: 'Command palette: search chats and actions' },
      { keys: [['⌘', 'F']], label: 'Find', when: 'agents in the Conductor, settings in Settings, chats elsewhere' },
      { keys: [['↑'], ['↓']], label: 'Walk the sessions', when: 'in the sidebar' }
    ]
  },
  {
    title: 'Window',
    items: [
      {
        keys: [
          ['⌥', '↑'],
          ['⌥', '↓']
        ],
        label: 'Move an agent or tool up / down in the strip',
        when: 'with its icon focused, or drag it'
      },
      {
        keys: [
          ['⌥', '←'],
          ['⌥', '→']
        ],
        label: 'Move a browser tab left / right',
        when: 'with the tab focused, or drag it'
      },
      { keys: [['⌃', '⌘', 'S']], label: 'Show or hide the sidebar' },
      { keys: [['⌘', 'B']], label: 'Toggle the preview' },
      { keys: [['⌘', '⇧', 'B']], label: 'Browser first' },
      { keys: [['⌘', 'Y']], other: [['Ctrl', 'H']], label: 'Browser history' },
      { keys: [['⌥', '⌘', 'B']], label: 'Bookmarks' },
      { keys: [['⌘', 'D']], label: 'Bookmark this page' },
      { keys: [['⌘', 'J']], label: 'Ask Superagent' },
      { keys: [['⌘', 'W']], label: 'Close the browser tab or split window' },
      { keys: [['⌘', 'R']], label: 'Reload the page' },
      { keys: [['⌘', 'F']], label: 'Find in the page', when: 'while the page has the keyboard' },
      {
        keys: [
          ['⌘', 'G'],
          ['⌘', '⇧', 'G']
        ],
        label: 'Next / previous match',
        when: 'while the page has the keyboard'
      },
      {
        keys: [
          ['⌃', '⇥'],
          ['⌃', '⇧', '⇥']
        ],
        label: 'Next / previous browser tab',
        when: 'while the page has the keyboard'
      },
      {
        keys: [['⌘', '⇧', 'T']],
        label: 'Reopen the closed browser tab',
        when: 'while the page has the keyboard'
      },
      {
        keys: [
          ['⌘', ','],
          ['⌘', '/']
        ],
        label: 'Settings / these shortcuts'
      },
      {
        keys: [
          ['⌘', '0'],
          ['⌘', '+'],
          ['⌘', '−']
        ],
        label: 'Actual size / zoom in / zoom out'
      }
    ]
  },
  {
    title: 'Split view',
    items: [
      { keys: [['⌘', '1–8']], label: 'Go to window 1–8' },
      {
        keys: [
          ['⌘', '⇧', '['],
          ['⌘', '⇧', ']']
        ],
        label: 'Previous / next window'
      },
      { keys: [['⌥', '⌘', '←↑→↓']], label: 'The window in that direction' },
      { keys: [['⌘', '⇧', '↩']], label: 'Zoom the window' }
    ]
  }
]

/** Step through a list by `d`, wrapping round; a current that is not in it starts at the end `d` points from. */
export function stepIn<T>(list: readonly T[], current: T | null | undefined, d: 1 | -1): T | null {
  if (list.length === 0) return null
  const at = current == null ? -1 : list.indexOf(current)
  if (at < 0) return d > 0 ? list[0] : list[list.length - 1]
  return list[(at + d + list.length) % list.length]
}

/** Step without wrapping (the agents list: ↓ on the last agent stays there). */
export function stepClamped<T>(
  list: readonly T[],
  current: T | null | undefined,
  d: 1 | -1
): T | null {
  if (list.length === 0) return null
  const at = current == null ? -1 : list.indexOf(current)
  if (at < 0) return d > 0 ? list[0] : list[list.length - 1]
  return list[Math.max(0, Math.min(list.length - 1, at + d))]
}

/** A digit key 1–9 (top row or keypad) as its number, else 0. */
export function digitOf(code: string): number {
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(code)
  return m ? Number(m[1]) : 0
}
