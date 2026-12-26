import { appleModelAllowed, appleQuick, appleStatus, appleWhyOff, prewarmAppleModel, stopAppleModel } from './apple-model'
import { appleModelRows } from '../shared/apple-chat'
import { askToOpen } from './open-request'
import { linkDot } from './dot-link'
import { bringAppForward } from './app-hotkey'
import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen, shell } from 'electron'
import { EventEmitter } from 'events'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import {
  activeSpaceId,
  createChat,
  DESKTOP_WORKSPACE_ID,
  ensureDesktopWorkspace,
  getChat,
  getWorkspace,
  kvGet,
  kvSet,
  markPendingBranch
} from './store'
import { broadcastToWindows } from './util'
import { logBus } from './companion/log'
import { askFromDot, stopFromDot } from './companion/rpc'
import { resolveGate } from './hooks'
import { dotProjects } from './dot-projects'
import { computerUseEnabled, glanceForDot } from './computer-use'
import { dotAvailableFor } from '../shared/dot-gate'
import { dotBounds, DOT_H as H, DOT_W as W, pointOnDot } from './dot-bounds'
import { QUIET, showInactiveForReal } from './quiet'
import { healthLog } from './health'
import { floatWanted, migrateDotSettings, panelBounds } from '../shared/dot-bar'
import {
  isSpeaking,
  setSpokenRepliesMuted,
  speak,
  speech,
  spokenRepliesMuted,
  stopSpeaking,
  stopVoiceProcess
} from './dot-speak'
import {
  dotHotkeyFrom,
  NO_DOT_HOTKEY,
  talkHotkeyFrom,
  type DotHotkeyState
} from '../shared/dot-hotkey'

/**
 * The dot: Superagent as a small tile floating over everything, bottom right.
 * Click it or press the hotkey, say where (Computer or a project) and what, and
 * the answer comes back beside it — without opening the main window.
 *
 * It is a window of its own: frameless, transparent, above every app and on
 * every Space. It is as big as its open panel all the time and lets the mouse
 * through wherever nothing is drawn, which is simpler and steadier than
 * resizing a window as a panel opens (the page says where it is solid).
 *
 * A request is an ordinary chat: a new conversation in the chosen project,
 * sent the way a phone sends one, so it has its own branch when it changes
 * code and is there in Superagent afterwards like any other. The dot only
 * watches that chat's events.
 */

const ENABLED_KEY = 'dot.enabled'
const FLOAT_KEY = 'dot.float'

/**
 * The menu-bar panel: the Dot's page in a window of its own, dropped under the
 * icon (main/tray.ts). The corner tile (`win`) is now the optional "also float
 * on screen"; both are the Dot's windows to everything that counts windows.
 */
let barWin: BrowserWindow | null = null
const BAR_W = 380
const BAR_H = 560
/** Something about the Dot changed that the menu-bar icon shows. */
export const dotBus = new EventEmitter()

/** What each Dot window's page says it is doing (by window id), for the icon. */
const flags = new Map<
  number,
  { listening: boolean; working: boolean; needsYou: boolean; usingMac: boolean }
>()
export function dotFlags(): {
  listening: boolean
  working: boolean
  needsYou: boolean
  usingMac: boolean
} {
  const all = [...flags.values()]
  return {
    listening: all.some((f) => f.listening),
    working: all.some((f) => f.working),
    needsYou: all.some((f) => f.needsYou),
    usingMac: all.some((f) => f.usingMac)
  }
}

let win: BrowserWindow | null = null
/** Chats the dot started: only their events are passed on to it. */
const watched = new Set<string>()
/**
 * Out of the way because Superagent's own window is in front. The dot is for
 * asking from anywhere else; with the app up you are already here. It comes
 * back the moment you go to another app, or close or minimise the window.
 */
let awayForApp = false

/** A conversation the dot started, so a tool call in it was asked from the dot. */
export function dotOwns(chatId: string | null | undefined): boolean {
  return !!chatId && watched.has(chatId)
}

/**
 * Asked, from the dot, to switch to a project: the dot's own target moves
 * there, and the next request goes to it. Superagent's window stays wherever
 * it is, which from the dot is out of the way.
 */
