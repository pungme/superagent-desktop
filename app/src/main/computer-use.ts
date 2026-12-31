import { agentActs, axSelfArgs, keysRefusal, listsMayShow, noteOwnKeys, ownKeyEnd, pointRefusal, readScene, watchLists, type OwnLists, type SelfScene } from './self-guard'
import { dotAvailableFor } from '../shared/dot-gate'
import { SELF_PERSON_TYPING, personIsTyping } from '../shared/self-guard'
import { execFile, type ChildProcess } from 'child_process'
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
  shell,
  systemPreferences,
  Notification
} from 'electron'
import { existsSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { getChat } from './store'
import { settingGet, settingSet } from './computer-settings'
import { recentComputerLog } from './computer-log'
import { broadcastToWindows } from './util'
import {
  stopPauses,
  loadPauseSettings,
  pauseMs,
  pauseAlwaysAsk,
  setPauseSettings
} from './computer-pause'
import { startKeyWatch, stopKeyWatch, keyWatchState } from './keywatch'
import { ScreenStream, frameUsable } from './screen-stream'
import { within } from './promise-timeout'
import {
  OVERLAY_MAX_SHAPES,
  SPEED_FACTOR,
  overlayArgs,
  parseColor,
  parseSpeed,
  type CursorSpeed,
  type OverlayColor,
  type OverlaySpec
} from '../shared/computer-overlay'
import {
  WATCH_SIZE,
  addPhase,
  noteSettled,
  pauseAfter,
  phase,
  ringLead,
  settleFromChanges,
  stableFloor,
  settleScreen,
  type PauseKind
} from './computer-timing'
import type { AgentImage } from './agent-backend'
import {
  appFrom,
  ringLabel,
  overlaps,
  mayGlance,
  coverApps,
  coverAreas,
  coverOthers,
  windowsInFront,
  type LaidWindow,
  type ScreenArea,
  cleanAppName,
  describeControls,
  describeControlsByName,
  riskyControl,
  SHOT_MAX_WIDTH,
  type UiControl,
  zoomRect,
  normalKeyCombo,
  ownerApp,
  typedLines,
  heldByAnother,
  isSelfApp,
  OFF_LIMITS_NAMES,
  waitsOnUser,
  type AppRef,
  COMPUTER_STOP_HOTKEY,
  consentStands,
  focusMoved,
  pointerMoved,
  offLimitsApp,
  shellApp,
  shotSize,
  toScreenPoint,
  type Shot
} from '../shared/computer-use'

/**
 * Computer use: the agent looking at this Mac's screen and working its mouse
 * and keyboard, in any app. Off unless turned on in Settings, and then only
 * with the two permissions macOS keeps for exactly this: Screen Recording, to
 * see, and Accessibility, to act.
 *
 * Seeing is a screenshot of one display, scaled so it is cheap to send on
 * every step. Acting is native/cuse.c, which posts the events a mouse and a
 * keyboard post. Points are named on the screenshot and mapped back to the
 * screen here, so the agent never needs to know about scale or displays.
 *
 * Three things keep it in hand. A conversation has to be allowed to use the
 * Mac before its first action, and is asked again once it has been idle. While
 * anything is being controlled, ⌥Esc stops it from whatever app is in front.
 * And the windows are told, so there is something on screen that says so.
 */

const KEY = 'computer.enabled'

/**
 * Read from the store once, then held here and changed only by the user in
 * Settings. An agent's shell can write to the store's file; that must not be a
 * way to turn this on, or to empty the list of apps it stays out of.
 */
let enabledNow: boolean | null = null
let deniedNow: AppRef[] | null = null

/**
 * Turned on by a yes to the first request (computer-tools.ts), the same way
 * Settings turns it on: it was off by default and the only way on was a
 * switch nobody was told about, so "what do you see?" got "I cannot see".
 * The switch in Settings still turns it off.
 */
export function enableComputerUse(): void {
  enabledNow = true
  settingSet(KEY, '1')
  broadcastToWindows('computer:changed')
}

/** The one place the switch is changed (Settings, the menu bar's right-click menu). */
export function setComputerUseOn(on: boolean): void {
  enabledNow = on
  settingSet(KEY, on ? '1' : '0')
  if (!on) stopComputerUse()
  broadcastToWindows('computer:changed')
}

export function computerUseEnabled(): boolean {
  // Beta channel only, with the Dot (shared/dot-gate.ts).
  if (!dotAvailableFor(app.getVersion(), process.env.COVE_E2E_DOT)) return false
  if (enabledNow === null) {
    const v = settingGet(KEY)
    if (v === undefined) return false
    enabledNow = v === '1'
  }
  return process.platform === 'darwin' && enabledNow
}

function ringPath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'ring')]
    : [join(__dirname, '../../native/ring'), join(process.cwd(), 'native/ring')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

const RING_KEY = 'computer.ring'
let ringNow: boolean | null = null
/** Whether to show, on screen, where an action is about to happen. On unless turned off. */
export function ringEnabled(): boolean {
  if (ringNow === null) {
    const v = settingGet(RING_KEY)
    if (v === undefined) return true
    ringNow = v !== '0'
  }
  return ringNow
}

const GLANCE_KEY = 'computer.glance'
let glanceNow: boolean | null = null
/**
 * Whether a question asked at the dot carries a picture of the screen as it
 * was at that moment (glanceForDot). On unless turned off, and only ever while
 * computer use itself is on.
 */
export function dotGlance(): boolean {
  if (glanceNow === null) {
    const v = settingGet(GLANCE_KEY)
    if (v === undefined) return true
    glanceNow = v !== '0'
  }
  return glanceNow
}

const FOCUSED_KEY = 'computer.focused'
let focusedNow: boolean | null = null
/** Whether a picture of the screen shows only the apps the user allowed. Off unless turned on. */
export function focusedView(): boolean {
  if (focusedNow === null) {
    const v = settingGet(FOCUSED_KEY)
    if (v === undefined) return false
    focusedNow = v === '1'
  }
  return focusedNow
}

const ASK_APPS_KEY = 'computer.askApps'
let askAppsNow: boolean | null = null
/**
 * Whether each app is put to the user the first time a conversation works in
 * it. On unless turned off: off, any app that is not out of bounds may be
 * worked in straight away, which is what "use anything on my computer" asks
 * for. Password managers, the lock screen and the user's own list stay out
 * whatever this says (offLimitsMessage).
 */
export function askBeforeApps(): boolean {
  if (askAppsNow === null) {
    const v = settingGet(ASK_APPS_KEY)
    if (v === undefined) return true
    askAppsNow = v !== '0'
  }
  return askAppsNow
}

const STEPS_KEY = 'computer.steps'
let stepsNow: boolean | null = null
/** Whether each step is asked about before it is taken. Off unless turned on. */
export function stepByStep(): boolean {
  if (stepsNow === null) {
    const v = settingGet(STEPS_KEY)
    if (v === undefined) return false
    stepsNow = v === '1'
  }
  return stepsNow
}

const SPEED_KEY = 'computer.cursorSpeed'
let speedNow: CursorSpeed | null = null
/** How fast the pointer glides, and how long a ring is up before it moves: slow, normal or fast. */
export function cursorSpeed(): CursorSpeed {
  if (speedNow === null) {
    const v = settingGet(SPEED_KEY)
    if (v === undefined) return 'normal'
    speedNow = parseSpeed(v)
  }
  return speedNow
}

const COLOR_KEY = 'computer.overlayColor'
let colorNow: OverlayColor | null = null
/** The colour of what is drawn on the screen for the person. */
export function overlayColor(): OverlayColor {
  if (colorNow === null) {
    const v = settingGet(COLOR_KEY)
    if (v === undefined) return 'blue'
    colorNow = parseColor(v)
  }
  return colorNow
}

/** Shapes up on screen right now, so Stop can take them down. */
const overlays = new Set<ChildProcess>()
/** What was last drawn, for a test to read. */
export const overlayShown: OverlaySpec[] = []

/** Take every shape off the screen. */
export function clearOverlays(): void {
  for (const c of [...overlays]) c.kill('SIGKILL')
  overlays.clear()
}

export type ShowRequest = Omit<OverlaySpec, 'color' | 'x' | 'y'> & {
  /** Points on the latest screenshot (as for a click). */
  x?: number
  y?: number
  toX?: number
  toY?: number
  /** Instead of points: a control of the window in front, by (part of) its name. */
  control?: string
}

/**
 * Draw a shape for the person: where the agent is looking, or what it means
 * ("this one"). It is the helper's own window: no clicks, no focus, not in a
 * screenshot, with a "Superagent" tag on it so it is never taken for an app's.
 * It only draws; nothing is pressed. Returns what was drawn, in words.
 */
export async function showOverlay(owner: string, req: ShowRequest): Promise<string> {
  if (!hasConsent(owner))
    throw new Error('The user has not allowed this conversation to use the Mac. Ask again through the tool.')
  // Not over a password manager, the lock screen or Superagent's own windows.
  const front = await frontApp()
  const no = offLimitsMessage(front)
  if (no) throw new Error(no)
  let spec: OverlaySpec
  if (req.control) {
    const front2 = await mayActByName(owner)
    const { ok, out, error } = await cuse([
      ...(isSelfApp(front2.id) ? axSelfArgs(await readScene()) : []),
      'ax',
      '160'
    ])
    if (!ok && error) throw new Error(error)
    const want = req.control.toLowerCase()
    const c = ((Array.isArray(out.elements) ? out.elements : []) as UiControl[]).find(
      (e) => e && typeof e.label === 'string' && e.label.toLowerCase().includes(want) && e.w > 0 && e.h > 0
    )
    if (!c) throw new Error(`No control named "${req.control}" in the window in front. Read its controls first.`)
    const pad = 6
    const color = overlayColor()
    spec =
      req.kind === 'circle'
        ? { ...req, color, x: c.x + c.w / 2, y: c.y + c.h / 2, w: Math.max(c.w, c.h) / 2 + pad }
        : req.kind === 'arrow'
          ? { ...req, color, x: c.x + c.w / 2 - 90, y: c.y + c.h + 60, x2: c.x + c.w / 2, y2: c.y + c.h + 4 }
          : req.kind === 'text'
            ? { ...req, color, x: c.x + c.w / 2, y: c.y + c.h + 22 }
            : { ...req, color, x: c.x - pad, y: c.y - pad, w: c.w + 2 * pad, h: c.h + 2 * pad }
  } else {
    const shot = lastShot.get(owner)
    if (!shot) throw new Error('Take a computer_screenshot first: points are measured on it.')
    const at = (x: number | undefined, y: number | undefined): { x: number; y: number } => {
      const p = x === undefined || y === undefined ? null : toScreenPoint(shot, x, y)
      if (!p) throw new Error(`That point is outside the screenshot, which is ${shot.width}×${shot.height}.`)
      return p
    }
    const p = at(req.x, req.y)
    const k = shot.area.width / shot.width
    spec = { ...req, color: overlayColor(), x: p.x, y: p.y }
    if (req.kind === 'arrow') {
      const q = at(req.toX, req.toY)
      spec.x2 = q.x
      spec.y2 = q.y
    }
    // Sizes are in screenshot pixels too.
    if (req.w) spec.w = req.w * k
    if (req.h) spec.h = req.h * k
  }
  const args = overlayArgs(spec)
  if (typeof args === 'string') throw new Error(args)
  if (overlays.size >= OVERLAY_MAX_SHAPES)
    throw new Error('Too many shapes are up already. Wait for them to go, or ask for fewer.')
  touchConsent(owner)
  overlayShown.push(spec)
  if (overlayShown.length > 50) overlayShown.shift()
  const bin = process.env.COVE_USER_DATA ? null : ringPath()
  if (bin) {
    try {
      const child: ChildProcess = execFile(bin, args, { timeout: 20_000 }, () => {
        overlays.delete(child)
      })
      overlays.add(child)
    } catch {
      // nothing drawn; the agent can still say it in words
    }
  }
  return `${spec.kind}${spec.text ? ` "${spec.text}"` : ''} shown for ${Math.round(spec.ms / 100) / 10} s`
}

/** When the last ring went up, per run of pointer actions: a following one needs a shorter lead. */
let lastRingAt: number | undefined
/** What was last announced, for a test to read. */
export const ringShown: { x: number; y: number; label: string }[] = []

/**
 * Show where a pointer action is about to land: a ring at the point with a
 * word under it, drawn by a helper of its own (native/ring.m) that takes no
 * clicks and is left out of screenshots. Returns once the ring has had a
 * moment on screen. A test run draws nothing.
 */
async function announce(x: number, y: number, label: string): Promise<void> {
  if (!label || !ringEnabled()) return
  ringShown.push({ x, y, label })
  if (ringShown.length > 50) ringShown.shift()
  const bin = process.env.COVE_USER_DATA ? null : ringPath()
  if (!bin) return
  try {
    const child = execFile(bin, [String(x), String(y), label, '900'], { timeout: 5000 }, () => {})
    child.unref?.()
  } catch {
    return
  }
  const lead = Math.round(ringLead(lastRingAt, Date.now()) * SPEED_FACTOR[cursorSpeed()])
  lastRingAt = Date.now()
  await phase('ring', () => leadWatch(lead))
}

/** What the agent is told when the person's hand was on the mouse while an action was about to happen. */
export const TOOK_OVER =
  'The user moved the mouse just before this, so nothing was done: they took over. Do nothing more until they say to go on, then take a screenshot first.'

/**
 * Wait `ms` before an action, looking at the pointer every 40 ms. If the
 * person moves it, the action does not happen (within one look, well under
 * 200 ms) and nothing is posted. `read` and `sleep` are for a test.
 */
export async function leadWatch(
  ms: number,
  read: () => { x: number; y: number } | null = pointerNow,
  sleep: (n: number) => Promise<void> = (n) => new Promise((r) => setTimeout(r, n))
): Promise<void> {
  const from = read()
  let left = ms
  while (left > 0) {
    const step = Math.min(40, left)
    await sleep(step)
    left -= step
    if (pointerMoved(from, read())) throw new Error(TOOK_OVER)
  }
}

function cusePath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'cuse')]
    : [join(__dirname, '../../native/cuse'), join(process.cwd(), 'native/cuse')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

function cuse(
  args: string[],
  /** Where a run that posts events is kept, so Stop can cut it short. */
  track: Set<ChildProcess> = running
): Promise<{ ok: boolean; out: Record<string, unknown>; error: string }> {
  const bin = cusePath()
  if (!bin)
    return Promise.resolve({ ok: false, out: {}, error: 'The computer-use helper is missing.' })
  // A test run can aim the accessibility actions at an app of its own (a window
  // off every screen), so that a real agent can be watched pressing and filling
  // without anything of the user's being touched. Never outside a test run.
  const aim =
    process.env.COVE_USER_DATA && !app.isPackaged ? process.env.COVE_E2E_AX_PID : undefined
  if (aim && /^ax(press|set|menu)?$/.test(args[0])) args = ['--pid', aim, ...args]
  return new Promise((resolve) => {
    let child: ChildProcess | undefined = undefined
    child = execFile(bin, args, { timeout: 20_000, env: { ...process.env, CUSE_SPEED: cursorSpeed() } }, (err, stdout) => {
      if (child) track.delete(child)
      let out: Record<string, unknown> = {}
      try {
        out = JSON.parse(String(stdout).trim().split('\n').pop() || '{}')
      } catch {
        // not JSON: treated as a failure below
      }
      // The helper's own words, or a fixed one: never the error's message, which
      // is the command line (and so whatever was typed).
      const error =
        typeof out.error === 'string' ? out.error : err ? 'The helper did not finish.' : ''
      resolve({ ok: !err && out.ok !== false, out, error })
    })
    // Only the ones that post events are worth cutting short.
    if (child && !['at', 'windows', 'pos', 'trusted', 'parent'].includes(args[0])) track.add(child)
  })
}

/** Helper runs that are posting events right now, so Stop can end one mid-way. */
const running = new Set<ChildProcess>()

export interface ComputerStatus {
  supported: boolean
  enabled: boolean
  /** Screen Recording: lets it see. */
  screen: boolean
  /** Accessibility: lets it move the pointer and type. */
  accessibility: boolean
  helper: boolean
  /** macOS would not give us ⌥Esc (another app has it): only the Stop buttons work. */
  stopKeyRefused: boolean
  /** A ring is shown where an action is about to happen. */
  ring: boolean
  /** How fast the pointer glides: slow, normal, fast. */
  cursorSpeed?: CursorSpeed
  /** The colour of what is drawn on the screen for the person. */
  overlayColor?: OverlayColor
  /** A question asked at the dot carries a picture of the screen as it was then. */
  glance: boolean
  /** A picture shows only the apps the user allowed; the rest is covered. */
  focused: boolean
  /** Each click, keystroke and typed text is asked about before it happens. */
  steps: boolean
  /** Each app is asked about the first time a conversation works in it. */
  askApps: boolean
  /** Seconds the review pause counts down before a Send or a quit goes ahead. */
  pauseSecs?: number
  /** A Send or a quit waits for a yes instead of a countdown. */
  pauseAlwaysAsk?: boolean
  /** Whether a person's Esc, keys and mouse are heard: on, off, needs Input Monitoring, or no helper. */
  keyWatch?: 'off' | 'on' | 'needs-permission' | 'missing'
  /** Apps it never works in: the built-in ones by name, and the user's own. */
  builtInDenied: string[]
  denied: AppRef[]
  /** The user's standing answers: apps it may always work in, or only look at. */
  rules: AppRule[]
}

export function computerStatus(): ComputerStatus {
  const mac = process.platform === 'darwin'
  return {
    supported: mac,
    enabled: computerUseEnabled(),
    screen: mac && systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibility: mac && systemPreferences.isTrustedAccessibilityClient(false),
    helper: cusePath() !== null,
    stopKeyRefused: stopRefused,
    ring: ringEnabled(),
    cursorSpeed: cursorSpeed(),
    overlayColor: overlayColor(),
    glance: dotGlance(),
    focused: focusedView(),
    steps: stepByStep(),
    askApps: askBeforeApps(),
    pauseSecs: pauseMs() / 1000,
    pauseAlwaysAsk: pauseAlwaysAsk(),
    keyWatch: keyWatchState(),
    builtInDenied: OFF_LIMITS_NAMES,
    denied: deniedApps(),
    rules: appRules()
  }
}

/** What is missing, in the words the agent passes on to the user. Null when ready. */
export function notReady(s: ComputerStatus = computerStatus()): string | null {
  if (!s.supported) return 'Computer use needs a Mac.'
  if (!s.enabled)
    return 'Computer use is turned off. The user can turn it on in Settings → General → Computer use.'
  // A test run that must not disturb whoever is using the Mac never looks at
  // their screen, whatever macOS has granted the test's Electron.
  // Except the spec of working from behind (computer-behind.spec.ts): it looks
  // only at its own test app's window, never at the screen. Unpackaged only.
  if (process.env.COVE_E2E_QUIET === '1' && !behindTestRun())
    return 'A quiet test run never looks at the screen.'
  if (!s.helper) return 'The computer-use helper is missing from this build.'
  const missing = [
    s.screen ? null : 'Screen Recording (to see the screen)',
    s.accessibility ? null : 'Accessibility (to move the pointer and type)'
  ].filter(Boolean)
  return missing.length
    ? `Superagent does not have ${missing.join(' or ')}. The user grants ${missing.length > 1 ? 'them' : 'it'} in System Settings → Privacy & Security; Settings → General → Computer use has buttons that open the right page. macOS may ask for Superagent to be restarted afterwards.`
    : null
}

/** The background spec's run: a test build, its own data folder, and the flag. */
function behindTestRun(): boolean {
  return !app.isPackaged && !!process.env.COVE_USER_DATA && process.env.COVE_E2E_BEHIND === '1'
}

/** The macOS permissions still to be given, in the order to ask for them. */
export function permissionsMissing(
  s: ComputerStatus = computerStatus()
): ('screen' | 'accessibility')[] {
  if (!s.supported || !s.enabled || !s.helper) return []
  return [
    ...(s.screen ? [] : ['screen' as const]),
    ...(s.accessibility ? [] : ['accessibility' as const])
  ]
}

/**
 * Ask macOS for a permission: its own prompt comes up the first time (which
 * is also what lists Superagent under that permission), and System Settings
 * is opened at the right pane for the switch. The same as the buttons in
 * Settings → Computer use, from wherever the asking happens.
 */
export async function requestPermission(which: 'screen' | 'accessibility'): Promise<void> {
  if (process.platform !== 'darwin') return
  if (which === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true)
  else
    await desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } })
      .catch(() => [])
  await shell.openExternal(
    `x-apple.systempreferences:com.apple.preference.security?${
      which === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'
    }`
  )
}

