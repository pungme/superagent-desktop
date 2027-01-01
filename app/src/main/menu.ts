import { app, Menu, BrowserWindow, shell } from 'electron'
import { sendFloatCommand } from './float-chat'
import type { FloatCommand } from '../shared/float-chat'
import { ALT_SIDEBAR_KEY, acceleratorOf, comboOf, sidebarKeyFrom } from '../shared/shortcuts'
import { kvGet } from './store'

/**
 * A proper native macOS menu bar — one of the biggest "feels native" signals.
 * Standard App/File/Edit/View/Window roles plus a few Superagent actions that send
 * to the focused renderer.
 */

/** Zoom the window, then let every native pane re-measure against it. */
function setZoom(dir: 'in' | 'out' | 'reset'): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  const now = wc.getZoomFactor() || 1
  const next =
    dir === 'reset' ? 1 : dir === 'in' ? Math.min(3, now * 1.1) : Math.max(0.3, now / 1.1)
  wc.setZoomFactor(next)
  // A zoom changes every rect in the window at once, and nothing else would
  // tell the panes.
  wc.send('browser:resync')
}

/**
 * The window a menu command goes to: the focused one, else the app's own window. A key pressed
 * while an auxiliary window (the Dot, a banner) or no window of ours has focus used to go nowhere,
 * so the sidebar key "did nothing".
 */
export function menuTarget(): BrowserWindow | null {
  const live = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
  return BrowserWindow.getFocusedWindow() ?? live.find((w) => w.isVisible()) ?? live[0] ?? null
}

function send(channel: string): void {
  menuTarget()?.webContents.send(channel)
}

/** ⌘J and ⌘⇧J go to the floating chat when there is one; otherwise they turn browser first on. */
function floatCommand(cmd: FloatCommand): void {
  const win = BrowserWindow.getFocusedWindow()
  if (!win) return
  if (!sendFloatCommand(win, cmd)) win.webContents.send('menu:float-command', cmd)
}