export function switchDotProject(workspaceId: string): boolean {
  if (dotWindows().length === 0) return false
  if (!dotProjects().some((p) => p.id === workspaceId)) return false
  send('dot:switch-project', workspaceId)
  return true
}

/**
 * Left out of the picture while an agent photographs the screen to see it: it
 * should see what is under the tile, not the tile. Only for that moment; the
 * rest of the time the dot is in your own screenshots like anything else (it
 * was out of every capture before, which made it impossible to show anyone).
 */
let curtains = 0
const CURTAIN_MS = 120
export async function outOfShot<T>(take: () => Promise<T>): Promise<T> {
  const shown = dotWindows().filter((w) => w.isVisible())
  if (shown.length === 0) return take()
  curtains += 1
  if (curtains === 1) {
    for (const w of shown) w.setContentProtection(true)
    // The window server takes a moment to leave it out.
    await new Promise((r) => setTimeout(r, CURTAIN_MS))
  }
  try {
    return await take()
  } finally {
    curtains -= 1
    if (curtains === 0) for (const w of dotWindows()) w.setContentProtection(false)
  }
}

/** The Dot's windows that exist: the corner tile and the menu-bar panel. */
function dotWindows(): BrowserWindow[] {
  return [win, barWin].filter((w): w is BrowserWindow => !!w && !w.isDestroyed())
}

/**
 * The Dot's window numbers (corner tile and menu-bar panel), to leave them out
 * of the live screen stream's frames as `outOfShot` leaves them out of a
 * capture. Empty when there are none.
 */
export function dotWindowNumbers(): number[] {
  const out: number[] = []
  for (const w of dotWindows()) {
    // "window:<CGWindowID>:0"
    const id = Number(w.getMediaSourceId().split(':')[1])
    if (Number.isFinite(id) && id > 0) out.push(id)
  }
  return out
}

/** One of the app's own windows, as against the dot: the window in question. */
function appWindow(w: BrowserWindow | null | undefined): w is BrowserWindow {
  return !!w && w !== win && w !== barWin && !w.isDestroyed()
}

/** Whether one of the app's own windows is in front right now. */
function appInFrontNow(): boolean {
  return BrowserWindow.getAllWindows().some(
    (w) => appWindow(w) && w.isFocused() && w.isVisible() && !w.isMinimized()
  )
}

/** On screen, never focused: the tile is not where the keyboard goes. */
function reveal(): void {
  if (!win || win.isDestroyed() || win.isVisible()) return
  if (!QUIET) win.showInactive()
  // A hidden test run that is checking how the tile really looks on screen:
  // the tile alone, never focused, with the app's own window still hidden.
  else if (process.env.COVE_E2E_SHOW_DOT === '1') showInactiveForReal.call(win)
}

/** Superagent's own window came to the front (true), or left it (false). */
function appInFront(front: boolean): void {
  awayForApp = front
  if (!win || win.isDestroyed()) return
  if (front) {
    // The panel, if open, closes with it: a question half-typed into a hidden
    // window would be a surprise when the tile comes back.
    // Only the corner tile steps aside: the menu-bar panel is opened on purpose, with the app in front or not.
    win.webContents.send('dot:away')
    win.hide()
  } else reveal()
}

/**
 * Off until turned on, in Settings → General or while setting up: a tile over
 * every app is not something to find on your screen unasked. (A test that is
 * about the dot has it on from the start.)
 */
export function dotAvailable(): boolean {
  return dotAvailableFor(app.getVersion(), process.env.COVE_E2E_DOT)
}

export function dotEnabled(): boolean {
  if (!dotAvailable()) return false
  const v = kvGet(ENABLED_KEY)
  if (v === '1') return true
  return v !== '0' && process.env.COVE_E2E_DOT === '1'
}

/** "Also float on screen": the corner tile, for anyone who had the floating Dot. */
export function dotFloats(): boolean {
  const v = kvGet(FLOAT_KEY)
  // A test about the corner tile has it from the start.
  return floatWanted(dotEnabled(), v == null && process.env.COVE_E2E_DOT === '1' ? '1' : v)
}