/**
 * Wait for the permissions to be given, really: a picture is tried and the
 * helper asked, since what macOS reports can run ahead of what works. 'restart'
 * when macOS says yes but a picture still fails, which is Screen Recording
 * needing the app opened again; 'timeout' when the user did not get to it.
 */
export async function awaitReady(
  ms: number,
  every = 1500,
  tick: (left: ('screen' | 'accessibility')[]) => void = () => undefined
): Promise<'ready' | 'restart' | 'timeout'> {
  const until = Date.now() + ms
  let saidYesButFails = 0
  while (Date.now() < until) {
    const left = permissionsMissing()
    tick(left)
    if (left.length === 0) {
      let sees = false
      try {
        await takeScreenshot('__check__')
        sees = true
      } catch {
        sees = false
      }
      lastShot.delete('__check__')
      const t = await cuse(['trusted'])
      if (sees && t.out.trusted === true) return 'ready'
      if (++saidYesButFails >= 3) return 'restart'
    }
    await new Promise((r) => setTimeout(r, every))
  }
  return 'timeout'
}

/** Open again, for a permission macOS applies only to a fresh process. */
export function relaunchApp(): void {
  app.relaunch()
  app.exit(0)
}

// --- seeing ---------------------------------------------------------------

/** How the last screenshot was taken, for the Settings check. */
let lastVia: 'capturer' | 'screencapture' | 'stream' = 'capturer'

/**
 * A picture of one display at the given size. Electron's own capturer first;
 * where it hands back nothing (it lists no screens at all on some systems
 * without saying why), macOS's `screencapture`, which the same permission
 * covers.
 */
async function capture(
  index: number,
  displayId: string,
  size: { width: number; height: number }
): Promise<{ image: Electron.NativeImage; via: 'capturer' | 'screencapture' }> {
  try {
    const sources = await within(
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size }),
      5_000,
      'Electron screen capture timed out.'
    )
    const source = sources.find((s) => s.display_id === displayId) ?? sources[0]
    if (source && !source.thumbnail.isEmpty()) return { image: source.thumbnail, via: 'capturer' }
  } catch {
    // fall through to screencapture
  }
  const file = join(tmpdir(), `sa-screen-${process.pid}-${Date.now()}.jpg`)
  try {
    await new Promise<void>((resolve, reject) =>
      execFile(
        '/usr/sbin/screencapture',
        // No sound, no cursor-wait, this display only (screencapture counts from 1).
        ['-x', '-t', 'jpg', '-D', String(index + 1), file],
        { timeout: 15_000 },
        (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message))) : resolve())
      )
    )
    const full = nativeImage.createFromPath(file)
    if (full.isEmpty()) throw new Error('empty')
    return {
      image: full.resize({ width: size.width, height: size.height, quality: 'good' }),
      via: 'screencapture'
    }
  } catch {
    throw new Error(
      'The screen could not be captured. Superagent may not have Screen Recording yet: System Settings → Privacy & Security → Screen Recording, then restart Superagent.'
    )
  } finally {
    try {
      unlinkSync(file)
    } catch {
      // never written
    }
  }
}

// --- the live stream (T3) ----------------------------------------------------
// While a conversation looks and acts, native/screenstream keeps the display in
// its memory: a look reads the newest frame (through the same window guards as
// a capture) and the wait after an action ends on the stream's change events.
// It runs only with a yes, only while used (stopped after STREAM_IDLE_MS
// unused), never on a locked Mac, and never in a test run unless asked for.
// Without the helper, or if it fails, everything is captured as before.

const STREAM_IDLE_MS = 60_000
let liveStream: ScreenStream | null = null
let streamStarting: Promise<boolean> | null = null
let streamFailedAt = 0
let streamIdle: ReturnType<typeof setTimeout> | null = null
/** Why the stream is not in use, for the Settings check; null while it is. */
let streamWhy: string | null = 'not started'
/** Superagent's own windows to leave out of frames (the dot), handed in by index.ts. */
let streamExclusions: () => number[] = () => []
let realExclusions = streamExclusions
export function setStreamExclusions(fn: () => number[]): void {
  realExclusions = fn
  streamExclusions = fn
}

function streamPath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'screenstream')]
    : [join(__dirname, '../../native/screenstream'), join(process.cwd(), 'native/screenstream')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

function streamAllowed(): boolean {
  if (process.platform !== 'darwin' || !computerUseEnabled() || screenLocked) return false
  if ((process.env.COVE_USER_DATA || process.env.VITEST) && process.env.COVE_E2E_STREAM !== '1')
    return false
  return process.env.COVE_STREAM !== '0'
}

/**
 * The stream of this display at this size, if it is streaming now. Starts it
 * (or moves it to another display or size) for next time otherwise: the look
 * that asked does not wait for a start.
 */
function streamFor(displayId: number, size: { width: number; height: number }): ScreenStream | null {
  if (!streamAllowed()) return null
  watchLock()
  if (streamIdle) clearTimeout(streamIdle)
  streamIdle = setTimeout(stopLiveStream, STREAM_IDLE_MS)
  streamIdle.unref?.()
  const s = liveStream
  if (s && s.displayId === displayId && s.width === size.width && s.height === size.height) {
    s.exclude(streamExclusions())
    if (s.running) return s
    if (streamStarting) return null // starting: next look
    // Waiting on the helper to confirm the dot is left out: next look, unless it
    // never will (then start over rather than keep it recording for nothing).
    if (!s.stuck()) return null
    streamWhy = 'the window to leave out was never confirmed'
    streamFailedAt = Date.now()
    s.stop()
    liveStream = null
    return null
  }
  if (streamStarting) return null
  // One that would not start is not tried on every look: once a minute.
  if (Date.now() - streamFailedAt < 60_000) return null
  s?.stop()
  const bin = streamPath()
  if (!bin) {
    streamWhy = 'helper missing'
    liveStream = null
    return null
  }
  const next = new ScreenStream({ bin, displayId, ...size, exclude: streamExclusions() })
  liveStream = next
  streamStarting = next.start().then((ok) => {
    streamStarting = null
    streamWhy = ok ? null : (next.why ?? 'could not start')
    if (!ok) streamFailedAt = Date.now()
    if (!ok && liveStream === next) liveStream = null
    return ok
  })
  return null
}

export function stopLiveStream(): void {
  if (streamIdle) clearTimeout(streamIdle)
  streamIdle = null
  liveStream?.stop()
  liveStream = null
  streamWhy = 'stopped'
}

/** For the Settings check and a test: whether looks come from the live stream, or why not. */
export function liveStreamState(): { on: boolean; why: string | null } {
  return { on: !!liveStream?.running, why: liveStream?.running ? null : streamWhy }
}

/**
 * For the real-app spec of the stream only (e2e/computer-stream-real.spec.ts):
 * a test build (unpackaged), its own data folder and COVE_E2E_STREAM=1. Never in
 * a packaged app, where harden.ts strips the variable as well.
 */
export function installStreamTestHook(): void {
  if (app.isPackaged || !process.env.COVE_USER_DATA || process.env.COVE_E2E_STREAM !== '1') return
  ;(globalThis as Record<string, unknown>).__coveStreamTest = {
    grant: (owner: string) => grantConsent(owner),
    look: async (owner: string) => {
      const t = Date.now()
      const s = await takeScreenshot(owner)
      return { ms: Date.now() - t, via: lastVia, hidden: s.hidden, jpeg: s.jpeg.toString('base64') }
    },
    arm: (owner: string) => armSettle(owner),
    settle: (owner: string, kind: PauseKind) => settleAfterAction(owner, kind),
    state: () => liveStreamState(),
    helperPid: () => liveStream?.pid ?? null,
    // Off: the dot is no longer left out (to show what the exclusion does); on: as the app has it.
    // Windows of these processes count as Superagent's own (the person's running copy, in a test).
    own: (pids: number[]) => liveStream?.own(pids),
    exclusions: (on: boolean) => {
      streamExclusions = on ? realExclusions : () => []
    },
    dotIds: () => realExclusions(),
    diag: () => ({
      lastChange: liveStream?.lastChange() ?? null,
      recent: liveStream?.recent.slice(-25) ?? [],
      running: !!liveStream?.running,
      windows: BrowserWindow.getAllWindows().map((w) => ({
        visible: w.isVisible(),
        bounds: w.getBounds(),
        url: w.webContents.getURL().slice(-12)
      }))
    })
  }
}

/** The last screenshot of each conversation: what its points are measured on. */
const lastShot = new Map<string, Shot>()

export interface Screenshot {
  shot: Shot
  jpeg: Buffer
  /** Apps with something on this display that was covered over, when only allowed apps are shown. */
  hidden: string[]
  /** What the agent is told about grey in Superagent's own window, or ''. */
  covered?: string
  /** Every display, so the agent can ask for another by number. */
  displays: { index: number; width: number; height: number; current: boolean }[]
}

/** Every window on screen, front to back. Throws when the helper cannot say. */
async function layout(): Promise<LaidWindow[]> {
  const { out } = await cuse(['layout'])
  if (!Array.isArray(out.windows)) throw new Error('no layout')
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0)
  return (out.windows as Record<string, unknown>[]).map((w) => {
    const owner = typeof w.name === 'string' ? w.name : ''
    const bundle = typeof w.bundle === 'string' ? w.bundle : ''
    return {
      // Read exactly as `appAt` reads a window: a bundle id, else the process
      // name (a prompt from outside any .app, such as coreautha), else nobody
      // (the window server's own chrome).
      app: ownerApp(owner, bundle),
      owner,
      layer: n(w.layer),
      frame: { x: n(w.x), y: n(w.y), width: n(w.w), height: n(w.h) }
    }
  })
}