export function buildMenu(): void {
  const isMac = process.platform === 'darwin'
  const sidebarKey = sidebarKeyFrom(kvGet('app.sidebarKey'))

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                label: 'Settings…',
                accelerator: 'CmdOrCtrl+,',
                click: () => send('menu:settings')
              },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        // A new conversation in the project on screen: ⌘T, a new tab in every
        // browser. ⌘N stays New Project, which people already have in their hands.
        {
          label: 'New Chat in Project',
          accelerator: 'CmdOrCtrl+T',
          click: () => send('menu:new-chat-here')
        },
        // A conversation that needs no project, in Chats.
        {
          label: 'New Chat',
          click: () => send('menu:new-chat')
        },
        // Kept only while Superagent is open, and never on the phone.
        {
          label: 'New Incognito Chat',
          accelerator: 'Alt+CmdOrCtrl+Shift+N',
          click: () => send('menu:new-incognito-chat')
        },
        {
          label: 'New Project…',
          accelerator: 'CmdOrCtrl+N',
          click: () => send('menu:new-project')
        },
        {
          label: 'New Group',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => send('menu:new-group')
        },
        { type: 'separator' },
        // Cmd+W means "close the tab" in every browser, and this is a browser —
        // so it must NOT be the window's `close` role. That role (its default
        // Cmd+W) quietly closed the whole window: on macOS the app then sat
        // windowless in the Dock ("it closed itself, I had to click the icon to
        // get it back"), and on Windows/Linux it quit outright. Route it to the
        // renderer instead, which closes the active browser tab (or does nothing
        // rather than killing the window). The red traffic light / Cmd+Q still
        // close the window and quit.
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => send('menu:close-tab')
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        // In the Conductor it searches the agents; anywhere else it searches the chats (⌘K's list).
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => send('menu:find') }
      ]
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Command Palette',
          accelerator: 'CmdOrCtrl+K',
          click: () => send('menu:command-palette')
        },
        // Reachable from the palette now, so it no longer needs its own chord
        // — Superhuman's own pattern: expose an action there first, and only
        // frequent ones earn a direct shortcut.
        { label: 'Skills', click: () => send('menu:skills') },
        { label: 'Routines', click: () => send('menu:routines') },
        {
          // Cmd+R means "reload the page" in every browser; it must not be
          // spent on opening a panel.
          label: 'Reload Page',
          accelerator: 'CmdOrCtrl+R',
          click: () => send('menu:reload-page')
        },
        {
          label: 'Reload Page Ignoring Cache',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => send('menu:reload-page-hard')
        },
        // The sidebar folds with the person's key (⌃⌘S unless changed in Settings →
        // Keyboard) wherever focus is: a page or the simulator holds the keys, so a
        // renderer keydown was heard only by the chat. ⌘\ stays as a second key, in a
        // hidden twin, for people whose 1Password does not take it.
        {
          label: 'Toggle Sidebar',
          accelerator: sidebarKey,
          click: () => send('menu:toggle-sidebar')
        },
        ...(comboOf(sidebarKey) === comboOf(ALT_SIDEBAR_KEY)
          ? []
          : [
              {
                label: 'Toggle Sidebar (⌘\\)',
                accelerator: ALT_SIDEBAR_KEY,
                visible: false,
                acceleratorWorksWhenHidden: true,
                click: () => send('menu:toggle-sidebar')
              }
            ]),
        // The Conductor's agents column, beside the sidebar's chord.
        {
          label: 'Toggle Agents Column',
          accelerator: 'Control+Command+A',
          click: () => send('menu:toggle-agents')
        },
        {
          label: 'Toggle Preview',
          accelerator: 'CmdOrCtrl+B',
          click: () => send('menu:toggle-preview')
        },
        // The person's own terminal beside the chat (⌃` as in VS Code; ⌘` is the Mac's window switch).
        {
          label: 'Toggle Terminal',
          accelerator: 'Control+`',
          click: () => send('menu:toggle-terminal')
        },
        // Browser first: the page fills the window and the chat floats over it.
        {
          label: 'Browser First',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => send('menu:browser-first')
        },
        {
          label: 'Browser History',
          accelerator: acceleratorOf('browser-history', isMac),
          click: () => send('menu:browser-history')
        },
        {
          label: 'Bookmarks',
          accelerator: acceleratorOf('bookmarks', isMac),
          click: () => send('menu:browser-bookmarks')
        },
        {
          label: 'Bookmark This Page',
          accelerator: acceleratorOf('bookmark-page', isMac),
          click: () => send('menu:bookmark-page')
        },
        {
          label: 'Ask Superagent',
          accelerator: 'CmdOrCtrl+J',
          click: () => floatCommand('toggle')
        },
        {
          label: 'Show the Whole Chat',
          accelerator: 'CmdOrCtrl+Shift+J',
          click: () => floatCommand('full')
        },
        { type: 'separator' },
        // Not the built-in roles: those zoom the window without telling anything
        // else, and a native pane is placed in window pixels while the renderer
        // measures in CSS pixels — the two agree only at 100%.
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => setZoom('reset') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => setZoom('in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => setZoom('out') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      // Moving between Conductors and agents. Items marked `registerAccelerator: false` are
      // answered by the page (they mean something only where the agents list is), the menu only
      // shows their key.
      label: 'Go',
      submenu: [
        {
          label: 'Conductor',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => send('menu:conductor')
        },
        {
          label: "Previous Project's Conductor",
          accelerator: 'Alt+CmdOrCtrl+Up',
          click: () => send('menu:conductor-prev')
        },
        {
          label: "Next Project's Conductor",
          accelerator: 'Alt+CmdOrCtrl+Down',
          click: () => send('menu:conductor-next')
        },
        {
          label: 'Move Conductor Up',
          accelerator: 'Control+Alt+CmdOrCtrl+Up',
          click: () => send('menu:conductor-move-up')
        },
        {
          label: 'Move Conductor Down',
          accelerator: 'Control+Alt+CmdOrCtrl+Down',
          click: () => send('menu:conductor-move-down')
        },
        { type: 'separator' },
        {
          label: 'Back to Agents',
          accelerator: 'CmdOrCtrl+[',
          registerAccelerator: false,
          click: () => send('menu:agents-back')
        },
        {
          label: 'Next Agent',
          accelerator: 'CmdOrCtrl+]',
          registerAccelerator: false,
          click: () => send('menu:agents-forward')
        },
        { type: 'separator' },
        // The opened agent's two header buttons (answered by the Conductor's list: only an opened agent has them).
        {
          label: 'Open Agent as Full Chat',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => send('menu:agent-full')
        },
        {
          label: 'Keep Agent Going Until Done',
          accelerator: 'Alt+CmdOrCtrl+K',
          click: () => send('menu:agent-keep')
        },
        { type: 'separator' },
        {
          label: 'Newest Question for You',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => send('menu:question')
        },
        // ⌘1–⌘9: the Nth Conductor in the sidebar's order, then the projects without one. Hidden (nine numbered lines say nothing); the
        // cheat sheet lists them. In a split the page takes ⌘1–8 first, for its windows.
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
          label: `Project ${n}`,
          accelerator: `CmdOrCtrl+${n}`,
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: () => send(`menu:project-${n}`)
        }))
      ]
    },
    {
      label: 'Chat',
      submenu: [
        {
          label: 'Focus Message Box',
          accelerator: 'CmdOrCtrl+L',
          click: () => send('menu:focus-composer')
        },
        // The page answers ⌘↓: in the message box it still moves the caret to the end until the
        // caret is already there.
        {
          label: 'Jump to Newest Message',
          accelerator: 'CmdOrCtrl+Down',
          registerAccelerator: false,
          click: () => send('menu:newest')
        },
        {
          label: 'Prompt Library…',
          accelerator: acceleratorOf('prompts', isMac),
          click: () => send('menu:prompts')
        },
        { label: 'Stop Agent', accelerator: 'CmdOrCtrl+.', click: () => send('menu:stop') }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ role: 'front' as const }] : [])
      ]
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Keyboard Shortcuts',
          accelerator: 'CmdOrCtrl+/',
          click: () => send('menu:shortcuts')
        },
        { type: 'separator' },
        {
          label: 'Superagent on GitHub',
          click: () => shell.openExternal('https://github.com/pungme/superagent-desktop')
        }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