/**
 * The screen the dot is on: the one you are on, which is where the pointer is.
 * It follows you there (see follow) rather than waiting on the main screen for
 * someone working on the other one.
 */
let onDisplay: number | null = null

function place(): void {
  if (!win || win.isDestroyed()) return
  // A test run keeps to the main screen: where the pointer of whoever is
  // using the Mac happens to be is not its business.
  const here = process.env.COVE_USER_DATA
    ? screen.getPrimaryDisplay()
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  onDisplay = here.id
  // Always that screen's corner: it is not dragged about.
  win.setBounds(
    dotBounds(
      null,
      screen.getAllDisplays().map((d) => d.workArea),
      here.workArea
    )
  )
}

/** Move to the screen the pointer went to. Not with the panel open: it would jump mid-sentence. */
function follow(): void {
  if (!win || win.isDestroyed() || panelOpen || process.env.COVE_USER_DATA) return
  if (screen.getAllDisplays().length < 2) return
  const here = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  if (here.id !== onDisplay) place()
}

function send(channel: string, payload?: unknown): void {
  for (const w of dotWindows()) w.webContents.send(channel, payload)
}

/** The panel is open: its whole window can hold buttons, an Allow among them. */
let panelOpen = false

/**
 * Whether a point on the screen is on the dot: its whole window while the
 * panel is open, otherwise only the tile in its corner. Computer use asks,
 * so that an agent never clicks Superagent's own controls.
 */
export function dotCovers(x: number, y: number): boolean {
  // The menu-bar panel: its whole window, while it is up.
  if (barWin && !barWin.isDestroyed() && barWin.isVisible()) {
    const b = barWin.getBounds()
    if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return true
  }
  if (!win || win.isDestroyed() || !win.isVisible()) return false
  return pointOnDot(win.getBounds(), panelOpen, x, y)
}

export function isDotWindow(w: BrowserWindow | null | undefined): boolean {
  return !!w && (w === win || w === barWin)
}

function createDot(): void {
  if (!dotFloats()) return
  healthLog(
    `dot window created (setting ${kvGet(ENABLED_KEY) ?? 'unset'}, ${new Error().stack?.split('\n')[2]?.trim() ?? ''})`
  )
  if (win && !win.isDestroyed()) return
  win = new BrowserWindow({
    width: W,
    height: H,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // A panel, not a document window: it must not take the main window's place
    // as "the app's window", nor show in Mission Control as one.
    type: 'panel',
    alwaysOnTop: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // Everything is see-through and click-through until the page says otherwise.
  win.setIgnoreMouseEvents(true, { forward: true })
  place()
  if (is.dev && process.env['ELECTRON_RENDERER_URL'])
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#dot`)
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'dot' })
  win.once('ready-to-show', () => {
    // Made while the app's window is in front (turned on in Settings, say):
    // it waits for the window to go.
    if (appInFrontNow()) awayForApp = true
    else reveal()
  })
  win.on('closed', () => {
    win = null
  })
}

/**
 * After something else changed the app's process type back (remote control's
 * banner going, and the Dock icon brought back with it), make the dot float over
 * full-screen apps again, the way it was made. Returns false when there is no dot.
 */
export function refloatDot(): boolean {
  if (!win || win.isDestroyed()) return false
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  return true
}

/** The menu-bar panel's window, made once and kept hidden between uses. */
function createBar(): BrowserWindow {
  if (barWin && !barWin.isDestroyed()) return barWin
  const w = new BrowserWindow({
    width: BAR_W,
    height: BAR_H,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    type: 'panel',
    alwaysOnTop: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  barWin = w
  w.setAlwaysOnTop(true, 'pop-up-menu')
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // See-through and click-through until the page says it is over the panel.
  w.setIgnoreMouseEvents(true, { forward: true })
  if (is.dev && process.env['ELECTRON_RENDERER_URL'])
    void w.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#dot-bar`)
  else void w.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'dot-bar' })
  // Like any menu-bar panel: a click elsewhere puts it away (not while it is
  // being held for hold-to-talk, nor while a test keeps it up).
  w.on('blur', () => {
    if (holding || process.env.COVE_E2E_KEEP_BAR === '1') return
    closeBarPanel()
  })
  w.on('closed', () => {
    flags.delete(w.id)
    if (barWin === w) barWin = null
    barOpen = false
    dotBus.emit('changed')
  })
  return w
}