/**
 * The picture with everything but the conversation's allowed apps covered,
 * when the user asked for that. No picture at all if the windows cannot be
 * listed: an uncovered one is not the fallback.
 */
/**
 * The windows as they are before a picture is taken, when pictures show only
 * the allowed apps; null when they show everything. Throws when the windows
 * cannot be listed: no picture is better than an uncovered one.
 */
async function layoutBefore(owner: string): Promise<LaidWindow[] | null> {
  if (owner === '__check__') return null
  let windows: LaidWindow[]
  try {
    windows = await layout()
  } catch {
    // Showing only the allowed apps needs the list; without it, no picture.
    if (focusedView())
      throw new Error(
        'The windows on screen could not be listed, so a picture showing only the allowed apps cannot be made.'
      )
    // Showing everything: without the list a secret window cannot be covered, so a
    // picture is refused only when one is on screen, as it always was.
    const secret = (await windowsOnScreen()).find((w) => secretApp(w.app.id))
    if (secret)
      throw new Error(
        `${secret.app.name} is on screen and could not be covered in the picture. Ask the user to close or hide that window; computer_read_ui still works on the app in front.`
      )
    return null
  }
  if (focusedView()) return windows
  // Everything is shown, except a password manager or an app on the keep-out list left
  // open beside the app being worked in: that is covered (see onlyAllowed).
  return windows.some((w) => w.app && secretApp(w.app.id)) ? windows : null
}

/** An app whose windows never go into a picture: a password manager, or one the user keeps out. */
function secretApp(id: string): boolean {
  return offLimitsApp(id, deniedApps()) !== null
}

/** A macOS password or permission prompt, or the lock screen: waits on the user, so nothing goes on. */
function needsTheUser(app: AppRef): boolean {
  const name = offLimitsApp(app.id, deniedApps())
  return (
    name === 'a macOS password prompt' ||
    name === 'a macOS password or permission prompt' ||
    name === 'the lock screen'
  )
}

async function onlyAllowed(
  owner: string,
  image: Electron.NativeImage,
  area: ScreenArea,
  before: LaidWindow[] | null
): Promise<{ image: Electron.NativeImage; hidden: string[] }> {
  if (!before) return { image, hidden: [] }
  // And as they are after it. The picture is of some moment between the two:
  // only what both lists agree may be shown is shown, so a window brought
  // forward while the picture was being taken is covered either way.
  let windows: LaidWindow[]
  try {
    windows = await layout()
  } catch {
    throw new Error(
      'The windows on screen could not be listed, so a picture showing only the allowed apps cannot be made.'
    )
  }
  const { width, height } = image.getSize()
  const pixels = image.toBitmap({ scaleFactor: 1 })
  if (pixels.length !== width * height * 4)
    throw new Error('The picture could not be prepared. computer_read_ui still works.')
  const shot = { width, height, area }
  // Only the allowed apps, when the user asked for that; otherwise everything but the
  // secret ones. Both lists, before and after the picture, so a window brought forward
  // while it was taken is covered either way.
  const allowed = (id: string): boolean =>
    !secretApp(id) && (appApproved(owner, id) || appRule(id) === 'look')
  const hidden = focusedView()
    ? [
        ...new Set([
          ...coverOthers(pixels, shot, before, allowed),
          ...coverOthers(pixels, shot, windows, allowed)
        ])
      ]
    : [
        ...new Set([
          ...coverApps(pixels, shot, before, secretApp),
          ...coverApps(pixels, shot, windows, secretApp)
        ])
      ]
  return { image: nativeImage.createFromBitmap(pixels, { width, height }), hidden }
}

/** The smallest box round all of these. */
function around(rs: { x: number; y: number; w: number; h: number }[]): ScreenArea {
  const x = Math.min(...rs.map((r) => r.x))
  const y = Math.min(...rs.map((r) => r.y))
  return { x, y, width: Math.max(...rs.map((r) => r.x + r.w)) - x, height: Math.max(...rs.map((r) => r.y + r.h)) - y }
}

/** `covered`: what the agent is told about the grey, or ''. */
type Cover = (image: Electron.NativeImage, area: ScreenArea) => Promise<{ image: Electron.NativeImage; covered: string }>
const COVERED_LISTS =
  " The grey part in Superagent's window is the person's browsing history or bookmarks: covered, not empty."
const COVERED_WHOLE =
  " Superagent's own window is grey because it was too busy to say what may be shown: covered, not empty. Look again in a moment."
/**
 * Keeps what the person visited or kept, showing in our own window, out of a picture. Call it before the
 * picture is taken and what it returns on the picture. `alone`: the picture is of our window by itself.
 */
async function watchOwnLists(alone = false): Promise<Cover> {
  const windows = (): Promise<LaidWindow[] | null> => layout().catch(() => null)
  const [end, before] = await Promise.all([watchLists(), !alone && listsMayShow() ? windows() : null])
  return async (image, area) => {
    const seen = await end()
    if (!seen) return { image, covered: '' }
    const { places } = seen
    const [first, last] = [places[0], places[places.length - 1]]
    let areas: ScreenArea[]
    let inFront: ScreenArea[] = []
    if (alone) {
      const resized = places.some((p) => p.frame.w !== first.frame.w || p.frame.h !== first.frame.h)
      const corner = { x: first.content.x - first.frame.x, y: first.content.y - first.frame.y }
      area = { x: 0, y: 0, width: area.width, height: area.height }
      areas =
        seen.whole || resized
          ? [area]
          : seen.rects.map((r) => ({ x: corner.x + r.x, y: corner.y + r.y, width: r.w, height: r.h }))
    } else {
      const after = await windows()
      const was = before && windowsInFront(before, around([first.frame]))
      const is = after && windowsInFront(after, around([last.frame]))
      // On another Space, or behind a full-screen app: not in the picture at all.
      if (before && after && !was && !is) return { image, covered: '' }
      const moved = places.some((p) => p.frame.x !== first.frame.x || p.frame.y !== first.frame.y)
      // Only what lay over it before and after was over it in the picture.
      if (!moved && was && is)
        inFront = was.filter((a) =>
          is.some((b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height)
        )
      // Moved meanwhile: everywhere on the way.
      areas = seen.whole
        ? [around(places.map((p) => p.frame))]
        : seen.rects.map((r) => around(places.map((p) => ({ ...r, x: p.content.x + r.x, y: p.content.y + r.y }))))
      // A menu or a tooltip of it is a small window of its own, over ours.
      const mine = around(places.map((p) => p.frame))
      for (const w of [...(before ?? []), ...(after ?? [])])
        if (w.app && isSelfApp(w.app.id) && w.layer !== 0 && overlaps(w.frame, mine))
          if (w.frame.width < mine.width && w.frame.height < mine.height) areas.push(w.frame)
    }
    const { width, height } = image.getSize()
    const pixels = image.toBitmap({ scaleFactor: 1 })
    if (pixels.length !== width * height * 4)
      throw new Error('The picture could not be prepared. computer_read_ui still works.')
    coverAreas(pixels, { width, height, area }, areas, inFront)
    return {
      image: nativeImage.createFromBitmap(pixels, { width, height }),
      covered: seen.whole ? COVERED_WHOLE : COVERED_LISTS
    }
  }
}

/** Reads our own window by name: again when a list of the person's came up where nothing was refused yet. */
async function readOwn(args: string[]): ReturnType<typeof cuse> {
  for (let i = 0; i < 3; i++) {
    const end = await watchLists()
    const scene = await readScene()
    const res = await cuse([...axSelfArgs(scene), ...args])
    const seen = await end()
    if (!seen || refusedThroughout(seen, scene)) return res
  }
  throw new Error("Superagent's window was changing while it was read. Try again in a moment.")
}
function refusedThroughout(seen: OwnLists, scene: SelfScene): boolean {
  const c = scene.content
  return (
    !seen.whole &&
    seen.places.every((p) => p.content.x === c.x && p.content.y === c.y) &&
    seen.rects.every((r) =>
      scene.regions.some(
        (g) =>
          c.x + r.x >= g.x - 1 &&
          c.y + r.y >= g.y - 1 &&
          c.x + r.x + r.w <= g.x + g.w + 1 &&
          c.y + r.y + r.h <= g.y + g.h + 1
      )
    )
  )
}

/**
 * Whether a conversation may look at the screen now, by any means: a picture,
 * a closer picture, or the names of its controls. Throws what to tell the
 * agent; returns the app in front.
 */
async function mayLook(owner: string, picture: ScreenArea | null = null): Promise<AppRef | null> {
  // The tools ask before they get here; this is the same question asked again
  // where the looking is done, so no other way in can skip it.
  if (!hasConsent(owner))
    throw new Error(
      'The user has not allowed this conversation to use the Mac. Ask again through the tool.'
    )
  // Not a picture of the user's passwords either.
  const front = await frontApp()
  const no = offLimitsMessage(front)
  if (no) throw new Error(no)
  // Not only the app in front: a window beside it would be in a picture too.
  // What matters is the part of the desktop being pictured: a password
  // manager left open on another display is not in a picture of this one.
  // Reading the controls of the window in front takes no picture at all.
  if (picture) {
    const showing = (await windowsOnScreen()).find(
      (w) => overlaps(w.frame, picture) && offLimitsMessage(w.app)
    )
    // A password manager beside the app is covered in the picture (onlyAllowed); a prompt
    // asking for the user's password, or the lock screen, waits on the user.
    if (showing && needsTheUser(showing.app))
      throw new Error(
        `${offLimitsApp(showing.app.id, deniedApps()) === 'a macOS password or permission prompt' ? 'A macOS password or permission prompt' : showing.app.name} is on this display, and computer use does not take a picture with it in. Ask the user to answer or close it, or to move or hide that window; computer_read_ui still works on the app in front.`
      )
  }
  claim(owner)
  return front
}

/**
 * The controls of the window in front, by name, with where to click for each
 * on the last screenshot. Surer than reading small text off a picture.
 */
export async function readUi(
  owner: string
): Promise<{ app: string; window: string; lines: string[]; texts: string[] }> {
  const front = await mayLook(owner)
  // With no screenshot yet, the controls are placed on the picture one would
  // be: the display the pointer is on, at the size a screenshot of it has. The
  // points it gives are then good for a click, and a later screenshot agrees.
  let shot = lastShot.get(owner)
  if (!shot) {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    shot = { ...shotSize(display.bounds), area: display.bounds }
    lastShot.set(owner, shot)
    sawFront(owner, front?.id ?? null)
    const at = pointerNow()
    if (at) pointerLeftAt.set(owner, at)
  }
  // Superagent's own window is read like any app's, but only its main window, and never the
  // regions an agent does not work in (self-guard.ts); a dialog or the dot having the keyboard is no app to read.
  const selfRead = isSelfApp(front?.id)
  if (!selfRead && own.focused())
    throw new Error(
      "Superagent's own window is in front; bring the app you mean to the front first."
    )
  // Shown only the apps that were allowed: that holds for their controls by
  // name as it does for a picture of them.
  if (focusedView() && front && !appApproved(owner, front.id) && appRule(front.id) !== 'look')
    throw new Error(
      `${front.name} has not been allowed for this conversation, and the user shows you only the apps they allowed. To work in it, open it with computer_open_mac_app, and the user is asked.`
    )
  const { ok, out, error } = await (selfRead ? readOwn(['ax', '160']) : cuse(['ax', '160']))
  if (!ok && error) throw new Error(error)
  const controls = (Array.isArray(out.elements) ? out.elements : []) as UiControl[]
  touchConsent(owner)
  // Looked again: a halt by the person is over.
  userTookOver = false
  return {
    app: typeof out.app === 'string' ? cleanAppName(out.app) : (front?.name ?? ''),
    window: typeof out.window === 'string' ? out.window : '',
    lines: describeControls(
      shot,
      controls.filter((c) => c && typeof c.role === 'string')
    ),
    texts: windowTexts(out.texts)
  }
}

/**
 * Before acting on a control by its name: everything a click or a key is
 * checked for, since this is the same thing done another way. Returns the app
 * in front, which is the one the controls were read from.
 */
async function mayActByName(owner: string): Promise<AppRef> {
  // A person's key or mouse halted the last action: nothing more until the agent looks again.
  if (userTookOver) throw new Error(TOOK_OVER)
  const front = await frontApp()
  const no = offLimitsMessage(front) ?? offLimitsMessage(front, true)
  if (no) throw new Error(no)
  if (!front)
    throw new Error(
      'macOS would not say which app is in front, so nothing was done. Take a screenshot and try again.'
    )
  if (!hasConsent(owner))
    throw new Error(
      'The user has not allowed this conversation to use the Mac. Ask again through the tool.'
    )
  // The helper acts on the app that holds the keyboard, which the dot's panel
  // can while another app is "in front": never on Superagent's own controls,
  // where the question it is asking has an Allow button.
  if (own.focused() && !isSelfApp(front.id))
    throw new Error(
      "The keyboard is in Superagent's own window, and computer use does not act there. Wait for the user, or bring the app you mean to the front."
    )
  claim(owner)
  // The numbers are those of the app that was read. Another in front now: read again.
  if (focusMoved(frontAtLook.get(owner), front.id))
    throw new Error(
      'Another app has come to the front since you last looked, so nothing was done. Read the controls again.'
    )
  if (pointerMoved(pointerLeftAt.get(owner), pointerNow())) {
    pointerLeftAt.delete(owner)
    throw new Error(
      'The user moved the mouse since you last looked at the screen, so nothing was done: they may be using the Mac themselves. Look again before going on.'
    )
  }
  return front
}

/** Does it, and lets our window know it is not the person when it is done there (agentActing). */
async function asAgent<T>(self: SelfScene | null, does: () => Promise<T>): Promise<T> {
  const end = self ? agentActs() : null
  try {
    return await does()
  } finally {
    end?.()
  }
}

function didAct(owner: string, behind = false): void {
  // In front, the person's keys and mouse during this are a takeover. From behind
  // the person is meant to be using the Mac: their input is not (the flag, set
  // by a front action, still stops it, and Esc twice and Stop always do).
  if (!behind) actingUntil = Date.now() + 600
  touchConsent(owner)
  actionsDone.set(owner, (actionsDone.get(owner) ?? 0) + 1)
  setActive(true)
}

/**
 * Press a control by its number and name, as computer_read_ui listed it. The
 * pointer does not move. Nothing is pressed if the control at that number is
 * no longer called that.
 */
export async function pressControl(owner: string, index: number, name: string): Promise<void> {
  const front = await mayActByName(owner)
  const self = isSelfApp(front.id) ? await readScene() : null
  didAct(owner)
  const res = await asAgent(self, () => cuse([...(self ? axSelfArgs(self) : []), 'axpress', String(index), name]))
  if (!res.ok) throw new Error(byNameError(res.error))
}

/** Put text in a field by its number and name. Never in a password field. */
export async function fillControl(
  owner: string,
  index: number,
  name: string,
  text: string
): Promise<void> {
  const front = await mayActByName(owner)
  const self = isSelfApp(front.id) ? await readScene() : null
  // Not into a field while the person types in it (the same rule as keys).
  if (self && personIsTyping(self.report, Date.now(), ownKeyEnd())) throw new Error(SELF_PERSON_TYPING)
  didAct(owner)
  const res = await asAgent(self, () => cuse([...(self ? axSelfArgs(self) : []), 'axset', String(index), name, text]))
  if (!res.ok) throw new Error(byNameError(res.error))
}

/** Pick a menu item of the app in front by its path: "File > Export > PDF…". */
export async function pickMenu(owner: string, path: string): Promise<void> {
  const front = await mayActByName(owner)
  if (isSelfApp(front.id))
    throw new Error(
      "Superagent's own menus are not used by computer use (they quit, close and open settings). Click what you need in its window, or use the app_* tools."
    )
  didAct(owner)
  const res = await cuse(['axmenu', path])
  if (!res.ok) throw new Error(byNameError(res.error))
}

function byNameError(error: string): string {
  if (/changed since/.test(error) || /no such control/.test(error))
    return 'The window has changed since its controls were read, so nothing was done. Call computer_read_ui again and use the new numbers.'
  if (/password field/.test(error))
    return 'That is a password field, and computer use never fills one. Ask the user to type it.'
  if (/greyed out/.test(error)) return 'That menu item is greyed out right now.'
  if (/no menu item/.test(error))
    return `${error.replace(/^no/, 'There is no')}. Check the exact wording, including "…".`
  if (/refused/.test(error))
    return 'The app would not do that through accessibility. Use computer_click on it instead.'
  return error || 'The action could not be carried out.'
}

// --- working in an app from behind ------------------------------------------
//
// The same controls by name, in one app's window whether it is in front or
// not: nothing is brought forward, the pointer does not move and no key is
// typed, so the user goes on using the Mac while the agent works. Accessibility
// presses, fills and picks menus in a window behind others; a picture is of
// that window alone. Everything else is checked as for the app in front: the
// user's consent, out-of-bounds apps, the conversation's allowed apps, the
// password field. What cannot be done this way (a drag, a canvas, real keys)
// is not: the agent is told to bring the app forward, which asks as before.

/**
 * Whether macOS says the screen is locked (or this user switched away), kept
 * from powerMonitor's events: the app in front is not always the lock screen
 * when it is, and nothing goes on from behind on a locked Mac.
 */
let screenLocked = false
let lockWatched = false
function watchLock(): void {
  if (lockWatched) return
  lockWatched = true
  try {
    powerMonitor.on('lock-screen', () => {
      screenLocked = true
      stopLiveStream()
    })
    powerMonitor.on('unlock-screen', () => (screenLocked = false))
    powerMonitor.on('user-did-resign-active', () => {
      screenLocked = true
      stopLiveStream()
    })
    powerMonitor.on('user-did-become-active', () => (screenLocked = false))
  } catch {
    // no power monitor (a unit test): the app-in-front check still holds
  }
}

/** One app being worked in from behind: who it is and which process. */
export interface BehindApp {
  app: AppRef
  pid: number
}

/** A running app as Launch Services knows it: its own name, its bundle and its process. */
interface Running {
  name: string
  path: string
  pid: number
  type: string
}

/**
 * The running copy of an app, by bundle id. Null when it is not running;
 * throws when more than one is: an XPC service runs once per app it serves
 * (a Save panel of 1Password's next to Superagent's), and which one is meant
 * cannot be told from the id.
 */
function runningApp(bundleId: string): Promise<Running | null> {
  // Superagent itself is THIS process: other copies of the same bundle id (another Superagent, or the
  // many Electron test runs of a development Mac) are not what "Superagent" means here.
  if (isSelfApp(bundleId))
    return Promise.resolve({
      name: app.getName(),
      path: app.isPackaged ? join(process.resourcesPath, '..', '..') : process.execPath,
      pid: process.pid,
      type: 'Foreground'
    })
  return new Promise((resolve, reject) =>
    execFile(
      '/usr/bin/lsappinfo',
      ['find', `bundleid=${bundleId}`],
      { timeout: 4000 },
      (err, out) => {
        const asns = [...String(out ?? '').matchAll(/ASN:0x[0-9a-f]+-0x[0-9a-f]+-/gi)].map(
          (m) => m[0]
        )
        if (err || !asns.length) return resolve(null)
        if (asns.length > 1)
          return reject(
            new Error(
              `There are ${asns.length} copies of that running, each working for another app, so it cannot be worked in from behind.`
            )
          )
        execFile('/usr/bin/lsappinfo', ['info', asns[0]], { timeout: 4000 }, (e, o) => {
          const text = String(o ?? '')
          const pid = Number(/\bpid = (\d+)/.exec(text)?.[1])
          if (e || !(pid > 0)) return resolve(null)
          resolve({
            name: /^"([^"]*)" ASN:/m.exec(text)?.[1] ?? '',
            path: /bundle path="([^"]*)"/.exec(text)?.[1] ?? '',
            pid,
            type: /\btype="([^"]*)"/.exec(text)?.[1] ?? ''
          })
        })
      }
    )
  )
}