let holding = false
let barHiddenAt = 0

/**
 * The menu-bar panel's page, loaded and hidden, for features that listen with its microphone
 * code without showing it (dictate anywhere). Null when it cannot be made.
 */
export async function barPageForDictation(): Promise<Electron.WebContents | null> {
  const w = createBar()
  if (w.isDestroyed()) return null
  if (w.webContents.isLoading())
    await new Promise<void>((r) => w.webContents.once('did-finish-load', () => r()))
  return w.isDestroyed() ? null : w.webContents
}

/** Make the panel's window and load its page, hidden, ahead of the first click (it is shown with no load wait). */
export function warmBarPanel(): void {
  // A test run that is not about the menu bar keeps to its own windows (older specs pick "the window that is not #dot").
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_WARM_BAR !== '1') return
  if (dotEnabled()) createBar()
}

/** Open as far as the Dot is concerned. A hidden test run never shows the window, but the panel is still "open". */
let barOpen = false
export function barPanelOpen(): boolean {
  return barOpen && !!barWin && !barWin.isDestroyed()
}

/** Put the panel under the icon (its bounds), and tell its page to open. */
export function openBarPanel(icon: Electron.Rectangle, focus = true): void {
  const w = createBar()
  const area = screen.getDisplayMatching(icon).workArea
  w.setBounds(panelBounds(icon, { width: BAR_W, height: BAR_H }, area))
  const show = (): void => {
    if (!w.isDestroyed()) {
      barOpen = true
      dotBus.emit('changed')
      if (focus && !QUIET) w.show()
      else if (!QUIET) w.showInactive()
      else if (process.env.COVE_E2E_SHOW_DOT === '1') showInactiveForReal.call(w)
      if (focus && !QUIET) w.focus()
      w.webContents.send('dot:bar-shown')
    }
  }
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', show)
  else show()
}

export function closeBarPanel(): void {
  if (!barWin || barWin.isDestroyed() || !barOpen) return
  barOpen = false
  barHiddenAt = Date.now()
  barWin.webContents.send('dot:bar-hidden')
  barWin.hide()
  dotBus.emit('changed')
}

/** A click on the icon: opens the panel, or puts it away. A click that only ended a blur does not reopen it. */
export function toggleBarPanel(icon: Electron.Rectangle): void {
  if (barPanelOpen()) return closeBarPanel()
  if (Date.now() - barHiddenAt < 250) return
  openBarPanel(icon)
}

/** Hold-to-talk on the icon: the panel opens listening (never taking the keyboard) while the press lasts... */
export function holdTalkStart(icon: Electron.Rectangle): void {
  holding = true
  if (isSpeaking()) stopSpeaking()
  openBarPanel(icon, false)
  const go = (): void => {
    // Let go before the page was told: its release has gone by, so it would listen for good.
    if (!holding) return
    if (barWin && !barWin.isDestroyed()) barWin.webContents.send('dot:hold', true)
  }
  if (barWin?.webContents.isLoading())
    barWin.webContents.once('did-finish-load', () => setTimeout(go, 60))
  else setTimeout(go, 60)
}

/** ...and its release sends what was said. */
export function holdTalkEnd(): void {
  if (!holding) return
  holding = false
  if (barWin && !barWin.isDestroyed()) barWin.webContents.send('dot:hold', false)
}

/**
 * Every microphone the Dot's pages hold goes off, now. The talk shortcut is press / press again and
 * a hold on the icon ends with its release: neither second half comes once the Mac sleeps, locks or
 * goes to another user, and it would listen to the room until someone was back.
 */
function micOff(): void {
  holding = false
  send('dot:mic-off')
}

export function dotSpeaking(): boolean {
  return isSpeaking()
}