/**
 * Why a running app cannot be worked in from behind, or null. Only a real app:
 * an ordinary one, or a menu-bar one of the user's. Never a service working
 * for another app (an .xpc, an extension: a Save panel or AutoFill can belong
 * to a password manager or to Superagent), never macOS's own surfaces (Dock,
 * Notification Center, Control Center), and never a terminal or a scripting
 * app, where anything typed runs as a command and from behind nobody sees it.
 */
function notBehind(id: string, run: Running): string | null {
  const path = run.path
  // An app inside another app's bundle is a helper of that app (1Password's
  // menu-bar window lives in 1Password.app/Contents/Library/LoginItems): it is
  // judged as part of that app, so it is not a way round its rules.
  const nested = (path.match(/\.app\//g) ?? []).length > 0
  if (
    !/\.app$/.test(path) ||
    nested ||
    /\.(xpc|appex)\//.test(path) ||
    /\/XPCServices\//.test(path)
  )
    return 'That is a part of another app (a panel, a helper or a service it runs), not an app of its own, so it is not worked in from behind.'

  const ordinary = run.type === 'Foreground'
  const ownMenuBarApp = run.type === 'UIElement' && !path.startsWith('/System/')
  if (!ordinary && !ownMenuBarApp)
    return 'That is part of macOS itself (the Dock, a menu bar or notification surface), not an app to work in from behind.'
  return notBehindById(id)
}

/**
 * What the bundle id alone says cannot be worked in from behind: Superagent,
 * a terminal or scripting app, System Settings. Asked before an app is opened
 * behind, as well as each time it is worked in.
 */
export function notBehindById(id: string): string | null {
  const shell = shellApp(id)
  if (shell)
    return `It is ${shell}: anything put in it can run as a command on this Mac, and from behind the user would not see it. Bring it to the front with computer_open_mac_app instead, where they can.`
  // System Settings can raise a password prompt the user would answer without
  // having seen why. In front it is watched; from behind it is not.
  if (/^com\.apple\.(systempreferences|systemsettings)/i.test(id))
    return 'System Settings is not worked in from behind: a change there can ask for the password, and the user should see why. Use computer_open_settings or bring it to the front.'
  return null
}

/**
 * The app a name means, running, and allowed to be worked in at all. Throws
 * with what to say when it is not known, out of bounds or not open. Whether
 * this conversation may work in it is asked by the tool, as for any app, under
 * the app's own name, never the words the agent used for it.
 */
export async function behindApp(nameOrApp: string | AppRef): Promise<BehindApp> {
  if (typeof nameOrApp === 'string' && /[/:]/.test(nameOrApp))
    throw new Error('Name the app as it appears in the Applications folder, not by a path.')
  const named = typeof nameOrApp === 'string' ? await appNamed(nameOrApp) : nameOrApp
  if (!named)
    throw new Error(
      `There is no app called "${nameOrApp}" on this Mac that can be identified. Use its name as it appears in the Applications folder.`
    )
  const no = offLimitsMessage(named, true)
  if (no) throw new Error(no)
  // A terminal, System Settings or Superagent: refused whether open or not.
  const never = notBehindById(named.id)
  if (never) throw new Error(never)
  const run = await runningApp(named.id)
  if (!run)
    throw new Error(
      `${named.name} is not open. Open it with computer_open_mac_app and background: true (it opens behind, without taking the screen), then work in it.`
    )
  const not = isSelfApp(named.id) ? null : notBehind(named.id, run)
  if (not) throw new Error(not)
  return { app: { id: named.id, name: run.name || named.name }, pid: run.pid }
}

/**
 * Before reading or acting in an app from behind: consent, the app still out
 * of bounds or not, still the same process, and nothing in front that waits on
 * the user (a locked Mac, a password prompt): then nothing goes on, as in
 * front. Claims the Mac for this conversation as any action does.
 */
async function mayWorkBehind(owner: string, target: BehindApp, acting: boolean): Promise<void> {
  watchLock()
  if (!hasConsent(owner))
    throw new Error(
      'The user has not allowed this conversation to use the Mac. Ask again through the tool.'
    )
  // Rules can change while the agent works: asked again every time.
  const no = offLimitsMessage(target.app, acting)
  if (no) throw new Error(no)
  // Locked, a screen saver, a password prompt, or not known: nothing goes on
  // from behind, where nobody would see it happen.
  if (screenLocked)
    throw new Error(
      'This Mac is locked. Nothing can be done on it until the user unlocks it; do not try to.'
    )
  const front = await frontApp()
  if (!front)
    throw new Error(
      'macOS would not say which app is in front (it may be locked or asking for a password), so nothing was done. Try again in a moment.'
    )
  if (/^com\.apple\.screensaver/i.test(front.id))
    throw new Error(
      'The screen saver is on, so nothing was done: the user is away. Try again later.'
    )
  if (needsTheUser(front)) {
    const why = offLimitsMessage(front)
    throw new Error(why ?? 'Something in front waits on the user, so nothing was done.')
  }
  // Quit and opened again, or another copy: not the process that was read.
  const run = await runningApp(target.app.id).catch(() => null)
  if (run?.pid !== target.pid)
    throw new Error(
      `${target.app.name} was quit or restarted since you last looked, so nothing was done. Read its controls again.`
    )
  // Stopped (⌥Esc) while the lookups above ran: nothing more.
  if (!hasConsent(owner)) throw new Error('Stopped by the user.')
  claim(owner)
}

/** Its windows, front to back, as the helper lists them. */
async function windowsOf(
  pid: number
): Promise<
  { id: number; title: string; onscreen: boolean; x: number; y: number; w: number; h: number }[]
> {
  const { ok, out, error } = await cuse(['winof', String(pid)])
  if (!ok && error) throw new Error(error)
  return Array.isArray(out.windows) ? (out.windows as never[]) : []
}

/** The text a window shows, as the helper read it: strings, tidied, repeats dropped. */
function windowTexts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of raw) {
    if (typeof t !== 'string') continue
    const clean = t.replace(/\s+/g, ' ').trim()
    if (clean && !seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

/** The helper's aim for an app from behind: its pid, and for Superagent itself its one window and refused regions. */
async function behindArgs(target: BehindApp): Promise<string[]> {
  return isSelfApp(target.app.id) ? axSelfArgs(await readScene()) : ['--pid', String(target.pid)]
}

/** The controls of the app's front window and its menus, by name, without points. */
export async function readUiBehind(
  owner: string,
  target: BehindApp
): Promise<{ app: string; window: string; lines: string[]; texts: string[] }> {
  await mayWorkBehind(owner, target, false)
  const { ok, out, error } = await (isSelfApp(target.app.id)
    ? readOwn(['ax', '160'])
    : cuse(['--pid', String(target.pid), 'ax', '160']))
  if (!ok && error) throw new Error(error)
  const controls = (Array.isArray(out.elements) ? out.elements : []) as UiControl[]
  if (!hasConsent(owner)) throw new Error('Stopped by the user.')
  touchConsent(owner)
  userTookOver = false
  return {
    app: target.app.name,
    window: typeof out.window === 'string' ? out.window : '',
    lines: describeControlsByName(controls.filter((c) => c && typeof c.role === 'string')),
    texts: windowTexts(out.texts)
  }
}

/** Press, fill or pick a menu item in the app from behind. */
async function actBehind(owner: string, target: BehindApp, args: string[]): Promise<string> {
  await mayWorkBehind(owner, target, true)
  const before = await frontApp()
  // The last moment to notice a stop before the press.
  if (!hasConsent(owner)) throw new Error('Stopped by the user.')
  if (userTookOver) throw new Error(TOOK_OVER)
  didAct(owner, true)
  const self = isSelfApp(target.app.id) ? await readScene() : null
  if (self && args[0] === 'axmenu')
    throw new Error(
      "Superagent's own menus are not used by computer use. Click what you need in its window, or use the app_* tools."
    )
  if (self && args[0] === 'axset' && personIsTyping(self.report, Date.now(), ownKeyEnd()))
    throw new Error(SELF_PERSON_TYPING)
  const res = await asAgent(self, () => cuse([...(self ? axSelfArgs(self) : ['--pid', String(target.pid)]), ...args]))
  if (!res.ok) throw new Error(byNameError(res.error))
  // Some apps bring themselves forward when a button is pressed. Working from
  // behind means the user keeps what they were in: give it back.
  return await giveBack(before, target.app)
}

/**
 * When the app worked in from behind has taken the front by itself, put the
 * user back in the app they were in. Only a real app that is still open (a
 * prompt known by process name is not one, and a quit app is not reopened),
 * and said only when it worked. Returns what to tell the agent.
 */
export async function giveBack(before: AppRef | null, target: AppRef): Promise<string> {
  const now = await frontApp()
  if (!before || before.id === target.id) return ''
  if (now?.id !== target.id) {
    void giveBackLater(before, target)
    return ''
  }
  return putBack(before, target)
}

/** Some come forward only a moment after the press. How long that is watched for. */
const LATE_MS = 1500
/**
 * Seen only while the pointer has not moved: someone who clicks into that app is going there
 * themselves, and pulling them out of it would be the very thing this is against.
 */
async function giveBackLater(before: AppRef, target: AppRef): Promise<void> {
  const at = pointerNow()
  const until = Date.now() + LATE_MS
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 150))
    if (pointerMoved(at ?? undefined, pointerNow())) return
    const now = await frontApp()
    if (now && now.id !== target.id && now.id !== before.id) return
    if (now?.id === target.id) return void (await putBack(before, target))
  }
}

async function putBack(before: AppRef, target: AppRef): Promise<string> {
  if (before.id.startsWith('name:')) return ''
  const open = await runningApp(before.id).catch(() => ({ name: before.name }) as Running)
  if (!open) return ''
  const ok = await new Promise<boolean>((resolve) =>
    execFile('/usr/bin/open', ['-b', before.id], { timeout: 4000 }, (e) => resolve(!e))
  )
  return ok
    ? ` ${target.name} came to the front by itself; the user was put back in ${before.name}.`
    : ` ${target.name} came to the front by itself.`
}

export function pressBehind(
  owner: string,
  target: BehindApp,
  index: number,
  name: string
): Promise<string> {
  return actBehind(owner, target, ['axpress', String(index), name])
}

export function fillBehind(
  owner: string,
  target: BehindApp,
  index: number,
  name: string,
  text: string
): Promise<string> {
  return actBehind(owner, target, ['axset', String(index), name, text])
}

export function menuBehind(owner: string, target: BehindApp, path: string): Promise<string> {
  return actBehind(owner, target, ['axmenu', path])
}

/**
 * A picture of the app's front window alone, covered by others or not. Never
 * the rest of the screen: what is next to it or on top is not in it.
 */
export async function windowPicture(
  owner: string,
  target: BehindApp
): Promise<{ jpeg: Buffer; title: string; width: number; height: number; covered: string }> {
  await mayWorkBehind(owner, target, false)
  const wins = await windowsOf(target.pid)
  // On screen, and really on a display: macOS can call a window parked far off
  // every display "on screen", and a picture of it would be blank.
  const displays = screen.getAllDisplays().map((d) => d.bounds)
  const shown = (w: (typeof wins)[number]): boolean =>
    w.onscreen && displays.some((d) => overlaps({ x: w.x, y: w.y, width: w.w, height: w.h }, d))
  // The window the controls are read from (the app's first in accessibility),
  // matched by its title: the picture and the controls are of the same one.
  const ax = await cuse([...(await behindArgs(target)), 'ax', '1'])
  const axTitle = typeof ax.out.window === 'string' ? ax.out.window : ''
  const win =
    (axTitle ? wins.find((w) => shown(w) && w.title === axTitle) : undefined) ??
    wins.find(shown) ??
    wins[0]
  if (!win)
    throw new Error(
      `${target.app.name} has no window open. Its menus can still be read and used with computer_read_ui and computer_menu.`
    )
  if (!shown(win))
    throw new Error(
      `${target.app.name}'s window is hidden, minimised or on another Space, so it cannot be pictured. Its controls can still be read with computer_read_ui.`
    )
  // At most SHOT_MAX_WIDTH wide, like a screenshot: enough to read, small to send.
  const scale = Math.min(1, SHOT_MAX_WIDTH / Math.max(win.w, 1))
  const size = { width: Math.round(win.w * scale), height: Math.round(win.h * scale) }
  const self = isSelfApp(target.app.id)
  const cover = self ? await watchOwnLists(true) : null
  let image: Electron.NativeImage | null = null
  try {
    const sources = await within(
      desktopCapturer.getSources({ types: ['window'], thumbnailSize: size }),
      5_000,
      'Window capture timed out.'
    )
    const source = sources.find((s) => s.id.startsWith(`window:${win.id}:`))
    if (source && !source.thumbnail.isEmpty()) image = source.thumbnail
  } catch {
    // macOS's own capture below
  }
  if (!image) {
    const file = join(tmpdir(), `sa-window-${process.pid}-${Date.now()}.png`)
    try {
      await new Promise<void>((resolve, reject) =>
        execFile(
          '/usr/sbin/screencapture',
          // This window only, no shadow, no sound.
          ['-x', '-o', '-l', String(win.id), file],
          { timeout: 15_000 },
          (err) => (err ? reject(err) : resolve())
        )
      )
      const full = nativeImage.createFromPath(file)
      if (!full.isEmpty()) image = full.resize({ width: size.width, quality: 'good' })
    } catch {
      // said below
    } finally {
      try {
        unlinkSync(file)
      } catch {
        // never written
      }
    }
  }
  if (!image || image.isEmpty())
    throw new Error(
      `${target.app.name}'s window could not be pictured. Its controls can still be read with computer_read_ui.`
    )
  let covered = ''
  if (cover) ({ image, covered } = await cover(image, { x: win.x, y: win.y, width: win.w, height: win.h }))
  // A capture takes seconds: stopped meanwhile, the picture is not handed over.
  if (!hasConsent(owner)) throw new Error('Stopped by the user.')
  touchConsent(owner)
  const got = image.getSize()
  return { jpeg: image.toJPEG(80), title: win.title, width: got.width, height: got.height, covered }
}

/** computer_wait_for in an app from behind. */
export async function waitForControlBehind(
  owner: string,
  target: BehindApp,
  text: string,
  gone: boolean,
  seconds: number
): Promise<{ happened: boolean; waited: number; ui: Awaited<ReturnType<typeof readUiBehind>> }> {
  const want = text.trim().toLowerCase()
  const started = Date.now()
  const until = started + Math.min(Math.max(seconds, 1), 30) * 1000
  for (;;) {
    if (!hasConsent(owner)) throw new Error('Stopped by the user.')
    const ui = await readUiBehind(owner, target)
    const there = [...ui.lines, ...(ui.texts ?? [])].some((l) => l.toLowerCase().includes(want))
    const waited = Math.round((Date.now() - started) / 100) / 10
    if (there !== gone) return { happened: true, waited, ui }
    if (Date.now() >= until) return { happened: false, waited, ui }
    await settle(500)
  }
}

/**
 * Wait for a control to be there (or to be gone): a button that appears when
 * something has loaded, a progress bar that goes away. Looks every half
 * second; says whether it happened, and the controls as they are at the end.
 */
export async function waitForControl(
  owner: string,
  text: string,
  gone: boolean,
  seconds: number,
  pause: (ms: number) => Promise<void> = settle
): Promise<{ happened: boolean; waited: number; ui: Awaited<ReturnType<typeof readUi>> }> {
  const want = text.trim().toLowerCase()
  const started = Date.now()
  const until = started + Math.min(Math.max(seconds, 1), 30) * 1000
  for (;;) {
    // Stopped by the user while it waited: not another look.
    if (!hasConsent(owner)) throw new Error('Stopped by the user.')
    const ui = await readUi(owner)
    const there = [...ui.lines, ...(ui.texts ?? [])].some((l) => l.toLowerCase().includes(want))
    const waited = Math.round((Date.now() - started) / 100) / 10
    if (there !== gone) return { happened: true, waited, ui }
    if (Date.now() >= until) return { happened: false, waited, ui }
    await pause(500)
  }
}

/** What clicking at a point would press, when it is something that needs asking about first. */
export async function riskAt(owner: string, action: ComputerAction): Promise<string | null> {
  const { role, label } = await controlAt(owner, action)
  const risk = riskyControl(role, label)
  return risk ? `Click "${label}": it ${risk}.` : null
}

/** What a click would land on, as accessibility names it. Empty when it cannot say. */
export async function controlAt(
  owner: string,
  action: ComputerAction
): Promise<{ role: string; label: string }> {
  if (action.type !== 'click') return { role: '', label: '' }
  const args = cuseArgs(action, lastShot.get(owner))
  const { out } = await cuse(['axat', args[1], args[2]])
  return {
    role: typeof out.role === 'string' ? out.role : '',
    label: typeof out.label === 'string' ? out.label : ''
  }
}

/** Part of the screen, enlarged: for text too small to read on the whole picture. */
export async function takeZoom(
  owner: string,
  region: { x: number; y: number; width: number; height: number }
): Promise<{ jpeg: Buffer; width: number; height: number; covered: string }> {
  const shot = lastShot.get(owner)
  if (!shot) throw new Error('Take a screenshot first: the region is measured on it.')
  const rect = zoomRect(shot, region)
  if (!rect) throw new Error('That region is outside the screenshot, or smaller than 20 pixels.')
  await mayLook(owner, shot.area)
  const all = screen.getAllDisplays()
  const display =
    all.find((d) => d.bounds.x === shot.area.x && d.bounds.y === shot.area.y) ?? all[0]
  // The display at its real size, so the region has every pixel there is.
  const scale = Math.min(display.scaleFactor || 1, 2)
  const full = {
    width: Math.round(display.bounds.width * scale),
    height: Math.round(display.bounds.height * scale)
  }
  const before = await layoutBefore(owner)
  const cover = await watchOwnLists()
  const picture = await aroundShot(() => capture(all.indexOf(display), String(display.id), full))
  const got = picture.image.getSize()
  const k = got.width / shot.width
  const shown = (await onlyAllowed(owner, picture.image, display.bounds, before)).image
  const seen = await cover(shown, display.bounds)
  const cut = seen.image.crop({
    x: Math.round(rect.x * k),
    y: Math.round(rect.y * k),
    width: Math.max(1, Math.round(rect.width * k)),
    height: Math.max(1, Math.round(rect.height * k))
  })
  const size = cut.getSize()
  const out = size.width > SHOT_MAX_WIDTH ? cut.resize({ width: SHOT_MAX_WIDTH }) : cut
  touchConsent(owner)
  return { jpeg: out.toJPEG(85), ...out.getSize(), covered: seen.covered }
}

/**
 * One picture of the screen to go with a question asked at the dot, taken at
 * the moment of asking.
 *
 * It does not ask first, and that is the point: pressing the hotkey and typing
 * a question about what is in front of you IS the request to look. There is no
 * agent running yet to put a yes to, and by the time one has started, asked,
 * and been allowed, the window the question was about may be gone — which is
 * why asking "what is this error?" used to answer about the wrong screen.
 *
 * It looks and nothing else. No consent is recorded, so the first time the
 * conversation wants to press, type or click it still has to ask in the
 * ordinary way. Every other guard holds: computer use must be on, the user can
 * turn this off on its own, the dot leaves the picture, a password manager or
 * the lock screen anywhere on this display stops it dead, and focused view
 * covers what the conversation has not been allowed to see.
 *
 * Null rather than a throw, always: a question must still be sendable when the
 * screen cannot be pictured.
 */
export async function glanceForDot(owner: string): Promise<AgentImage | null> {
  // mayGlance below is the rule; this is the same answer reached without
  // asking macOS what is in front, which costs a subprocess on every question.
  if (process.platform !== 'darwin' || !computerUseEnabled() || !dotGlance()) return null
  try {
    const all = screen.getAllDisplays()
    // Where the person is looking: the display their pointer is on.
    const chosen = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const allowed = mayGlance({
      enabled: computerUseEnabled(),
      glance: dotGlance(),
      screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
      frontOffLimits: !!offLimitsMessage(await frontApp()),
      secretOnDisplay: (await windowsOnScreen()).some(
        (w) => overlaps(w.frame, chosen.bounds) && offLimitsMessage(w.app)
      )
    })
    if (!allowed) return null
    const before = await layoutBefore(owner)
    const cover = await watchOwnLists()
    const picture = await within(
      aroundShot(() => capture(all.indexOf(chosen), String(chosen.id), shotSize(chosen.bounds))),
      8_000,
      'The glance timed out.'
    )
    const seen = await onlyAllowed(owner, picture.image, chosen.bounds, before)
    const { image } = await cover(seen.image, chosen.bounds)
    return { mediaType: 'image/jpeg', data: image.toJPEG(72).toString('base64') }
  } catch {
    return null
  }
}

/** The apps with a window on screen, and which is in front. */
export async function appsShowing(owner: string): Promise<{ front: string; apps: string[] }> {
  const front = await mayLook(owner)
  const apps = (await appsOnScreen()).map((a) => a.name)
  return { front: front?.name ?? '', apps: [...new Set(apps)] }
}

export async function takeScreenshot(owner: string, display?: number): Promise<Screenshot> {
  const all = screen.getAllDisplays()
  // The one asked for; else the one last used; else the one the pointer is on,
  // which is where the person is looking.
  const prior = lastShot.get(owner)
  const byPrior =
    prior && all.find((d) => d.bounds.x === prior.area.x && d.bounds.y === prior.area.y)
  const chosen =
    (display !== undefined && all[display]) ||
    byPrior ||
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const front = owner === '__check__' ? null : await mayLook(owner, chosen.bounds)
  sawFront(owner, front?.id ?? null)
  // Where the pointer is at this look: every action is followed by one, so a
  // pointer found elsewhere at the next action was moved by the user.
  const at = pointerNow()
  if (at) pointerLeftAt.set(owner, at)
  else pointerLeftAt.delete(owner)
  const size = shotSize(chosen.bounds)
  // The live stream, when it runs for this display (never for the Settings check,
  // which must try the real capture). Its frame has to show the screen as of a
  // moment after the windows were first listed, as a capture taken now would.
  const live = owner === '__check__' ? null : streamFor(chosen.id, size)
  const before = await phase('guard', () => layoutBefore(owner))
  const cover = await phase('guard', () => watchOwnLists())
  // Taken once the listing is done: a frame from during it could still show a
  // secret window that closed while the windows were listed, which neither list has.
  const listedAt = Date.now()
  const picture = await phase('capture', async () => {
    const f = live ? await live.snap(600, listedAt) : null
    if (frameUsable(f, listedAt, size))
      return {
        image: nativeImage.createFromBitmap(f.bgra, { width: f.width, height: f.height }),
        via: 'stream' as const
      }
    return aroundShot(() => capture(all.indexOf(chosen), String(chosen.id), size))
  })
  const got = picture.image.getSize()
  const shot: Shot = { width: got.width, height: got.height, area: chosen.bounds }
  // A stream frame is always checked against the windows as they are after it too,
  // even when nothing secret was listed before.
  const seen = await phase('guard', () =>
    onlyAllowed(owner, picture.image, chosen.bounds, picture.via === 'stream' ? (before ?? []) : before)
  )
  const { image, covered } = await phase('guard', () => cover(seen.image, chosen.bounds))
  lastShot.set(owner, shot)
  userTookOver = false
  lastVia = picture.via
  const encodeStart = Date.now()
  const jpeg = image.toJPEG(72)
  addPhase('encode', Date.now() - encodeStart)
  return {
    shot,
    jpeg,
    hidden: seen.hidden,
    covered,
    displays: all.map((d, index) => ({
      index,
      width: d.bounds.width,
      height: d.bounds.height,
      current: d.id === chosen.id
    }))
  }
}