function destroyBar(): void {
  const w = barWin
  barWin = null
  barOpen = false
  holding = false
  try {
    if (w && !w.isDestroyed()) w.destroy()
  } catch (e) {
    console.error('[dot] bar destroy failed', e)
  }
}

/** The window that takes the summon and talk shortcuts: the corner tile if it floats, else the menu-bar panel. */
function shortcutTarget(): 'float' | 'bar' {
  return dotFloats() ? 'float' : 'bar'
}

/** Where the menu-bar icon is, for a shortcut: set by tray.ts. */
let iconBoundsNow: () => Electron.Rectangle | null = () => null
export function setIconBoundsProbe(f: () => Electron.Rectangle | null): void {
  iconBoundsNow = f
}
function barFromShortcut(): boolean {
  const b = iconBoundsNow()
  if (!b) return false
  openBarPanel(b)
  return true
}

function destroyDot(): void {
  // The reference goes first: a destroy that throws must not leave a window
  // the rest of this module still thinks is the dot, showing it again.
  const w = win
  win = null
  awayForApp = false
  try {
    if (w && !w.isDestroyed()) w.destroy()
  } catch (e) {
    console.error('[dot] destroy failed', e)
  }
}

const HOTKEY_KEY = 'dot.hotkey'
/** What is registered now, so it can be let go of before another is taken. */
let held: string | null = null
/** Whether the system gave us the chosen shortcut. */
let hotkeyOk = true

export function dotHotkey(): DotHotkeyState {
  return { hotkey: dotHotkeyFrom(kvGet(HOTKEY_KEY)), ok: hotkeyOk }
}

/**
 * Take the chosen shortcut, letting go of the last. The system refuses one
 * another app already has, without a word: `register` just answers false. That
 * is kept, so Settings can say the shortcut is taken instead of leaving a
 * shortcut that does nothing.
 */
function registerHotkey(): void {
  if (held) globalShortcut.unregister(held)
  held = null
  hotkeyOk = true
  const want = dotHotkeyFrom(kvGet(HOTKEY_KEY))
  if (!dotEnabled() || want === NO_DOT_HOTKEY) return
  try {
    hotkeyOk = globalShortcut.register(want, () => {
      if (shortcutTarget() === 'bar') {
        const b = iconBoundsNow()
        if (b) toggleBarPanel(b)
        return
      }
      if (!win || win.isDestroyed()) createDot()
      else if (!panelOpen) place()
      win?.show()
      win?.focus()
      win?.webContents.send('dot:summon')
    })
  } catch {
    hotkeyOk = false
  }
  if (hotkeyOk) held = want
}

const TALK_KEY = 'dot.talkHotkey'
let talkHeld: string | null = null
let talkOk = true

export function talkHotkey(): DotHotkeyState {
  return { hotkey: talkHotkeyFrom(kvGet(TALK_KEY)), ok: talkOk }
}

/** The shortcut for speaking to the dot: it opens listening; pressed again, it sends. */
function registerTalkHotkey(): void {
  if (talkHeld) globalShortcut.unregister(talkHeld)
  talkHeld = null
  talkOk = true
  const want = talkHotkeyFrom(kvGet(TALK_KEY))
  if (!dotEnabled() || want === NO_DOT_HOTKEY) return
  try {
    talkOk = globalShortcut.register(want, () => {
      if (shortcutTarget() === 'bar') {
        if (!barPanelOpen() && !barFromShortcut()) return
        const w = barWin
        // The page is told once it is up; a press on an open panel goes straight through.
        if (w && !w.isDestroyed())
          setTimeout(() => w.webContents.send('dot:talk'), barPanelOpen() ? 0 : 120)
        return
      }
      if (!win || win.isDestroyed()) createDot()
      win?.show()
      win?.focus()
      win?.webContents.send('dot:talk')
    })
  } catch {
    talkOk = false
  }
  if (talkOk) talkHeld = want
}

export function setTalkHotkey(accelerator: string): DotHotkeyState {
  kvSet(TALK_KEY, talkHotkeyFrom(accelerator))
  registerTalkHotkey()
  const state = talkHotkey()
  broadcastToWindows('dot:talk-hotkey', state)
  return state
}