// --- acting ----------------------------------------------------------------

export type ComputerAction =
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle'; count?: number }
  | { type: 'drag'; x: number; y: number; toX: number; toY: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'type'; text: string }
  | { type: 'key'; keys: string }

/** The helper's arguments for an action, its points mapped onto the screen. Throws what to tell the agent. */
export function cuseArgs(action: ComputerAction, shot: Shot | undefined): string[] {
  const at = (x: number, y: number): [string, string] => {
    if (!shot) throw new Error('Take a computer_screenshot first: points are measured on it.')
    const p = toScreenPoint(shot, x, y)
    if (!p)
      throw new Error(
        `(${x}, ${y}) is outside the screenshot, which is ${shot.width}×${shot.height}. Take a new one and use its coordinates.`
      )
    return [String(p.x), String(p.y)]
  }
  switch (action.type) {
    case 'move':
      return ['move', ...at(action.x, action.y)]
    case 'click':
      return [
        'click',
        ...at(action.x, action.y),
        action.button ?? 'left',
        String(Math.min(3, Math.max(1, Math.round(action.count ?? 1))))
      ]
    case 'drag':
      return ['drag', ...at(action.x, action.y), ...at(action.toX, action.toY)]
    case 'scroll':
      return [
        'scroll',
        ...at(action.x, action.y),
        String(Math.round(action.dx)),
        String(Math.round(action.dy))
      ]
    case 'type':
      return ['type', action.text]
    case 'key':
      return ['key', action.keys.toLowerCase()]
  }
}

// --- consent, and stopping ---------------------------------------------------

/** When each conversation last used the Mac with the user's yes. */
const allowed = new Map<string, number>()
let stopHeld = false
let idleTimer: ReturnType<typeof setTimeout> | null = null
let onStop: ((chatId: string) => void) | null = null

/** Who to tell to stop a conversation's agent (set by mcp.ts, to keep this module free of it). */
export function setComputerStop(fn: (chatId: string) => void): void {
  onStop = fn
}

export function hasConsent(owner: string, now = Date.now()): boolean {
  return consentStands(allowed.get(owner), now, grantedAt.get(owner), actionsDone.get(owner) ?? 0)
}

/** When the user last said yes for a conversation, and what it has done since. */
const grantedAt = new Map<string, number>()
const actionsDone = new Map<string, number>()

/** Still working, so not idle. Does not renew the yes itself. */
export function touchConsent(owner: string, now = Date.now()): void {
  if (allowed.has(owner)) allowed.set(owner, now)
}

/**
 * Whether a point on the screen is on one of Superagent's own floating
 * surfaces (the dot and its panel, which can hold an Allow button). Set by
 * index.ts, to keep this module free of the windows.
 */
let onOwnSurface: (x: number, y: number) => boolean = () => false

/**
 * Something to do around a picture of the screen being taken: the dot steps
 * out of it for that moment (dot.ts). Set by index.ts, as above.
 */
let aroundShot: <T>(take: () => Promise<T>) => Promise<T> = (take) => take()
export function setShotCurtain(fn: <T>(take: () => Promise<T>) => Promise<T>): void {
  aroundShot = fn
}
export function setOwnSurfaceProbe(fn: (x: number, y: number) => boolean): void {
  onOwnSurface = fn
}

export function grantConsent(owner: string, now = Date.now()): void {
  userTookOver = false
  grantedAt.set(owner, now)
  actionsDone.set(owner, 0)
  // From the moment of the yes, not only from the first action.
  holdStopKey()
  // A new yes starts over: each app is asked about again.
  approved.delete(owner)
  allowed.set(owner, now)
}

/** Everything stops: every yes is withdrawn and each agent using the Mac is interrupted. */
export function stopComputerUse(): string[] {
  const stopped = [...allowed.keys()]
  // Whatever is being typed or dragged right now ends here, not when it is done.
  for (const child of [...running, ...remoteRunning]) child.kill('SIGKILL')
  running.clear()
  remoteRunning.clear()
  // Whatever was drawn for the person goes with it.
  clearOverlays()
  allowed.clear()
  grantedAt.clear()
  actionsDone.clear()
  approved.clear()
  holder = null
  // A countdown that is up ends as stopped: what it was for never happens.
  stopPauses()
  stopLiveStream()
  for (const id of stopped) onStop?.(id)
  setActive(false)
  return stopped
}

/** Whether ⌥Esc is ours right now, and whether macOS refused it to us. */
let stopRefused = false

/**
 * Others that end when ⌥Esc is pressed, and that need it held while they run
 * (remote control: a phone working this Mac). One accelerator, one owner: they
 * share ours rather than register it a second time.
 */
const stopListeners = new Set<() => void>()
const stopHolders = new Set<string>()

export function addStopListener(fn: () => void): () => void {
  stopListeners.add(fn)
  return () => stopListeners.delete(fn)
}

/** Keep ⌥Esc held for `who` until it lets go, whether or not computer use has a yes. */
export function holdStopKeyFor(who: string): void {
  stopHolders.add(who)
  holdStopKey()
}

export function releaseStopKeyFor(who: string): void {
  stopHolders.delete(who)
  if (!anyConsent() && stopHolders.size === 0) releaseStopKey()
}

/** Everything stops, and everything that waits on the stop key hears it: ⌥Esc and a double Esc. */
function stopFromKey(): void {
  stopComputerUse()
  for (const fn of stopListeners) {
    try {
      fn()
    } catch {
      // one listener failing must not keep the others from stopping
    }
  }
  broadcastToWindows('computer:stopped')
}

/** An action is being carried out, or was a moment ago: a hand on the mouse or keys now is a takeover. */
let actingUntil = 0
let userTookOver = false
export const acting = (): boolean => Date.now() < actingUntil || running.size > 0

/**
 * Keys and the mouse, listened to (never posted) while computer use has a
 * yes: a double Esc stops everything, and any key or mouse move during an
 * action halts it. Not in a test run, which has no person at the keys.
 */
function ensureKeyWatch(): void {
  if ((process.env.COVE_USER_DATA || process.env.VITEST) && process.env.COVE_E2E_KEYWATCH !== '1')
    return
  startKeyWatch({
    bin: keywatchPath(),
    acting,
    onLost: (restarted) => {
      // Settings' "take over" row says whether the listener is there.
      broadcastToWindows('computer:changed')
      try {
        new Notification({
          title: restarted ? 'Key listener restarted' : 'Key listener stopped',
          body: restarted
            ? 'Superagent’s listener for Esc, keys and the mouse stopped unexpectedly and was started again.'
            : 'Double Esc and taking over by hand are off. The Stop button and ⌥Esc still work.'
        }).show()
      } catch {
        // no notification support: the Settings row still says it
      }
    },
    onReady: () => broadcastToWindows('computer:changed'),
    onVerdict: (v) => {
      if (v === 'stop') return stopFromKey()
      noteTakeover()
      // Nothing is posted until the agent looks again: the menu-bar tile must not go on saying
      // "Using your Mac". Its next action says so again. The yes and the stop key stay as they are.
      broadcastToWindows('computer:active', false)
    }
  })
}

/** A person's hand: cut short what is being posted, and post nothing more until the agent looks again. */
export function noteTakeover(): void {
  userTookOver = true
  for (const child of [...running, ...remoteRunning]) child.kill('SIGKILL')
  stopPauses()
}

/** For a test: whether the last action was halted by a person. */
export const tookOver = (): boolean => userTookOver

function keywatchPath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'keywatch')]
    : [join(__dirname, '../../native/keywatch'), join(process.cwd(), 'native/keywatch')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

function holdStopKey(): void {
  ensureKeyWatch()
  if (stopHeld) return
  try {
    stopHeld = globalShortcut.register(COMPUTER_STOP_HOTKEY, stopFromKey)
  } catch {
    stopHeld = false
  }
  stopRefused = !stopHeld
}

function releaseStopKey(): void {
  stopKeyWatch()
  // No conversation has a yes any more: nothing looks, so nothing streams.
  stopLiveStream()
  if (!stopHeld) return
  globalShortcut.unregister(COMPUTER_STOP_HOTKEY)
  stopHeld = false
}

const anyConsent = (): boolean => [...allowed.keys()].some((o) => hasConsent(o))

/**
 * The indicator follows activity: on with an action, off after a quiet while.
 * The stop key does not: it is held for as long as any conversation still has
 * a yes, so it works while the agent is thinking between two steps.
 */
function setActive(on: boolean): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  if (on) {
    holdStopKey()
    idleTimer = setTimeout(() => setActive(false), 20_000)
  } else if (anyConsent()) {
    // Look again once the yes could have lapsed.
    idleTimer = setTimeout(() => setActive(false), 60_000)
    idleTimer.unref?.()
  } else if (stopHolders.size === 0) releaseStopKey()
  broadcastToWindows('computer:active', on)
}

/** The app in front: where a key press or typed text would go. Null if macOS will not say. */
export function frontApp(): Promise<AppRef | null> {
  return new Promise((resolve) =>
    execFile('/usr/bin/lsappinfo', ['front'], { timeout: 4000 }, (err, asn) => {
      if (err || !String(asn).trim()) return resolve(null)
      execFile(
        '/usr/bin/lsappinfo',
        ['info', '-only', 'bundleid', '-only', 'name', String(asn).trim()],
        { timeout: 4000 },
        (e, out) => resolve(e ? null : appFrom(String(out)))
      )
    })
  )
}

/**
 * Why the Mac must not be used right now, or null. The lock screen and the
 * apps where secrets live are out of bounds whatever was asked: an agent has
 * no business typing into a password manager, and anything aimed at a locked
 * Mac is aimed at its password field.
 */
// --- the user's own list of apps to stay out of ---------------------------

const DENIED_KEY = 'computer.denied'

export function deniedApps(): AppRef[] {
  if (deniedNow) return deniedNow
  const deniedRow = settingGet(DENIED_KEY)
  if (deniedRow === undefined) return []
  try {
    const saved = JSON.parse(deniedRow || '[]') as AppRef[]
    deniedNow = Array.isArray(saved)
      ? saved.filter((a) => a && typeof a.id === 'string' && typeof a.name === 'string')
      : []
  } catch {
    deniedNow = []
  }
  return deniedNow
}

export function denyApp(app: AppRef): AppRef[] {
  const rest = deniedApps().filter((a) => a.id.toLowerCase() !== app.id.toLowerCase())
  const next = [...rest, app].sort((a, b) => a.name.localeCompare(b.name))
  deniedNow = next
  settingSet(DENIED_KEY, JSON.stringify(next))
  // Kept out is kept out: any leave it had goes.
  if (appRule(app.id)) setAppRule(app, null)
  return next
}

export function undenyApp(id: string): AppRef[] {
  const next = deniedApps().filter((a) => a.id.toLowerCase() !== id.toLowerCase())
  deniedNow = next
  settingSet(DENIED_KEY, JSON.stringify(next))
  return next
}

// --- the user's standing answers, app by app -------------------------------

/** 'allow': work in it without asking each conversation. 'look': see it, never act in it. */
export type AppLevel = 'allow' | 'look'
export interface AppRule extends AppRef {
  level: AppLevel
}

const RULES_KEY = 'computer.rules'
let rulesNow: AppRule[] | null = null

export function appRules(): AppRule[] {
  if (rulesNow) return rulesNow
  const rulesRow = settingGet(RULES_KEY)
  if (rulesRow === undefined) return []
  try {
    const saved = JSON.parse(rulesRow || '[]') as AppRule[]
    rulesNow = Array.isArray(saved)
      ? saved.filter(
          (a) =>
            a &&
            typeof a.id === 'string' &&
            typeof a.name === 'string' &&
            (a.level === 'allow' || a.level === 'look')
        )
      : []
  } catch {
    rulesNow = []
  }
  return rulesNow
}

/** The user's standing answer for an app, if they gave one. */
export function appRule(id: string): AppLevel | null {
  return appRules().find((r) => r.id.toLowerCase() === id.toLowerCase())?.level ?? null
}

export function setAppRule(app: AppRef, level: AppLevel | null): AppRule[] {
  const rest = appRules().filter((r) => r.id.toLowerCase() !== app.id.toLowerCase())
  // An app that is out of bounds cannot be given leave here: the keep-out list wins.
  const next = (
    level && !offLimitsApp(app.id, deniedApps())
      ? [...rest, { ...app, level }]
      : rest
  ).sort((a, b) => a.name.localeCompare(b.name))
  rulesNow = next
  settingSet(RULES_KEY, JSON.stringify(next))
  return next
}

/** The app in a .app folder, read from its Info.plist. Null when it is not one. */
export function appAtPath(path: string): Promise<AppRef | null> {
  const plist = join(path, 'Contents', 'Info.plist')
  const read = (key: string): Promise<string> =>
    new Promise((resolve) =>
      execFile('/usr/bin/plutil', ['-extract', key, 'raw', plist], { timeout: 4000 }, (e, out) =>
        resolve(e ? '' : String(out).trim())
      )
    )
  return Promise.all([
    read('CFBundleIdentifier'),
    read('CFBundleDisplayName'),
    read('CFBundleName')
  ]).then(([id, display, name]) =>
    id ? { id, name: display || name || basename(path).replace(/\.app$/, '') } : null
  )
}

/**
 * Why this app is out of bounds, or null. `acting` is for the mouse and
 * keyboard, which Superagent's own window is closed to as well; looking at
 * the screen while Superagent is in front is fine.
 */
function offLimitsMessage(app: AppRef | null, acting = false): string | null {
  const name = offLimitsApp(app?.id, deniedApps())
  // Looked at, never touched: the user's own rule for this app.
  if (!name && acting && app && appRule(app.id) === 'look')
    return `The user lets computer use look at ${app.name} but not act in it (Settings → General → Computer use). Tell them what you would have done there.`
  if (!name) return null
  if (name === 'the lock screen')
    return 'This Mac is locked. Nothing can be done on it until the user unlocks it; do not try to.'
  return OFF_LIMITS_NAMES.includes(name) || waitsOnUser(name)
    ? `${name} is in the way, and computer use does not operate in it: it holds the user's secrets. Ask the user to do that part themselves, or to bring another app to the front.`
    : `The user has put ${name} out of bounds for computer use (Settings → General → Computer use). Do not look for a way round it; say which part they have to do themselves.`
}

export async function offLimitsNow(): Promise<string | null> {
  return offLimitsMessage(await frontApp())
}

/**
 * Whose window is at a point on the screen: what a click there lands on. Null
 * when it is no app's (the desktop, the menu bar). Throws when the helper could
 * not say (it failed, timed out or was killed): that is not "no app", and the
 * caller must not fall back to the app in front.
 */
function appAt(x: string, y: string): Promise<AppRef | null> {
  return cuse(['at', x, y]).then(({ ok, out }) => {
    if (!ok) throw new Error('macOS would not say what is at that point.')
    return ownerApp(
      typeof out.name === 'string' ? out.name : '',
      typeof out.bundle === 'string' ? out.bundle : ''
    )
  })
}

/** Every app with a window on screen now. Empty when the helper cannot say. */
function windowsOnScreen(): Promise<{ app: AppRef; frame: ScreenArea }[]> {
  type Raw = {
    name?: unknown
    bundle?: unknown
    x?: unknown
    y?: unknown
    w?: unknown
    h?: unknown
  }
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0)
  return cuse(['windows']).then(({ out }) =>
    (Array.isArray(out.apps) ? (out.apps as Raw[]) : []).flatMap((a) => {
      const app = ownerApp(
        typeof a.name === 'string' ? a.name : '',
        typeof a.bundle === 'string' ? a.bundle : ''
      )
      return app ? [{ app, frame: { x: n(a.x), y: n(a.y), width: n(a.w), height: n(a.h) } }] : []
    })
  )
}

/** Every app with a window on screen now, once each. */
async function appsOnScreen(): Promise<AppRef[]> {
  const seen = new Set<string>()
  return (await windowsOnScreen())
    .map((w) => w.app)
    .filter((a) => !seen.has(a.id) && !!seen.add(a.id))
}

/**
 * Superagent's own windows and shortcuts, asked of index.ts so this module
 * stays free of them. `focused`: one of its windows has the keyboard, which
 * the dot's panel can have without Superagent being the app in front.
 */
let own: { focused: () => boolean; shortcuts: () => string[] } = {
  focused: () => false,
  shortcuts: () => []
}
export function setOwnProbe(p: typeof own): void {
  own = p
}

/**
 * The apps an action would touch. The mouse touches whatever is under the
 * point (both ends of a drag), which need not be the app in front; the
 * keyboard goes to the app in front. Where a point is on no app's window (the
 * menu bar, the desktop), it is the app in front that answers.
 */
export async function targetApps(owner: string, action: ComputerAction): Promise<AppRef[]> {
  const args = cuseArgs(action, lastShot.get(owner))
  const front = await frontApp()
  const found: (AppRef | null)[] = []
  if (action.type === 'type' || action.type === 'key') found.push(front)
  else {
    found.push((await appAt(args[1], args[2])) ?? front)
    if (action.type === 'drag') found.push((await appAt(args[3], args[4])) ?? front)
  }
  const seen = new Set<string>()
  return found.filter((a): a is AppRef => !!a && !seen.has(a.id) && !!seen.add(a.id))
}

/**
 * Which app a name means, without opening it: "TextEdit" is com.apple.TextEdit.
 * Null when macOS knows no app by that name. Asked of Launch Services through
 * osascript; nothing is sent to the app itself.
 */
export function appNamed(name: string): Promise<AppRef | null> {
  const clean = name.replace(/["\\]/g, '').trim()
  if (!clean) return Promise.resolve(null)
  return new Promise((resolve) =>
    execFile(
      '/usr/bin/osascript',
      ['-e', `id of app "${clean}"`],
      { timeout: 6000 },
      (err, out) => {
        const id = String(out ?? '').trim()
        resolve(!err && /^[\w.-]+$/.test(id) ? { id, name: clean } : null)
      }
    )
  )
}

/** Why an app must not be worked in, whoever is in front. Null when it may be. */
export function offLimitsFor(app: AppRef): string | null {
  return offLimitsMessage(app, true)
}

/** Whether this conversation has been allowed to work in an app. */
export function appApproved(owner: string, id: string): boolean {
  // Said yes to in this conversation, allowed for good in Settings, or every
  // app allowed by the switch there. Out of bounds is checked elsewhere and
  // comes first: this is never a way into a password manager.
  return !!approved.get(owner)?.has(id.toLowerCase()) || appRule(id) === 'allow' || !askBeforeApps()
}

/** What is on the clipboard, as text. It is the user's, and often a password: asked about every time. */
export async function readClipboard(): Promise<string> {
  // Electron 44 reads the clipboard asynchronously.
  return await clipboard.readText()
}

/** Put text on the clipboard, to paste with ⌘V: surer than typing a long piece key by key. */
export function writeClipboard(text: string, owner = ''): void {
  clipboard.writeText(text)
  lastWritten.set(owner, text)
}

/** What each conversation last put on the clipboard itself. */
const lastWritten = new Map<string, string>()

/**
 * Whether what is on the clipboard now is what this conversation put there.
 * Pasting that shows the agent nothing new; pasting anything else is a way to
 * read what the user copied, and is asked about like reading it.
 */
export async function clipboardIsOwn(owner: string): Promise<boolean> {
  const mine = lastWritten.get(owner)
  return mine !== undefined && (await clipboard.readText()) === mine
}

// --- one app at a time, asked about ---------------------------------------

/** The apps each conversation has been allowed to work in. */
const approved = new Map<string, Set<string>>()

export function approveApp(owner: string, id: string): void {
  if (!approved.has(owner)) approved.set(owner, new Set())
  approved.get(owner)!.add(id.toLowerCase())
}

/**
 * The apps this action would touch that the user has not yet said yes to, for
 * this conversation. Ones that are out of bounds are not asked about: the
 * action is refused instead.
 */
export async function appsToAsk(owner: string, action: ComputerAction): Promise<AppRef[]> {
  return (await targetApps(owner, action)).filter(
    (a) => !appApproved(owner, a.id) && !offLimitsMessage(a, true)
  )
}

// --- one conversation at a time --------------------------------------------

let holder: { owner: string; at: number } | null = null

/** Take the Mac for this conversation, or say why not. */
function claim(owner: string): void {
  if (heldByAnother(holder, owner, Date.now()))
    throw new Error(
      'Another conversation is using this Mac right now, and two cannot share one pointer and keyboard. Wait a minute and try again, or tell the user.'
    )
  holder = { owner, at: Date.now() }
}

/** Where the pointer was when each conversation last looked, or last acted. */
const pointerLeftAt = new Map<string, { x: number; y: number }>()

/** For a test: as if an action had just left the pointer here. */
export function leftPointerAt(owner: string, at: { x: number; y: number }): void {
  pointerLeftAt.set(owner, at)
}

function pointerNow(): { x: number; y: number } | null {
  try {
    return screen.getCursorScreenPoint()
  } catch {
    return null
  }
}

/** The app that was in front when each conversation last looked at the screen. */
const frontAtLook = new Map<string, string>()

/** Record which app was in front for a look. Unknown is not recorded. */
export function sawFront(owner: string, bundleId: string | null): void {
  if (bundleId) frontAtLook.set(owner, bundleId)
  else frontAtLook.delete(owner)
}

/** A menu, a dialog or any other window of Superagent's beside the main one: keys and clicks would go to it. */
async function noSelfPopups(): Promise<void> {
  const open = (await layout()).find((w) => !!w.app && isSelfApp(w.app.id) && w.layer >= 8)
  if (open)
    throw new Error(
      "A menu or a dialog of Superagent's is open (a native question, a context menu, the banner), and computer use does not act while one is: the person answers it. Close it with the mouse only if it is a plain menu, or ask them."
    )
}

/** What is at a point: the window's app, process, layer and number, as the helper reports it. Throws when it cannot say. */
async function hitAt(
  x: number,
  y: number
): Promise<{ app: AppRef | null; self: boolean; layer: number; win: number | null }> {
  const { ok, out } = await cuse(['at', String(x), String(y)])
  if (!ok) throw new Error('macOS would not say what is at that point.')
  const app = ownerApp(
    typeof out.name === 'string' ? out.name : '',
    typeof out.bundle === 'string' ? out.bundle : ''
  )
  const pid = typeof out.pid === 'number' ? out.pid : 0
  return {
    app,
    self: pid === process.pid || isSelfApp(app?.id),
    layer: typeof out.layer === 'number' ? out.layer : 0,
    win: typeof out.win === 'number' ? out.win : null
  }
}

/**
 * Superagent's own window, worked in like any app's except where an agent could approve or widen
 * its own powers (self-guard.ts; the window itself is asked, on every action). Null when the
 * action does not touch Superagent; otherwise the scene it was checked against; throws a reason
 * when it must not happen. For the mouse: every point's window (a dialog or panel of ours, the
 * title bar, a refused region, and the menu bar while Superagent is in front are refused). For keys: the
 * app in front is Superagent, so its window must have the keyboard and not be where one is
 * answering something.
 */
async function selfScene(
  action: ComputerAction,
  args: string[],
  front: AppRef | null
): Promise<SelfScene | null> {
  if (action.type === 'type' || action.type === 'key') {
    if (!isSelfApp(front?.id)) return null
    const scene = await readScene()
    await noSelfPopups()
    const no = keysRefusal(
      scene,
      action.type === 'type' ? { type: 'type', text: action.text } : { type: 'key', keys: action.keys }
    )
    if (no) throw new Error(no)
    return scene
  }
  const pts: [number, number][] =
    action.type === 'drag'
      ? [
          [Number(args[1]), Number(args[2])],
          [Number(args[3]), Number(args[4])]
        ]
      : [[Number(args[1]), Number(args[2])]]
  if (action.type === 'click' && (action.count ?? 1) > 1)
    throw new Error(
      "A double or triple click is not sent inside Superagent: the first click can change what is under the second. Click once at a time."
    )
  const hits = await Promise.all(pts.map(([x, y]) => hitAt(x, y)))
  // Where no app has a window (the menu bar, the desktop) the app in front answers: Superagent's
  // menu bar quits and closes and opens settings.
  const bar = hits.some((h) => !h.app && !h.self) && isSelfApp(front?.id)
  if (bar)
    throw new Error(
      "That point is Superagent's menu bar or the desktop beside it, and computer use does not use Superagent's menus (they quit, close and open settings). Click in its window."
    )
  if (!hits.some((h) => h.self)) return null
  const scene = await readScene()
  await noSelfPopups()
  hits.forEach((h, i) => {
    if (!h.self) return
    const no = pointRefusal(scene, h, pts[i][0], pts[i][1])
    if (no) throw new Error(no)
  })
  return scene
}

/** Do one thing with the mouse or keyboard, for a conversation that has been allowed to. */
export async function act(owner: string, action: ComputerAction): Promise<void> {
  const turn = { end: (): void => {} }
  try {
    await actOnce(owner, action, turn)
  } finally {
    turn.end()
  }
}
async function actOnce(owner: string, action: ComputerAction, turn: { end: () => void }): Promise<void> {
  const args = cuseArgs(action, lastShot.get(owner))
  const front = await frontApp()
  // The lock screen and a password manager in front stop everything; then each
  // app the action would actually touch is checked, which for the mouse is
  // whatever is under the point.
  const no =
    offLimitsMessage(front) ??
    (await targetApps(owner, action)).map((a) => offLimitsMessage(a, true)).find(Boolean)
  if (no) throw new Error(no)
  // Superagent's own window is worked in like any app's, except where an agent could approve or
  // widen its own powers (self-guard.ts, asked of the window itself on every action).
  const self = await selfScene(action, args, front)
  if (self) turn.end = agentActs()
  // The dot floats over other apps' windows, so the window under the point is
  // not the whole story: its panel is where an Allow button can be.
  const pts = args.slice(1, action.type === 'drag' ? 5 : 3).map(Number)
  if (
    action.type !== 'type' &&
    action.type !== 'key' &&
    (onOwnSurface(pts[0], pts[1]) || (action.type === 'drag' && onOwnSurface(pts[2], pts[3])))
  )
    throw new Error(
      "That point is on Superagent Control's own panel or floating tile, and computer use does not click its own controls. If it is in the way, ask the user to move it."
    )
  // The yes was for this conversation, a while ago: check it still stands here
  // too, not only in the tools.
  if (!hasConsent(owner))
    throw new Error(
      'The user has not allowed this conversation to use the Mac. Ask again through the tool.'
    )
  // A person's key or mouse move halted the last action: nothing more until the agent has looked again.
  if (userTookOver) throw new Error(TOOK_OVER)
  actingUntil = Date.now() + 1500
  claim(owner)
  const keys = action.type === 'type' || action.type === 'key'
  // Not knowing where keys would go is a reason not to send them.
  if (keys && !front)
    throw new Error(
      'macOS would not say which app is in front, so nothing was typed. Take a screenshot and try again.'
    )
  // The dot's panel can hold the keyboard while another app is "in front".
  if (keys && own.focused() && !isSelfApp(front?.id))
    throw new Error(
      "The keyboard is in Superagent's own window, and computer use does not type there. Click in the app you mean first, or use computer_open_mac_app."
    )
  if (
    action.type === 'key' &&
    [COMPUTER_STOP_HOTKEY, ...own.shortcuts()].some(
      (k) => normalKeyCombo(k) === normalKeyCombo(action.keys)
    )
  )
    throw new Error(
      "That is one of Superagent's own shortcuts, and computer use does not press it."
    )
  // Keys go to whatever is in front. If that is no longer the app the agent
  // was looking at, the text would land somewhere it has not seen.
  const seen = frontAtLook.get(owner)
  if ((action.type === 'type' || action.type === 'key') && focusMoved(seen, front?.id))
    throw new Error(
      'Another app has come to the front since you last looked at the screen, so nothing was typed. Take a screenshot and check where the cursor is before trying again.'
    )
  // The pointer is not where it was at the last look: the user has their hand
  // on the mouse. Stand back until the agent has looked again.
  if (pointerMoved(pointerLeftAt.get(owner), pointerNow())) {
    pointerLeftAt.delete(owner)
    throw new Error(
      'The user moved the mouse since you last looked at the screen, so nothing was done: they may be using the Mac themselves. Take a screenshot to see what changed before going on.'
    )
  }
  touchConsent(owner)
  actionsDone.set(owner, (actionsDone.get(owner) ?? 0) + 1)
  setActive(true)
  // Where it is about to land, shown first.
  if (action.type === 'click' || action.type === 'drag' || action.type === 'scroll')
    await announce(Number(args[1]), Number(args[2]), ringLabel(action))
  // The display as it is just before the action, to tell afterwards when it has moved and stopped.
  await armSettle(owner)
  // In Superagent's own window the pointer is brought to the point first and the window asked
  // again: a card that came up under the point meanwhile (a permission, a question) is not clicked.
  if (self && (action.type === 'click' || action.type === 'drag')) {
    const r = await cuse(['move', args[1], args[2]])
    if (!r.ok) throw new Error(r.error || 'The action could not be carried out.')
    await selfScene(action, args, front)
  }
  const actStart = Date.now()
  // Text with Return in it can open something else part-way (Spotlight, then
  // an app): it goes a line at a time, and stops if the app in front changes.
  const parts = action.type === 'type' ? typedLines(action.text) : null
  if (parts && parts.length > 1) {
    const typingFrom = pointerNow()
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        // Typing never moves the pointer: if it moved, a hand is on the mouse.
        if (pointerMoved(typingFrom, pointerNow())) throw new Error(TOOK_OVER)
        const now = await frontApp()
        if (!hasConsent(owner)) throw new Error('Stopped by the user.')
        if (!now || now.id.toLowerCase() !== front?.id.toLowerCase())
          throw new Error(
            `Typing stopped after ${i} line${i === 1 ? '' : 's'}: pressing Return brought ${now?.name ?? 'another app'} to the front, and the rest was not typed there. Take a screenshot to see where things are.`
          )
      }
      if (self && i > 0) await selfScene(action, args, front)
      const r = await cuse(['type', parts[i]])
      if (!r.ok) throw new Error(r.error || 'The action could not be carried out.')
    }
  } else {
    if (self && (action.type === 'key' || action.type === 'type')) await selfScene(action, args, front)
    const res = await cuse(args)
    if (!res.ok) throw new Error(res.error || 'The action could not be carried out.')
  }
  if (self && (action.type === 'type' || action.type === 'key')) noteOwnKeys()
  addPhase('act', Date.now() - actStart)
  actingUntil = Date.now() + 600
  const at = pointerNow()
  if (at) pointerLeftAt.set(owner, at)
  else pointerLeftAt.delete(owner)
}