export function setDotHotkey(accelerator: string): DotHotkeyState {
  kvSet(HOTKEY_KEY, dotHotkeyFrom(accelerator))
  registerHotkey()
  const state = dotHotkey()
  broadcastToWindows('dot:hotkey', state)
  return state
}

export function setDotEnabled(on: boolean, by = 'main'): boolean {
  // Every change, with who asked: the dot came back on three times in two
  // days and each time nothing on the Mac could say what had turned it on.
  healthLog(`dot ${on ? 'on' : 'off'} by ${by} (was ${kvGet(ENABLED_KEY) ?? 'unset'})`)
  kvSet(ENABLED_KEY, on ? '1' : '0')
  if (on) createDot()
  else {
    destroyDot()
    destroyBar()
  }
  registerHotkey()
  registerTalkHotkey()
  broadcastToWindows('dot:enabled', on)
  broadcastToWindows('dot:hotkey', dotHotkey())
  dotBus.emit('changed')
  return on
}

/** "Also float on screen": the corner tile, on top of the menu-bar Dot. */
export function setDotFloat(on: boolean): boolean {
  kvSet(FLOAT_KEY, on ? '1' : '0')
  if (on) createDot()
  else destroyDot()
  broadcastToWindows('dot:float', dotFloats())
  return dotFloats()
}