/** Wait a fixed time (a deliberate pause the agent asked for, or a fallback). */
export const settle = (ms = 450): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The display just before each conversation's last action, as a tiny picture. */
const armed = new Map<string, Uint8Array | null>()
/**
 * With the live stream: when each conversation's last action was about to be
 * posted, and whether the screen was already moving then (outside Superagent's
 * own windows: a video, an animation), in which case the stream cannot tell the
 * action's change from the rest and the fixed pause is kept.
 */
const armedAt = new Map<string, { at: number; busy: boolean }>()
/** Moving this recently before an action counts as already moving. */
const BUSY_BEFORE_MS = 150

/** Take the "before" picture for a conversation's next action, for tools that do not go through `act`. */
export async function armSettle(owner: string): Promise<void> {
  // The live stream needs no picture: only the moment, to tell its changes from older ones.
  // Only one already running for a look: arming never starts one (a look checks
  // consent first) nor moves it to another display under a look's feet.
  const live = liveStream?.running ? liveStream : null
  if (live) {
    const now = Date.now()
    const last = live.lastChange()
    armedAt.set(owner, { at: now, busy: last !== null && last > now - BUSY_BEFORE_MS })
    armed.delete(owner)
    return
  }
  armedAt.delete(owner)
  if (!settleDetectOn()) return
  armed.set(owner, await grabWatch())
}

/**
 * Settled-screen detection is OFF by default (measured 2026-12-14, T1): Electron's
 * screen capturer costs ~280 ms a picture whatever the size, so watching the display
 * by polling it takes longer than the fixed 450 ms wait it was meant to beat. It is
 * kept for a faster frame source (T3's ScreenCaptureKit helper); COVE_SETTLE_DETECT=1
 * turns it on to try one.
 */
export function settleDetectOn(): boolean {
  return process.env.COVE_SETTLE_DETECT === '1'
}

/**
 * A tiny picture of the display the pointer is on, in memory, only to compare
 * with the next one. It is never kept, sent or shown, so what is on the screen
 * (a password manager included) is not exposed by it; null when it cannot be had.
 */
async function grabWatch(): Promise<Uint8Array | null> {
  try {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const sources = await within(
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: WATCH_SIZE }),
      2_000,
      'watch capture timed out'
    )
    const src = sources.find((x) => x.display_id === String(d.id)) ?? sources[0]
    if (!src || src.thumbnail.isEmpty()) return null
    return new Uint8Array(src.thumbnail.toBitmap({ scaleFactor: 1 }))
  } catch {
    return null
  }
}

/**
 * Let what was just done show on screen before it is photographed: wait until
 * the display has moved and stopped (usually 100-200 ms), never longer than
 * 1.5 s, and say whether it moved at all. Without a picture to compare it
 * waits a short fixed time. Replaces a fixed 450 ms sleep.
 */
export async function settleAfterAction(
  owner: string,
  kind: PauseKind = 'click',
  quiet = false
): Promise<{ changed: boolean }> {
  // The live stream: done once the screen moved and went still; when nothing moves,
  // never sooner than the fixed pause this kind of action had (an app that starts
  // drawing late is waited for as before). A step inside a batch keeps its short pause.
  const arm = armedAt.get(owner)
  armedAt.delete(owner)
  const live = arm && !arm.busy && !quiet ? liveStream : null
  if (live?.running) {
    const t = Date.now()
    const r = await settleFromChanges(arm!.at, () => live.lastChange(), {
      unchangedMs: pauseAfter(kind, false),
      minMs: stableFloor(kind)
    })
    if (r.how !== 'blind') {
      addPhase('settle', Date.now() - t)
      noteSettled(r.how)
      return { changed: r.how !== 'unchanged' }
    }
    // The stream went away mid-wait: what is left of the fixed pause.
    await settle(Math.max(0, pauseAfter(kind, quiet) - (Date.now() - t)))
    addPhase('settle', Date.now() - t)
    return { changed: true }
  }
  if (!settleDetectOn()) {
    const t = Date.now()
    await settle(pauseAfter(kind, quiet))
    addPhase('settle', Date.now() - t)
    return { changed: true }
  }
  const before = armed.get(owner) ?? null
  armed.delete(owner)
  const t = Date.now()
  const r = await settleScreen(before, grabWatch)
  addPhase('settle', Date.now() - t)
  noteSettled(r.how)
  return { changed: r.how !== 'unchanged' }
}

// --- what remote control borrows -------------------------------------------
// Remote control (main/remote-control/) is a phone working this Mac. It uses the
// same helper, the same capture, the same keep-out list and the same questions
// about what is in front; these are those, handed over without making the
// internals public one by one.

/** Helper runs that remote control started, kept apart from computer use's own. */
const remoteRunning = new Set<ChildProcess>()

/**
 * The helper, one action, for remote control. What comes back is only whether it
 * worked: a fixed sentence, never the helper's or the system's words, since
 * those reach a phone. Runs that post events can be cut short with killRunningHelper.
 */
export async function runHelper(args: string[]): Promise<{ ok: boolean; error: string }> {
  const r = await cuse(args, remoteRunning)
  return { ok: r.ok, error: r.ok ? '' : 'The Mac did not do that.' }
}

/** Cut short what remote control is posting. A computer-use agent's own run is left alone. */
export function killRunningHelper(): number {
  const n = remoteRunning.size
  for (const child of remoteRunning) child.kill('SIGKILL')
  remoteRunning.clear()
  return n
}

/** A picture of one display at a width, as pixels (four bytes each). */
export async function captureDisplayBitmap(
  display: Electron.Display,
  width: number
): Promise<{ width: number; height: number; data: Buffer }> {
  const all = screen.getAllDisplays()
  const size = shotSize(display.bounds, width)
  const picture = await aroundShot(() => capture(all.indexOf(display), String(display.id), size))
  const got = picture.image.getSize()
  const data = picture.image.toBitmap({ scaleFactor: 1 })
  return { width: got.width, height: got.height, data }
}

/** Every window on screen, front to back. Throws when the helper cannot say. */
export const windowLayout = layout

/** The app whose window is at a point, or null. */
export function appUnder(x: number, y: number): Promise<AppRef | null> {
  return appAt(String(x), String(y))
}

/** Superagent's own floating windows and keyboard, as index.ts reported them. */
export function ownWindows(): {
  surfaceAt: (x: number, y: number) => boolean
  focused: () => boolean
  shortcuts: () => string[]
} {
  return {
    surfaceAt: (x, y) => onOwnSurface(x, y),
    focused: () => own.focused(),
    shortcuts: () => own.shortcuts()
  }
}

export function registerComputerUseIpc(): void {
  void loadPauseSettings()
  // Known from the start: a Mac locked before the first call from behind counts too.
  watchLock()
  ipcMain.handle('computer:status', () => computerStatus())
  /** What agents have done with the Mac lately, newest first, with each chat's name. */
  ipcMain.handle('computer:log', () =>
    recentComputerLog(150).map((e) => ({ ...e, chat: getChat(e.owner)?.title ?? '' }))
  )
  /** Pick an app to keep computer use out of. */
  ipcMain.handle('computer:deny-pick', async () => {
    const picked = await dialog.showOpenDialog({
      title: 'Keep computer use out of an app',
      buttonLabel: 'Keep out',
      defaultPath: '/Applications',
      properties: ['openFile'],
      filters: [{ name: 'Apps', extensions: ['app'] }]
    })
    const path = picked.canceled ? null : picked.filePaths[0]
    const found = path ? await appAtPath(path) : null
    if (found) denyApp(found)
    return computerStatus()
  })
  /** Pick an app and give it a standing answer: always allowed, or look only. */
  ipcMain.handle('computer:rule-pick', async (_e, level: AppLevel) => {
    const picked = await dialog.showOpenDialog({
      title:
        level === 'look'
          ? 'An app computer use may only look at'
          : 'An app computer use may always work in',
      buttonLabel: level === 'look' ? 'Look only' : 'Always allow',
      defaultPath: '/Applications',
      properties: ['openFile'],
      filters: [{ name: 'Apps', extensions: ['app'] }]
    })
    const path = picked.canceled ? null : picked.filePaths[0]
    const found = path ? await appAtPath(path) : null
    if (found) setAppRule(found, level === 'look' ? 'look' : 'allow')
    return computerStatus()
  })
  ipcMain.handle('computer:rule', (_e, app: AppRef, level: AppLevel | null) => {
    if (app && typeof app.id === 'string' && app.id)
      setAppRule(
        { id: app.id, name: String(app.name || app.id) },
        level === 'allow' || level === 'look' ? level : null
      )
    return computerStatus()
  })
  ipcMain.handle('computer:deny', (_e, app: AppRef) => {
    if (app && typeof app.id === 'string' && app.id)
      denyApp({ id: app.id, name: String(app.name || app.id) })
    return computerStatus()
  })
  ipcMain.handle('computer:undeny', (_e, id: string) => {
    undenyApp(String(id))
    return computerStatus()
  })
  ipcMain.handle('computer:set-speed', (_e, v: string) => {
    speedNow = parseSpeed(v)
    settingSet(SPEED_KEY, speedNow)
    return computerStatus()
  })
  ipcMain.handle('computer:set-overlay-color', (_e, v: string) => {
    colorNow = parseColor(v)
    settingSet(COLOR_KEY, colorNow)
    return computerStatus()
  })
  ipcMain.handle('computer:set-ring', (_e, on: boolean) => {
    ringNow = !!on
    settingSet(RING_KEY, on ? '1' : '0')
    return computerStatus()
  })
  ipcMain.handle('computer:set-glance', (_e, on: boolean) => {
    glanceNow = !!on
    settingSet(GLANCE_KEY, on ? '1' : '0')
    return computerStatus()
  })
  ipcMain.handle('computer:set-ask-apps', (_e, on: boolean) => {
    askAppsNow = !!on
    settingSet(ASK_APPS_KEY, on ? '1' : '0')
    return computerStatus()
  })
  ipcMain.handle('computer:request-keywatch', async () => {
    const bin = keywatchPath()
    if (bin)
      await new Promise<void>((r) => execFile(bin, ['request'], { timeout: 5000 }, () => r()))
    ensureKeyWatch()
    return computerStatus()
  })
  ipcMain.handle('computer:set-pause', async (_e, p: { secs?: number; alwaysAsk?: boolean }) => {
    await setPauseSettings({
      secs: typeof p?.secs === 'number' ? p.secs : undefined,
      alwaysAsk: typeof p?.alwaysAsk === 'boolean' ? p.alwaysAsk : undefined
    })
    return computerStatus()
  })
  ipcMain.handle('computer:set-steps', (_e, on: boolean) => {
    stepsNow = !!on
    settingSet(STEPS_KEY, on ? '1' : '0')
    return computerStatus()
  })
  ipcMain.handle('computer:set-focused', (_e, on: boolean) => {
    focusedNow = !!on
    settingSet(FOCUSED_KEY, on ? '1' : '0')
    return computerStatus()
  })
  ipcMain.handle('computer:set-enabled', (_e, on: boolean) => {
    setComputerUseOn(!!on)
    return computerStatus()
  })
  /** Ask macOS for a permission, which shows its own prompt the first time. */
  ipcMain.handle('computer:request', async (_e, which: 'screen' | 'accessibility') => {
    if (process.platform !== 'darwin') return computerStatus()
    if (which === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true)
    else {
      // Asking for a capture is what makes macOS list the app under Screen Recording.
      await desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } })
        .catch(() => [])
    }
    return computerStatus()
  })
  ipcMain.handle('computer:open-settings', (_e, which: 'screen' | 'accessibility') =>
    shell.openExternal(
      `x-apple.systempreferences:com.apple.preference.security?${
        which === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'
      }`
    )
  )
  ipcMain.handle('computer:stop', () => stopComputerUse())
  /**
   * "Check it works", from Settings: really look, and really ask the helper
   * whether it may act, rather than trusting what macOS says it has granted
   * (which can be out of date until the app restarts). Moves nothing.
   */
  ipcMain.handle('computer:check', async () => {
    const out = { see: false, act: false, via: '', size: '', error: '' }
    try {
      const s = await takeScreenshot('__check__')
      out.see = true
      out.via = lastVia
      out.size = `${s.shot.width}×${s.shot.height}`
    } catch (e) {
      out.error = (e as Error).message
    }
    lastShot.delete('__check__')
    const t = await cuse(['trusted'])
    out.act = t.out.trusted === true
    if (!out.act && !out.error)
      out.error =
        'Superagent may not move the pointer or type yet: System Settings → Privacy & Security → Accessibility.'
    return out
  })
  app.on('will-quit', () => {
    if (stopHeld) globalShortcut.unregister(COMPUTER_STOP_HOTKEY)
  })
}