export function registerDot(): void {
  linkDot({ owns: dotOwns, switchTo: switchDotProject })
  // Out of the way while the app's own window is in front, back when it is not.
  // Any window of the app's counts; a window closing, hiding or minimising is
  // checked against the rest, since a dialog going does not mean the app did.
  app.on('browser-window-focus', (_e, w) => {
    if (appWindow(w)) appInFront(true)
  })
  app.on('browser-window-blur', (_e, w) => {
    if (w !== win) appInFront(appInFrontNow())
  })
  app.on('browser-window-created', (_e, w) => {
    if (w === win) return
    const left = (): void => appInFront(appInFrontNow())
    w.on('hide', left)
    w.on('minimize', left)
    w.on('closed', left)
  })
  ipcMain.handle('dot:away', () => awayForApp)
  powerMonitor.on('suspend', micOff)
  powerMonitor.on('lock-screen', micOff)
  powerMonitor.on('user-did-resign-active', micOff)
  // Events are the quick way; this is the sure way. Whatever focus event went
  // missing (the app switcher, a Space change, a window closing as another
  // opened), within a moment the dot is where it should be: hidden while one
  // of the app's windows is in front, on screen otherwise. The first version
  // trusted the events alone and the dot stayed gone.
  setInterval(() => {
    if (!win || win.isDestroyed()) return
    // Off means no dot, whatever put one up: a window still here with the
    // setting off (the user turned it off and it was back) is taken down,
    // not reasoned about.
    if (!dotEnabled() || !dotFloats()) {
      console.error('[dot] a dot window with the setting off; taking it down')
      destroyDot()
      return
    }
    if (QUIET) return
    const front = appInFrontNow()
    if (front !== awayForApp || front === win.isVisible()) appInFront(front)
  }, 600).unref()
  // A hidden test run stands in for the agent, and so for dot:ask; this is how
  // it says a conversation is the dot's.
  if (process.env.COVE_E2E_DOT === '1')
    (globalThis as { dotOwn?: (id: string) => void }).dotOwn = (id) => {
      watched.add(id)
    }
  if (process.env.COVE_E2E_DOT === '1')
    (globalThis as { dotNumbers?: () => number[] }).dotNumbers = dotWindowNumbers
  ipcMain.handle('dot:enabled', () => dotEnabled())
  ipcMain.handle('dot:available', () => dotAvailable())
  ipcMain.handle('dot:set-enabled', (e, on: boolean) =>
    setDotEnabled(!!on, `window ${e.sender.id} ${e.sender.getURL().split('/').pop() ?? ''}`)
  )
  ipcMain.handle('dot:projects', () => dotProjects())
  ipcMain.handle('dot:hotkey', () => dotHotkey())
  ipcMain.handle('dot:talk-hotkey', () => talkHotkey())
  ipcMain.handle('dot:set-talk-hotkey', (_e, accelerator: string) =>
    setTalkHotkey(String(accelerator))
  )
  ipcMain.handle('dot:set-hotkey', (_e, accelerator: string) => setDotHotkey(String(accelerator)))

  /** The page is solid under the pointer (true) or see-through (false). */
  ipcMain.on('dot:solid', (e, solid: boolean) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w || w.isDestroyed() || !isDotWindow(w)) return
    w.setIgnoreMouseEvents(!solid, { forward: true })
  })
  /** The panel opened and wants the keyboard; closed, it gives it back. */
  ipcMain.on('dot:focus', (e, want: boolean) => {
    const from = BrowserWindow.fromWebContents(e.sender)
    // The menu-bar panel is its own window: closing the panel puts it away.
    if (from && from === barWin) {
      if (!want) closeBarPanel()
      return
    }
    panelOpen = !!want
    if (!win || win.isDestroyed()) return
    if (want) {
      win.show()
      win.focus()
    } else win.blur()
  })
  /** What a Dot page is doing, for the menu-bar icon. */
  ipcMain.on(
    'dot:state',
    (e, f: { listening?: boolean; working?: boolean; needsYou?: boolean; usingMac?: boolean }) => {
      const w = BrowserWindow.fromWebContents(e.sender)
      if (!w || !isDotWindow(w)) return
      flags.set(w.id, {
        listening: !!f?.listening,
        working: !!f?.working,
        needsYou: !!f?.needsYou,
        usingMac: !!f?.usingMac
      })
      dotBus.emit('changed')
    }
  )
  // Spoken replies (main/dot-speak.ts, rules in shared/speak.ts). The page
  // decides (the request was spoken, not muted); main speaks and tells every
  // Dot page when it starts and stops, so the microphone is paused meanwhile.
  speech.on('speaking', (on: boolean) => {
    send('dot:speaking', on)
    dotBus.emit('changed')
  })
  speech.on('muted', (m: boolean) => send('dot:muted', m))
  ipcMain.handle('dot:speak', (_e, answer: string) => speak(String(answer ?? '')))
  ipcMain.handle('dot:speaking', () => isSpeaking())
  ipcMain.on('dot:speak-stop', () => void stopSpeaking())
  ipcMain.handle('dot:muted', () => spokenRepliesMuted())
  ipcMain.handle('dot:set-muted', (_e, m: boolean) => {
    setSpokenRepliesMuted(!!m)
    return spokenRepliesMuted()
  })
  // The page asks on mount: it may have loaded after the panel was told to open.
  ipcMain.handle('dot:bar-open', () => barPanelOpen())
  ipcMain.handle('dot:float', () => dotFloats())
  ipcMain.handle('dot:set-float', (_e, on: boolean) => setDotFloat(!!on))
  /**
   * The Dot's first words for a new request, from Apple's on-device model while the agent starts:
   * a short answer to a simple question, or what the agent is about to do. Null where Apple
   * Intelligence cannot answer; the Dot then shows "Starting…" as before.
   */
  ipcMain.handle('dot:quick', (_e, text: string) => appleQuick(String(text ?? '').trim()))
  ipcMain.on('dot:prewarm', () => void prewarmAppleModel())
  /**
   * Apple's two models for a chat's model menu (shared/apple-chat.ts), each with whether this Mac
   * can use it now and the honest line why not. `fresh` asks the helper again (the menu opening).
   */
  ipcMain.handle('apple:models', async (_e, fresh?: boolean) => {
    const s = appleModelAllowed() ? await appleStatus(!!fresh) : null
    return appleModelRows(s, s ? undefined : appleWhyOff())
  })
  ipcMain.on('apple:open-settings', () => {
    void shell.openExternal('x-apple.systempreferences:com.apple.Siri-Settings.extension')
  })
  /** A request: a new chat in the chosen project, sent like a phone sends one. */
  ipcMain.handle('dot:ask', async (_e, workspaceId: string, text: string, into?: string) => {
    const said = String(text ?? '').trim()
    if (!said) return { ok: false as const, error: 'Nothing to send.' }
    // What was on screen when the question was asked — taken now, before
    // anything slow (cutting a branch, starting an agent) has had time to
    // change it. A question about "this error" is about the screen of the
    // moment it was typed, not the one three seconds later.
    const prior = into && watched.has(into) ? getChat(into) : undefined
    // The same for the workspace: a new chat belongs to the one it was asked in.
    const space = activeSpaceId()
    const seen = await glanceForDot(prior?.id ?? 'dot')
    const shot = seen ? [seen] : []
    // A follow-up: the same conversation, so it knows what was just said. Sent
    // the way a phone's next message is, which waits its turn if one is running.
    if (prior) {
      const sent = await askFromDot(prior.id, said, shot)
      return sent.ok
        ? { ok: true as const, chatId: prior.id, workspaceId: prior.workspaceId, saw: !!seen }
        : { ok: false as const, error: sent.error }
    }
    const wsId =
      workspaceId === DESKTOP_WORKSPACE_ID ? ensureDesktopWorkspace().workspaceId : workspaceId
    if (!getWorkspace(wsId)) return { ok: false as const, error: 'That project is gone.' }
    const chatId = createChat(wsId, undefined, false, space)
    // A project chat gets its own branch the moment it is about to change code.
    if (wsId !== DESKTOP_WORKSPACE_ID) markPendingBranch(chatId)
    watched.add(chatId)
    broadcastToWindows('projects:changed', {})
    const sent = await askFromDot(chatId, said, shot)
    if (!sent.ok) {
      watched.delete(chatId)
      return { ok: false as const, error: sent.error }
    }
    return { ok: true as const, chatId, workspaceId: wsId, saw: !!seen }
  })
  /** A project picked in the dot's list to go to, rather than to ask in. */
  ipcMain.on('dot:open-project', (_e, workspaceId: string) => {
    const id = String(workspaceId)
    if (!dotProjects().some((p) => p.id === id && p.kind !== 'computer')) return
    if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
    askToOpen(id, '')
  })
  ipcMain.handle('dot:stop', (_e, chatId: string) => stopFromDot(String(chatId)))
  ipcMain.handle('dot:answer', (_e, id: string, approve: boolean) =>
    resolveGate(String(id), !!approve, false, 'desktop')
  )
  /** "Open in Superagent": bring the main window up on that conversation. */
  ipcMain.on('dot:open', (_e, chatId: string) => {
    const chat = getChat(String(chatId))
    if (!chat) return
    // The window may have been closed: Superagent goes on without it, and
    // this is the way back in. It is opened again, and told where to go
    // once it is up (open-request.ts).
    if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
    askToOpen(chat.workspaceId, chat.id)
  })

  logBus.on('event', ({ event }: { event: { chatId: string; data: unknown } }) => {
    if (watched.has(event.chatId)) send('dot:event', { chatId: event.chatId, data: event.data })
  })
  logBus.on('delta', (p: { chatId: string; text: string }) => {
    if (watched.has(p.chatId)) send('dot:delta', p)
  })

  // Never in a test run unless the test is about the dot: a second window would
  // be "the first window" to some of them.
  const wanted = process.env.COVE_USER_DATA ? process.env.COVE_E2E_DOT === '1' : true
  if (!wanted) return
  void app.whenReady().then(() => {
    // The two old switches (the floating Dot, Computer use) are one: carry
    // over what each person had on, once (shared/dot-bar.ts).
    const carried = migrateDotSettings(kvGet, computerUseEnabled())
    for (const [k, v] of Object.entries(carried)) kvSet(k, v)
    if (dotEnabled()) createDot()
    registerHotkey()
    registerTalkHotkey()
    // No event says the pointer changed screens; a look twice a second is
    // nothing, and only with a second screen is there anything to do.
    setInterval(follow, 500).unref()
    screen.on('display-removed', place)
    screen.on('display-metrics-changed', place)
  })
  app.on('will-quit', () => {
    stopSpeaking()
    stopVoiceProcess()
    stopAppleModel()
    if (held) globalShortcut.unregister(held)
    if (talkHeld) globalShortcut.unregister(talkHeld)
  })
}
