import {
  endHidSession,
  hidReady,
  registerSimInputPort,
  sendHid,
  siminputPath,
  stopAllHid
} from './sim-hid'
import { assignFromPool, madeByAgents, slotOf } from '../shared/sim-pool'
import { createdSims, stockNames } from './sim-created'
import { detachAllSimViews, isViewing, registerSimViewIpc } from './sim-view'
import { registerSimDeviceMenu, stopAllRecordings } from './sim-device-menu'
import { agentIsDriving } from './browser'
import { app, ipcMain, BrowserWindow, nativeImage, systemPreferences, shell } from 'electron'
import { execFile, spawn, ChildProcessWithoutNullStreams, ChildProcessByStdio } from 'child_process'
import type { Readable } from 'stream'
import { promisify } from 'util'
import { tmpdir } from 'os'
import { join } from 'path'
import { readFileSync, unlinkSync, existsSync, mkdirSync, statSync } from 'fs'
import { createHash } from 'crypto'
import { EventEmitter } from 'events'
import { SimOwners, type OwnerStore } from './sim-owners'
import { starting } from './sim-gate'
import { simulatorsToShutDown } from '../shared/sim-cleanup'
import { forgetWarm, warmSimulator } from './sim-warm'

const run = promisify(execFile)

/**
 * Every AppleScript here goes through System Events, and System Events can
 * wedge (seen on a real Mac: every call timing out). Without a timeout the
 * call — and whatever IPC is awaiting it, like "Open in Simulator" — waited
 * forever, so the button looked dead. Callers already ignore failures.
 */
const OSASCRIPT_TIMEOUT_MS = 8000
function osascript(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return run('osascript', args, { timeout: OSASCRIPT_TIMEOUT_MS })
}

/**
 * The simulator pane's main-process half: frames, gestures, and the Simulator
 * window itself.
 *
 * Reading the simulator's framebuffer directly would be the obvious way to get
 * a live picture, and every tool that does it through Apple's private
 * frameworks is broken on Xcode 26 — baguette and idb both mount the surface,
 * announce success, and then emit nothing. The README's maintainer note has
 * the measurements. So there are two honest sources instead:
 *
 *   - `sim:capture-*` prepares the Simulator's own window to be captured by the
 *     renderer, which is what the live view plays. Costs a Screen Recording
 *     grant, and gives the frame rate the device actually renders at.
 *   - `grabFrame` shells out to `simctl io screenshot`, which needs no
 *     permission at all and costs ~530ms a frame — a poor video and a perfectly
 *     good mirror of an app you are building. Frames are downscaled here (a
 *     290 KB JPEG per tick would cost more in IPC than in capture) and any
 *     input forces an immediate grab, so the picture reacts to a tap in about
 *     the time the tap takes.
 *
 * Gestures go through baguette either way (bundled with the app); see
 * `inputSession`.
 */

export interface SimDevice {
  udid: string
  name: string
  state: string
  runtime: string
}

interface Stream {
  udid: string
  name: string
  timer: ReturnType<typeof setTimeout> | null
  window: BrowserWindow
  busy: boolean
  stopped: boolean
  /** Bumped on input so a grab that is already in flight can be discarded. */
  generation: number
  /** Poll fast until this moment — set whenever the user touches the device. */
  activeUntil: number
  /** Digest of the last frame sent, so a still screen costs nothing. */
  lastHash: string
  /** Consecutive failures; the device is probably shutting down. */
  misses: number
}

const streams = new Map<string, Stream>()
/**
 * "Stay On Top" is a toggle we can set but not read, so it is clicked at most
 * once per attach — and, crucially, clicked back off when we let the window go.
 * Leaving it set meant every Simulator window floated over everything for the
 * rest of the session, long after the user had returned to the in-app mirror.
 */
let pinnedOnce = false

/**
 * Whether Apple's Simulator window is allowed on screen.
 *
 * It is not enough to stop *us* opening it: `xcodebuild` with a simulator
 * destination launches Simulator.app on its own, so building an app puts a
 * window on screen that the user never asked for — usually showing a different
 * device from the one in the pane. While the pane is mirroring we put it away
 * again.
 *
 * The user can still ask for it (the pane's "open in Apple's Simulator"), and
 * then this stands aside, for that device only and until they are back in the
 * pane: the ask ends when the device goes off or its pane is closed. It used to
 * be one switch for every device that nothing turned off again, so one click
 * let every window of every later build stay on screen until a restart.
 */
const windowAskedFor = new Set<string>()
const askedForWindow = (udid: string): boolean => windowAskedFor.has(udid.toUpperCase())
const windowAskOver = (udid: string): void => void windowAskedFor.delete(udid.toUpperCase())

/**
 * Off any real display — far enough that no window manager or multi-monitor
 * setup could ever consider it on-screen.
 */
const OFFSCREEN_X = -10_000
const OFFSCREEN_Y = -10_000

/** AppleScript string literal escaping for a name dropped into a `contains "…"`. */
export function escapeForAppleScript(name: string): string {
  return name.replace(/[\\"]/g, '\\$&')
}

/**
 * Which of Apple's Simulator windows a hide/restore call should touch — one
 * device's, or (only when the caller has no udid to resolve) every window
 * Simulator has open.
 *
 * Two or more conversations can each be driving their own device in the same
 * Simulator.app process (see `chatHoldingSimulator`) — a blanket
 * `repeat with w in windows` moves ALL of them, so hiding your own device's
 * window while its build runs used to yank every other conversation's window
 * off whatever screen position (or visibility) it had, with no way back for
 * them. Scoping by the window's name — the device name, same as the title
 * bar — is what `sim:open-app`'s own raise-the-right-window logic already
 * relies on for exactly this reason.
 */
async function simulatorWindows(udid: string | undefined): Promise<string> {
  const name = udid ? (await listDevices()).find((d) => d.udid === udid)?.name : undefined
  return name ? `windows whose name contains "${escapeForAppleScript(name)}"` : 'windows'
}

/**
 * The windows a hide may move: never one the user asked for. "iPhone 17" is also
 * in the title "iPhone 17 Pro", so those are left out by name. Null: none.
 */
async function windowsToHide(udid: string | undefined): Promise<string | null> {
  const target = await simulatorWindows(udid)
  if (!windowAskedFor.size) return target
  if (target === 'windows') return null
  const asked = (await listDevices()).filter((d) => askedForWindow(d.udid))
  return (
    target +
    asked.map((d) => ` and name does not contain "${escapeForAppleScript(d.name)}"`).join('')
  )
}

/**
 * Put Apple's Simulator out of sight — it is not what the user is watching.
 *
 * This used to be `set visible of process "Simulator" to false`: the
 * accessibility equivalent of Cmd+H, hiding the whole app. That stops macOS
 * compositing its windows at all — and the live mirror (native or
 * screenshot) reads straight off that composited surface, so a "hidden"
 * Simulator fed the pane a stale, frozen picture instead of the JPEG-a-tick
 * stream it usually gets. Every tap the agent computed from that picture
 * landed on wherever the UI used to be. Moving the window off-screen instead
 * keeps it composited — the same "behind ours or off-screen" case
 * `sim:list`'s own comment already relies on for the native stream — while
 * still keeping it out of the way.
 */
async function hideSimulatorApp(udid?: string): Promise<void> {
  if (udid && askedForWindow(udid)) return
  const target = await windowsToHide(udid)
  if (!target) return
  await osascript([
    '-e',
    `tell application "System Events" to if exists process "Simulator" then tell process "Simulator" to repeat with w in (${target})
       set position of w to {${OFFSCREEN_X}, ${OFFSCREEN_Y}}
     end repeat`
  ]).catch(() => {})
}

/** The user (or sim:open-app) asked to actually see it — bring it back from
 *  wherever hideSimulatorApp parked it. */
async function restoreSimulatorWindowPosition(udid?: string): Promise<void> {
  const target = await simulatorWindows(udid)
  await osascript([
    '-e',
    `tell application "System Events" to if exists process "Simulator" then tell process "Simulator" to repeat with w in (${target})
       set position of w to {100, 100}
     end repeat`
  ]).catch(() => {})
}

/**
 * Keep it out of sight for a moment: xcodebuild opens the window some seconds
 * after it starts, so one hide at the end of a tool call misses it.
 */
export function keepSimulatorHidden(udid?: string): void {
  void hideSimulatorApp(udid)
  for (const delay of [1500, 4000, 8000]) {
    setTimeout(() => {
      if (nativeStreams.size > 0 || streams.size > 0) {
        void hideSimulatorApp(udid)
      }
    }, delay)
  }
}

/** Which app is in front — the answer decides whether hiding would be rude. */
async function frontmostApp(): Promise<string> {
  try {
    const { stdout } = await run(
      'osascript',
      [
        '-e',
        'tell application "System Events" to get name of first process whose frontmost is true'
      ],
      { timeout: 4000 }
    )
    return stdout.trim()
  } catch {
    return ''
  }
}

/**
 * Put "Stay On Top" back the way we found it.
 *
 * macOS only enables an app's menus while it is frontmost, so the click cannot
 * land from the background — the item reads `enabled:false` and nothing
 * happens. Simulator therefore has to come forward for a moment, and
 * Superagent takes the focus straight back.
 */
async function unpinSimulator(): Promise<void> {
  if (!pinnedOnce) return
  pinnedOnce = false
  await osascript([
    '-e',
    `tell application "Simulator" to activate
     delay 0.35
     tell application "System Events" to tell process "Simulator"
       try
         set mi to menu item "Stay On Top" of menu 1 of menu bar item "Window" of menu bar 1
         set mark to value of attribute "AXMenuItemMarkChar" of mi
         if mark is not missing value and mark is not "" then click mi
       end try
     end tell`
  ]).catch(() => {})
  // You clicked a button in Superagent, so Superagent is where you should still
  // be — bringing Simulator forward was our doing, not yours.
  //
  // Unless nobody clicked anything. When an agent drives this, the person is in
  // some other app entirely and has no idea Superagent is involved, so showing
  // the window is the app jumping in front of them — the thing the focus guard
  // exists to prevent, done by the app to itself, where the activation policy
  // cannot intervene.
  if (agentIsDriving()) return
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed()) win.show()
}

/**
 * A long-lived `baguette input` per device. Spawning a process per gesture cost
 * 200-400ms before anything reached the device, which is most of why tapping
 * the mirror felt like poking something underwater. This session stays open and
 * takes newline-delimited JSON, so a tap is a write to a pipe.
 *
 * It only understands tap, swipe and key (press and text come back as "unknown
 * kind"), so those two still go through a one-shot command — they are not the
 * ones you fire in quick succession.
 */
interface InputSession {
  proc: ChildProcessWithoutNullStreams
  pending: ((res: { ok: boolean; error?: string }) => void)[]
}
const inputSessions = new Map<string, InputSession>()
const SESSION_KINDS = new Set(['tap', 'swipe', 'key'])

/**
 * Above this many un-acked gestures the pipe is backed up — baguette can't
 * drain as fast as gestures arrive (a slow runtime, or several conversations
 * driving one device at once). Left alone the queue grows to tens of seconds
 * and 30-second-old taps keep firing instead of the one you just made. Past
 * this, we throw the stale queue away and start a fresh session so the newest
 * gesture lands now — the only tap anyone is still waiting for.
 */
const INPUT_BACKLOG_LIMIT = 6

async function inputSession(udid: string): Promise<InputSession | null> {
  const existing = inputSessions.get(udid)
  if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
    if (existing.pending.length <= INPUT_BACKLOG_LIMIT) return existing
    // Backed up: drop it (its pending resolvers settle as 'session-ended') and
    // fall through to spawn a clean one, so the backlog does not keep growing.
    endInputSession(udid)
  }
  const bin = await findBaguette()
  if (!bin) return null
  const proc = spawn(bin, ['input', '--udid', udid], { stdio: ['pipe', 'pipe', 'pipe'] })
  const session: InputSession = { proc, pending: [] }
  let buf = ''
  proc.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString()
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('{')) continue
      const done = session.pending.shift()
      if (!done) continue
      try {
        done(JSON.parse(line) as { ok: boolean; error?: string })
      } catch {
        done({ ok: false, error: 'bad-ack' })
      }
    }
  })
  const die = (): void => {
    inputSessions.delete(udid)
    for (const p of session.pending.splice(0)) p({ ok: false, error: 'session-ended' })
  }
  proc.on('exit', die)
  proc.on('error', die)
  inputSessions.set(udid, session)
  return session
}

function endInputSession(udid: string): void {
  const s = inputSessions.get(udid)
  if (!s) return
  inputSessions.delete(udid)
  try {
    s.proc.stdin.end()
    s.proc.kill()
  } catch {
    /* already gone */
  }
}

/** Everything Superagent runs for one simulator, ended: before it is shut down. */
export function releaseSimulatorHelpers(udid: string): void {
  endInputSession(udid)
  endHidSession(udid)
  stopStream(udid)
}

export function stopAllSimInput(): void {
  for (const udid of [...inputSessions.keys()]) endInputSession(udid)
  stopAllHid()
  stopAllRecordings()
  detachAllSimViews()
  // Never leave Apple's Simulator pinned above every other window once we are
  // gone — we set that, so we take it back.
  void unpinSimulator()
}

function sendGesture(
  session: InputSession,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    // A gesture that never gets acked must not wedge the caller behind it — but
    // do NOT splice our resolver out of `pending` on timeout. baguette acks in
    // FIFO order; removing our slot would make its (merely late) ack pop the
    // NEXT gesture's resolver, desyncing every gesture after by one. Leave the
    // slot: the late ack consumes it as a harmless no-op (the Promise already
    // settled) and alignment holds. We just report it un-acked to the caller.
    const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 5000)
    const done = (res: { ok: boolean; error?: string }): void => {
      clearTimeout(timer)
      resolve(res)
    }
    session.pending.push(done)
    session.proc.stdin.write(JSON.stringify(payload) + '\n')
  })
}
/**
 * Where baguette is — decided once, since input needs it.
 *
 * The app ships its own copy: scripts/fetch-baguette.mjs pins an upstream
 * release and electron-builder puts it in Resources next to simfb, so nobody
 * has to `brew install` anything for tapping to work. The bundled one wins
 * because it is the version the gesture payloads were checked against; the
 * brew paths stay as the fallback for a build made without it (or a machine
 * the arm64 binary can't run on).
 */
let baguettePath: string | null | undefined

export function baguetteCandidates(
  packaged = app.isPackaged,
  resourcesPath = process.resourcesPath
): string[] {
  const bundled = packaged
    ? [join(resourcesPath, 'baguette')]
    : [join(__dirname, '../../native/baguette'), join(process.cwd(), 'native/baguette')]
  return [...bundled, '/opt/homebrew/bin/baguette', '/usr/local/bin/baguette']
}

async function findBaguette(): Promise<string | null> {
  if (baguettePath !== undefined) return baguettePath
  for (const p of baguetteCandidates()) {
    try {
      await run(p, ['--version'], { timeout: 4000 })
      baguettePath = p
      return p
    } catch {
      /* try the next one */
    }
  }
  baguettePath = null
  return null
}

/** The devices seen last, by name: the shell guard's answer to "iPhone 17". */
let lastDevices: SimDevice[] = []
export function knownDeviceNames(): Map<string, string> {
  return new Map(lastDevices.map((d) => [d.name.toLowerCase(), d.udid]))
}
export async function listDevices(): Promise<SimDevice[]> {
  const list = await listDevicesUncached()
  lastDevices = list
  // A device that was deleted has no owner. Only from a list that came back:
  // an empty one is far more likely simctl failing than every device gone.
  if (list.length) simOwners.keepOnly(list.map((d) => d.udid))
  return list
}
async function listDevicesUncached(): Promise<SimDevice[]> {
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
      timeout: 20_000,
      maxBuffer: 8 * 1024 * 1024
    })
    const parsed = JSON.parse(stdout) as { devices: Record<string, SimDevice[]> }
    const out: SimDevice[] = []
    for (const [runtime, list] of Object.entries(parsed.devices)) {
      const label = runtime.replace('com.apple.CoreSimulator.SimRuntime.', '').replace(/-/g, ' ')
      for (const d of list) out.push({ ...d, runtime: label })
    }
    // Booted first, then by name — the one you want is nearly always running.
    return out.sort((a, b) =>
      a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'Booted' ? -1 : 1
    )
  } catch {
    return []
  }
}

export async function bootDevice(udid: string): Promise<void> {
  await starting(udid, () => run('xcrun', ['simctl', 'boot', udid], { timeout: 90_000 })).catch((e) => {
    // Already booted is success, not failure.
    if (!/current state: Booted/i.test(String(e))) throw e
  })
  await run('xcrun', ['simctl', 'bootstatus', udid, '-b'], { timeout: 120_000 }).catch(() => {})
}

/**
 * Pixels → points. baguette's gestures are in POINTS (a tap at pixel
 * coordinates lands off-screen and silently does nothing — measured), and
 * neither simctl nor baguette will tell us the scale, so derive it: take the
 * first scale that divides both dimensions evenly and leaves a plausible screen.
 * iPhone 16 → 1179x2556 / 3 = 393x852; SE → 750x1334 / 2 = 375x667; iPads are
 * 2x, so try 2 first for those.
 */
function toPoints(
  pxW: number,
  pxH: number,
  name: string
): { width: number; height: number; scale: number } {
  const order = /ipad/i.test(name) ? [2, 3] : [3, 2]
  for (const scale of order) {
    if (pxW % scale === 0 && pxH % scale === 0) {
      const width = pxW / scale
      if (width >= 300 && width <= 1400) return { width, height: pxH / scale, scale }
    }
  }
  return { width: pxW, height: pxH, scale: 1 }
}

/** One frame, downscaled, as a data URL — or null if the device isn't ready. */
async function grabFrame(
  udid: string,
  name = '',
  maxW = 0
): Promise<{ url: string; width: number; height: number; hash: string } | null> {
  const file = join(tmpdir(), `sa-sim-${udid.slice(0, 8)}.jpg`)
  try {
    await run(
      'xcrun',
      ['simctl', 'io', udid, 'screenshot', '--type=jpeg', ...(await litDisplayArgs(udid)), file],
      {
        timeout: 15_000
      }
    )
    const img = nativeImage.createFromBuffer(readFileSync(file))
    if (img.isEmpty()) return null
    const { width: pxW, height: pxH } = img.getSize()
    // Half-size is plenty for a pane and a quarter of the pixels.
    const small = img.resize({
      width: maxW || Math.max(320, Math.round(pxW / 2)),
      quality: 'good'
    })
    // JPEG, not toDataURL(): that returns PNG, which for a phone screenshot is
    // ~600 KB — encoded on the main thread and pushed over IPC twice a second.
    // The same frame as JPEG is around a tenth of that and encodes far faster.
    const buf = small.toJPEG(72)
    const pt = toPoints(pxW, pxH, name)
    return {
      url: `data:image/jpeg;base64,${buf.toString('base64')}`,
      width: pt.width,
      height: pt.height,
      hash: createHash('md5').update(buf).digest('hex')
    }
  } catch {
    return null
  } finally {
    try {
      unlinkSync(file)
    } catch {
      /* it may never have been written */
    }
  }
}

/**
 * Poll the device for frames. Self-scheduling rather than a fixed interval so
 * the rate can follow what the user is doing: quick while they are touching the
 * screen, lazy when they are only watching. A grab takes ~600ms, so this is the
 * ceiling either way — the point is not to spend it when nothing is happening.
 */
const FAST_MS = 250
const IDLE_MS = 900
const ACTIVE_WINDOW_MS = 4000

/**
 * The native framebuffer stream.
 *
 * `native/simfb` reads the device's IOSurface straight out of CoreSimulator —
 * the same surface Simulator.app draws — and writes JPEG frames on a damage
 * callback. That is roughly 20fps while something is moving against the
 * screenshot mirror's hard ~2fps ceiling, it needs no Screen Recording grant,
 * and it doesn't care whether Simulator.app is running.
 *
 * It leans on private API, so treat it as best-effort: if the helper is
 * missing, won't start, or dies, `startStream` falls back to the mirror.
 */
const nativeStreams = new Map<string, ChildProcessByStdio<null, Readable, Readable>>()

/**
 * Windows whose page we are already watching.
 *
 * A stream normally ends when the pane unmounts and the renderer sends
 * sim:stream-stop. A reload never gets to do that — React cleanup does not run
 * on a page that is being replaced — so the helper carried on decoding for a
 * pane that no longer existed, and the next page started a second one beside
 * it. Streams belong to the page that asked for them; when it goes, they go.
 */
const watched = new WeakSet<BrowserWindow>()

/**
 * The device the pane is showing.
 *
 * The agent's tools used to say `booted`, which with more than one simulator
 * running resolves to whichever simctl picks — so an app could be installed
 * and launched on a device the user was not watching, while the pane sat
 * showing an unrelated one. Whatever the pane is mirroring is what "the
 * simulator" means to the person asking.
 */
let currentUdid: string | null = null

/** The udid to aim simctl at, or 'booted' when we genuinely do not know. */
/** Who owns which device, kept across restarts and reboots (sim-owners.ts). */
export const simOwners = new SimOwners()

/**
 * Load the saved owners at startup, and take the window's own record of which
 * device each conversation's pane showed (`cove.simDevice:<project>:<chat>`) for
 * the devices nobody owns yet, so a restart does not hand them to someone else.
 */
export function attachSimOwners(
  store: OwnerStore,
  chatExists: (chatId: string) => boolean,
  paneClaims: Map<string, string>
): void {
  simOwners.attach(store, chatExists)
  for (const [key, udid] of paneClaims) {
    const chatId = key.split(':')[2]
    if (chatId && udid && chatExists(chatId) && !simOwners.ownerOf(udid))
      simOwners.claim(chatId, udid)
  }
}

/** The device this conversation drives: what its pane shows, else what it owns. */
export function simForChat(chatId: string): string | null {
  return mineOf(chatId) ?? null
}

function mineOf(chatId: string): string | undefined {
  return simByChat.get(chatId) ?? simOwners.latestOf(chatId) ?? undefined
}

/** Another conversation's, by pane or by ownership. */
function heldByOther(udid: string, chatId: string | null | undefined): boolean {
  const owner = simOwners.ownerOf(udid)
  if (owner && owner !== chatId) return true
  for (const [other, id] of simByChat) if (id === udid && other !== chatId) return true
  return false
}

export function simTarget(chatId?: string | null): string {
  // A conversation that has opened a simulator drives THAT one, whatever else
  // is booted. Without this the target was global: one booted device was
  // everyone's, and two booted devices was an error for everyone — so a second
  // conversation could not use a second simulator, and two conversations
  // sharing one installed over each other without either knowing.
  //
  // simByChat was already kept for phone mirroring; it just was not consulted
  // here.
  if (chatId) {
    const mine = mineOf(chatId)
    if (mine) return mine
    // The device on screen may be another conversation's; never aim there.
    if (currentUdid && heldByOther(currentUdid, chatId)) return 'booted'
  }
  return currentUdid ?? 'booted'
}

/**
 * The conversation already driving this device, if it is not the one asking.
 *
 * Two agents on one simulator is not forbidden — sometimes it is what you want —
 * but it should be said out loud rather than discovered when your app is
 * replaced by someone else's build.
 */
export function chatHoldingSimulator(udid: string, exceptChatId?: string | null): string | null {
  const owner = simOwners.ownerOf(udid)
  if (owner && owner !== exceptChatId) return owner
  for (const [chatId, id] of simByChat) {
    if (id === udid && chatId !== exceptChatId) return chatId
  }
  return null
}

/** Every conversation using this device: its owner and any other whose pane shows it (shared). */
export function chatsOnSimulator(udid: string): string[] {
  const out = new Set<string>()
  const owner = simOwners.ownerOf(udid)
  if (owner) out.add(owner)
  for (const [chatId, id] of simByChat) if (id === udid) out.add(chatId)
  return [...out]
}

/** Every device a conversation currently has, for listing and for cleanup. */
export function simulatorsByChat(): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  for (const [udid, o] of simOwners.entries()) {
    const latest = simOwners.latestOf(o.chatId)
    if (latest === udid) out.set(o.chatId, udid)
  }
  for (const [chatId, udid] of simByChat) out.set(chatId, udid)
  return out
}

/** True while frames for this device are going to the pane — they can see it. */
export function isMirroring(udid: string): boolean {
  return nativeStreams.has(udid) || streams.has(udid) || isViewing(udid)
}

/**
 * Which conversation has a simulator on screen, so a phone can mirror it the
 * way it mirrors the browser. The window keeps this in localStorage per chat,
 * which main cannot read, so the agent's own open events are recorded here too.
 */
const simByChat = new Map<string, string>()
export const simBus = new EventEmitter()

/** The order conversations took their device in: the earlier one keeps it. */
const simClaim = new Map<string, number>()
let claimSeq = 0
/** Conversations told, on purpose, to drive a device another one has. */
const simShared = new Set<string>()

/** This conversation was asked to share whatever device it is on. */
export function allowSharedSimulator(chatId: string | null | undefined): void {
  if (chatId) simShared.add(chatId)
}

/**
 * A conversation's shell used this device (a UDID in a command the guard let
 * through). A free device becomes its own, so a conversation that only ever
 * drives simulators from its scripts is known to own one.
 */
export function noteSimulatorUsed(chatId: string, udid: string): void {
  if (!lastDevices.some((d) => d.udid.toUpperCase() === udid.toUpperCase())) return
  simOwners.claim(chatId, udid)
}

/** This conversation uses its simulator now (a sim tool, a script that may drive it): it stays its own. */
export function touchSimulator(chatId: string | null | undefined): void {
  const udid = chatId ? simOwners.latestOf(chatId) : null
  const at = simOwners.entries().find(([u]) => u === udid)?.[1].at ?? 0
  // Written to disk, so not at every tap.
  if (chatId && udid && Date.now() - at > 20_000) simOwners.claim(chatId, udid)
}

/**
 * Another conversation that had this device before this one did. A pane can
 * put a second conversation on a device that is already taken (it shows
 * whatever is booted); the one that was there first is the one that keeps it.
 */
export function chatAheadOnSimulator(
  udid: string,
  chatId: string | null | undefined
): string | null {
  if (chatId && simShared.has(chatId)) return null
  // An owner was there first by definition: a claim only lands on a free device.
  const owner = simOwners.ownerOf(udid)
  if (owner && owner !== chatId) return owner
  if (owner === chatId) return null
  const mine = chatId ? (simClaim.get(chatId) ?? Infinity) : Infinity
  for (const [other, id] of simByChat) {
    if (id === udid && other !== chatId && (simClaim.get(other) ?? 0) < mine) return other
  }
  return null
}

export interface SimDevice {
  name: string
  udid: string
  state: string
  /** e.g. com.apple.CoreSimulator.SimRuntime.iOS-26-0 */
  runtime: string
  deviceTypeIdentifier?: string
}

export type SimChoice =
  /** `guessedOver`: several were free and this one was picked; the others. */
  | { use: SimDevice; insteadOf?: SimDevice; guessedOver?: SimDevice[] }
  | { create: { name: string; deviceType: string; runtime: string }; insteadOf: SimDevice }
  /** The pool's device of that kind is another agent's: wait for it (never a second one). */
  | { busy: SimDevice }
  /** Several are booted and free, and nothing says which this one wants. */
  | { ambiguous: SimDevice[] }
  | null

/** Whether a device is an iPad or an iPhone (or something else). */
export function simFamily(d: SimDevice): 'iphone' | 'ipad' | 'other' {
  const id = `${d.deviceTypeIdentifier ?? ''} ${d.name}`
  return /ipad/i.test(id) ? 'ipad' : /iphone/i.test(id) ? 'iphone' : 'other'
}

/**
 * The device a conversation should drive, so that two conversations never
 * install over each other: its own if it has one, else a booted device nobody
 * has, else a second device of the same model as the one that is taken — an
 * existing one, or one to be created. Null when nothing is booted and there is
 * nothing to go by, which is for the agent to decide.
 */
export function chooseSimulator(
  chatId: string | null | undefined,
  devices: SimDevice[],
  opts: { like?: string; family?: 'iphone' | 'ipad' } = {}
): SimChoice {
  const taken = new Set<string>()
  for (const [other, id] of simByChat) if (other !== chatId) taken.add(id)
  for (const id of simOwners.takenBy(chatId)) taken.add(id)
  for (const d of devices) if (taken.has(d.udid.toUpperCase())) taken.add(d.udid)
  const mine = chatId ? mineOf(chatId) : undefined
  const own = mine ? devices.find((d) => d.udid === mine) : undefined
  if (own && !opts.like && !chatAheadOnSimulator(own.udid, chatId)) return { use: own }

  const asked = opts.like ? devices.find((d) => d.udid === opts.like) : undefined
  if (asked && !taken.has(asked.udid)) return { use: asked }
  if (!asked) {
    const free = devices.filter((d) => d.state === 'Booted' && !taken.has(d.udid))
    const booted = devices.filter((d) => d.state === 'Booted')
    const shown = free.find((d) => d.udid === currentUdid)
    if (shown) return { use: shown }
    const models = new Set(booted.map((d) => d.deviceTypeIdentifier ?? d.udid))
    if (models.size === 1 && free.length) return { use: free[0] }
    // More than one model is running and nothing says which this conversation
    // wants. Stopping to ask was a dead end agents hit over and over; pick the
    // likely one (the app's own kind of device, else an iPhone) and say so, so
    // the agent can move to another with sim_boot.
    if (models.size > 1 && !own && free.length) {
      const want = opts.family ?? 'iphone'
      const pick =
        free.find((d) => simFamily(d) === want) ??
        free.find((d) => simFamily(d) === 'iphone') ??
        free[0]
      return { use: pick, guessedOver: free.filter((d) => d !== pick) }
    }
  }
  // The one running is someone else's: the pool's device of the same kind (sim-pool.ts), never a new
  // numbered copy while one exists; the pool's own is created once when that kind is missing.
  const ref = asked ?? own ?? devices.find((d) => d.state === 'Booted' && taken.has(d.udid))
  if (!ref) return null
  const slot = slotOf(ref) ?? 'iphone'
  const pick = assignFromPool(
    devices,
    (x) => madeByAgents(x, createdSims(), stockNames()),
    taken,
    slot,
    mine
  )
  if ('use' in pick) {
    const dev = devices.find((d) => d.udid === pick.use.udid) ?? (pick.use as SimDevice)
    return dev.udid === ref.udid ? { use: dev } : { use: dev, insteadOf: ref }
  }
  if ('busy' in pick) return { busy: devices.find((d) => d.udid === pick.busy.udid) ?? ref }
  if (!ref.deviceTypeIdentifier) return null
  return {
    create: { name: pick.create.name, deviceType: ref.deviceTypeIdentifier, runtime: ref.runtime },
    insteadOf: ref
  }
}

export function noteSimulatorOpen(chatId: string | null | undefined, udid: string): void {
  if (!chatId) return
  // Opening it makes it this conversation's for good, if nobody owns it.
  simOwners.claim(chatId, udid)
  if (simByChat.get(chatId) === udid) return
  simClaim.set(chatId, ++claimSeq)
  simByChat.set(chatId, udid)
  simBus.emit('changed', { chatId, udid, open: true })
}

export function noteSimulatorClosed(udid: string): void {
  windowAskOver(udid)
  for (const [chatId, id] of simByChat) {
    if (id !== udid) continue
    simByChat.delete(chatId)
    simClaim.delete(chatId)
    simShared.delete(chatId)
    simBus.emit('changed', { chatId, udid, open: false })
  }
}

/**
 * The window closed a chat's simulator pane. By chat, not by udid — the same
 * device may be on screen in another conversation, whose mirror must survive.
 */
/**
 * Let go of a device's claims (its owner record, any pane record), so no clean-up counts it as in use
 * any more. Called for finished, closed and long-idle conversations (sim-cleanup.ts).
 */
export function releaseSimulatorClaims(udid: string): void {
  const key = udid.toUpperCase()
  simOwners.forgetDevice(key)
  for (const [chatId, id] of [...simByChat]) {
    if (id.toUpperCase() !== key) continue
    simByChat.delete(chatId)
    simClaim.delete(chatId)
    simShared.delete(chatId)
    simBus.emit('changed', { chatId, udid: id, open: false })
  }
  released(key)
}
/** The line for simulators (sim-handoff.ts) gives a released one to whoever is next, before anyone else asks. */
let released: (udid: string) => void = () => undefined
export function onSimulatorReleased(fn: (udid: string) => void): void {
  released = fn
}

export function noteSimulatorClosedForChat(chatId: string): void {
  const udid = simByChat.get(chatId)
  if (!udid) return
  windowAskOver(udid)
  simByChat.delete(chatId)
  simClaim.delete(chatId)
  simShared.delete(chatId)
  simBus.emit('changed', { chatId, udid, open: false })
}

export function openSimulators(): { chatId: string; udid: string }[] {
  return [...simByChat].map(([chatId, udid]) => ({ chatId, udid }))
}

/** A readable name for the mirror's title, best effort. */
export async function deviceLabel(udid: string): Promise<string> {
  try {
    const all = await listDevices()
    const d = all.find((x) => x.udid === udid)
    if (!d) return 'Simulator'
    const runtime = d.runtime
      .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '')
      .replace(/-/g, ' ')
    return runtime ? `${d.name} · ${runtime}` : d.name
  } catch {
    return 'Simulator'
  }
}

/** One still of a device, as a data URL. The phone polls this for its mirror. */
/**
 * The phone shows this mirror in a column no wider than a thumb, so a native
 * ~1200px screenshot is thrown away on arrival — and it is the whole cost.
 * simctl's raw JPEG is full device resolution and often near a megabyte; sent
 * once a second to a moving screen that was ~40 MB a minute across the relay,
 * enough to blow a day's budget in half an hour. Resize to a mirror-sized
 * width and recompress under a small cap before it leaves the Mac.
 */
const SIM_MIRROR_WIDTH = 540
const SIM_MIRROR_BYTES = 120_000

export async function simStill(udid: string): Promise<string | null> {
  const file = join(tmpdir(), `sa-sim-companion-${udid.slice(0, 8)}.jpg`)
  try {
    await run(
      'xcrun',
      ['simctl', 'io', udid, 'screenshot', '--type=jpeg', ...(await litDisplayArgs(udid)), file],
      {
        timeout: 15_000
      }
    )
    let img = nativeImage.createFromPath(file)
    if (img.isEmpty()) return `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`
    if (img.getSize().width > SIM_MIRROR_WIDTH) img = img.resize({ width: SIM_MIRROR_WIDTH })
    let quality = 68
    let jpeg = img.toJPEG(quality)
    while (jpeg.length > SIM_MIRROR_BYTES && quality > 30) {
      quality -= 12
      jpeg = img.toJPEG(quality)
    }
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  } catch {
    return null
  } finally {
    try {
      unlinkSync(file)
    } catch {
      /* the still is disposable */
    }
  }
}

/**
 * Whether a navigation replaces the page the pane lives on.
 *
 * Only a real main-frame load does. Same-document navigation keeps the
 * renderer and its pane exactly where they are, and a subframe is some other
 * page entirely — stopping on either would blank a simulator nobody asked to
 * close.
 */
export function navigationReplacesPage(details: {
  isMainFrame: boolean
  isSameDocument: boolean
}): boolean {
  return details.isMainFrame && !details.isSameDocument
}

function watchWindow(window: BrowserWindow): void {
  if (watched.has(window)) return
  watched.add(window)
  const wc = window.webContents
  wc.on('did-start-navigation', (details) => {
    if (navigationReplacesPage(details)) stopAllSimStreams()
  })
  // A renderer that crashed cannot send anything at all.
  wc.on('render-process-gone', () => stopAllSimStreams())
  wc.on('destroyed', () => stopAllSimStreams())
}

function simfbPath(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'simfb')]
    : [join(__dirname, '../../native/simfb'), join(process.cwd(), 'native/simfb')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

// --- Folding a foldable (iPhone Duo) -------------------------------------------
//
// native/simfold.c sends the hinge event Device Hub's slider sends, from inside
// the simulator (see that file). It is a simulator binary, so it is shipped as
// source and compiled once against the user's own Xcode — a prebuilt one inside
// a notarized Mac app is a risk, and anyone with a simulator has the compiler.

function simfoldSource(): string | null {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'simfold.c')]
    : [join(__dirname, '../../native/simfold.c'), join(process.cwd(), 'native/simfold.c')]
  for (const p of candidates) if (existsSync(p)) return p
  return null
}

let simfoldBuilt: Promise<string> | null = null
function ensureSimfold(): Promise<string> {
  if (simfoldBuilt) return simfoldBuilt
  simfoldBuilt = (async () => {
    const src = simfoldSource()
    if (!src) throw new Error('The fold helper is missing from this build.')
    const dir = join(app.getPath('userData'), 'tools')
    mkdirSync(dir, { recursive: true })
    // Rebuilt when the source changes (an app update).
    const out = join(dir, `simfold-${Math.round(statSync(src).mtimeMs)}`)
    if (existsSync(out)) return out
    await run(
      'xcrun',
      [
        '--sdk',
        'iphonesimulator',
        'clang',
        '-O2',
        '-arch',
        'arm64',
        '-arch',
        'x86_64',
        '-mios-simulator-version-min=15.0',
        '-framework',
        'CoreFoundation',
        '-o',
        out,
        src
      ],
      { timeout: 120_000 }
    )
    return out
  })()
  // A failed build is not remembered: Xcode may be installed a minute later.
  simfoldBuilt.catch(() => (simfoldBuilt = null))
  return simfoldBuilt
}

/** The screens a booted device has, and which is lit. One entry for an ordinary phone. */
export async function simulatorScreens(
  udid: string
): Promise<{ width: number; height: number; lit: boolean }[]> {
  const bin = simfbPath()
  if (!bin) return []
  try {
    const { stdout } = await run(bin, ['--probe', '--udid', udid], { timeout: 10_000 })
    return JSON.parse(stdout) as { width: number; height: number; lit: boolean }[]
  } catch {
    return []
  }
}

/** 'open' | 'folded' | 'half' | a number of degrees → the hinge angle, or null. */
export function postureAngle(posture: string | number): number | null {
  if (typeof posture === 'number') return posture >= 0 && posture <= 180 ? posture : null
  const p = posture.trim().toLowerCase()
  if (p === 'open' || p === 'unfolded' || p === 'unfold' || p === 'flat') return 180
  if (p === 'folded' || p === 'fold' || p === 'closed' || p === 'close') return 0
  if (p === 'half' || p === 'half-open' || p === 'tabletop' || p === 'tent') return 90
  const n = Number(p)
  return p !== '' && Number.isFinite(n) && n >= 0 && n <= 180 ? n : null
}

/**
 * Fold or unfold a foldable simulator: 0 folded, 90 half-open, 180 open. The
 * pane follows by itself (simfb notices the lit screen change).
 */
export async function foldSimulator(
  udid: string,
  angle: number
): Promise<
  { ok: true; angle: number; screens: number; lit: string | null } | { ok: false; error: string }
> {
  if (!(angle >= 0 && angle <= 180)) return { ok: false, error: 'The angle must be 0 to 180.' }
  const before = await simulatorScreens(udid)
  if (before.length < 2)
    return { ok: false, error: 'This simulator has one screen: there is nothing to fold.' }
  // Through dtuhidd first (siminput), the way Device Hub's own hinge slider
  // does it: nothing compiled for the simulator, nothing spawned inside it.
  // The spawned helper below failed from the installed app on an iPhone Duo
  // ("Process spawn via launchd failed … Invalid or missing Program") while
  // the very same command worked from a terminal; this path does not spawn.
  const viaHid = await sendHid(udid, { type: 'hinge', angle })
  if (!viaHid?.ok) {
    if (viaHid) console.log(`[fold] dtuhidd refused (${viaHid.error}); trying the helper`)
    const res = await foldWithHelper(udid, angle)
    if (!res.ok) return res
  }
  // The screens swap a moment after the hinge moves.
  let after = before
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 300))
    after = await simulatorScreens(udid)
    const was = before.findIndex((s) => s.lit)
    const now = after.findIndex((s) => s.lit)
    if (now >= 0 && (now !== was || i >= 4)) break
  }
  const lit = after.find((s) => s.lit)
  displayArgCache.delete(udid)
  return {
    ok: true,
    angle,
    screens: after.length,
    lit: lit ? `${lit.width}×${lit.height}` : null
  }
}

/** The older way: a simulator binary built on first use, spawned inside the device. */
async function foldWithHelper(
  udid: string,
  angle: number
): Promise<{ ok: true } | { ok: false; error: string }> {
  let bin: string
  try {
    bin = await ensureSimfold()
  } catch (e) {
    return {
      ok: false,
      error:
        'Could not build the fold helper (it needs Xcode with the iOS Simulator SDK): ' +
        String((e as { stderr?: string }).stderr || (e as Error).message)
          .trim()
          .slice(0, 300)
    }
  }
  try {
    await run('xcrun', ['simctl', 'spawn', udid, bin, String(angle)], { timeout: 30_000 })
  } catch (e) {
    return {
      ok: false,
      error: String((e as { stderr?: string }).stderr || (e as Error).message)
        .trim()
        .slice(0, 300)
    }
  }
  return { ok: true }
}

/**
 * `--display <uuid>` for simctl's screenshot on a device with more than one
 * screen (iPhone Duo): the lit one. simctl's default is the first screen,
 * which on a folded Duo is the switched-off inner one — a black picture that
 * the agent then tried to tap. Nothing for a one-screen device, or when it
 * cannot tell.
 */
const displayArgCache = new Map<string, { at: number; args: string[] }>()
export async function litDisplayArgs(udid: string): Promise<string[]> {
  if (!/^[0-9A-F-]{36}$/i.test(udid)) return []
  const hit = displayArgCache.get(udid)
  if (hit && Date.now() - hit.at < 2000) return hit.args
  const done = (args: string[]): string[] => {
    displayArgCache.set(udid, { at: Date.now(), args })
    return args
  }
  try {
    const { stdout } = await run('xcrun', ['simctl', 'io', udid, 'enumerate'], { timeout: 10_000 })
    const screens = parseScreens(stdout)
    if (screens.length < 2) return done([])
    const bin = simfbPath()
    if (!bin) return done([])
    const probe = await run(bin, ['--probe', '--udid', udid], { timeout: 10_000 })
    const lit = (
      JSON.parse(probe.stdout) as { width: number; height: number; lit: boolean }[]
    ).find((d) => d.lit)
    const match = lit && screens.find((d) => d.width === lit.width && d.height === lit.height)
    return done(match ? ['--display', match.uuid] : [])
  } catch {
    return done([])
  }
}

/** The screens in `simctl io <udid> enumerate`: display ports that carry a framebuffer. */
export function parseScreens(out: string): { uuid: string; width: number; height: number }[] {
  return out
    .split(/\n(?=Port:)/)
    .filter((b) => /Class: Display/.test(b) && /IOSurface port:/.test(b))
    .flatMap((b) => {
      const uuid = /UUID: ([0-9A-F-]{36})/i.exec(b)?.[1]
      const w = /IOSurface port:[\s\S]*?width\s*=\s*(\d+)/.exec(b)?.[1]
      const h = /IOSurface port:[\s\S]*?height\s*=\s*(\d+)/.exec(b)?.[1]
      return uuid && w && h ? [{ uuid, width: Number(w), height: Number(h) }] : []
    })
}

/**
 * Which way the device is turned, worked out rather than remembered.
 *
 * The framebuffer is portrait-shaped whatever the device is doing, and the
 * pane only knew what its own rotate button last asked for — so a device
 * turned by the agent or by an app (the unfolded iPhone Duo runs landscape)
 * arrived lying on its side. simctl's screenshot is always upright; the raw
 * frame (baguette's) is not. Upright-shaped: portrait. Otherwise the raw
 * frame turned whichever way matches the upright picture better.
 */
export async function detectOrientation(
  udid: string
): Promise<'portrait' | 'left' | 'right' | null> {
  const bin = await findBaguette()
  if (!bin) return null
  const upFile = join(tmpdir(), `sa-up-${udid.slice(0, 8)}.png`)
  const rawFile = join(tmpdir(), `sa-raw-${udid.slice(0, 8)}.jpg`)
  try {
    await Promise.all([
      run(
        'xcrun',
        ['simctl', 'io', udid, 'screenshot', '--type=png', ...(await litDisplayArgs(udid)), upFile],
        { timeout: 15_000 }
      ),
      run(bin, ['screenshot', '--udid', udid, '--scale', '8', '-o', rawFile], { timeout: 15_000 })
    ])
    const up = nativeImage.createFromPath(upFile)
    const raw = nativeImage.createFromPath(rawFile)
    if (up.isEmpty() || raw.isEmpty()) return null
    const u = up.getSize()
    if (u.height >= u.width) return 'portrait'
    return orientationFrom(
      grey(raw.resize({ width: 24, height: 34 }).toBitmap(), 24, 34),
      grey(up.resize({ width: 34, height: 24 }).toBitmap(), 34, 24)
    )
  } catch {
    return null
  }
}

/** BGRA → one grey value per pixel. */
function grey(bgra: Buffer, w: number, h: number): number[] {
  const out: number[] = []
  for (let i = 0; i < w * h; i++) out.push((bgra[i * 4] + bgra[i * 4 + 1] + bgra[i * 4 + 2]) / 3)
  return out
}

/**
 * `raw` is w × h (portrait, 24 × 34), `up` is h × w (landscape). 'left' is the
 * pane drawing the frame turned 90° clockwise; 'right', anticlockwise.
 */
export function orientationFrom(raw: number[], up: number[], w = 24, h = 34): 'left' | 'right' {
  let cw = 0
  let ccw = 0
  for (let y = 0; y < w; y++)
    for (let x = 0; x < h; x++) {
      const target = up[y * h + x]
      // Turned clockwise, (x, y) of the result comes from raw (y, h-1-x).
      cw += Math.abs(target - raw[(h - 1 - x) * w + y])
      // Anticlockwise, from raw (w-1-y, x).
      ccw += Math.abs(target - raw[x * w + (w - 1 - y)])
    }
  return cw <= ccw ? 'left' : 'right'
}

/**
 * Xcode's Device Hub, when there is no Simulator app (Xcode 27 on). Several
 * Xcodes can each carry one; the newest wins. Null where Simulator.app exists.
 */
export async function deviceHubPath(): Promise<string | null> {
  try {
    await run('open', ['-Ra', 'Simulator'], { timeout: 5000 })
    return null
  } catch {
    // no Simulator app: look for Device Hub
  }
  try {
    const { stdout } = await run(
      'mdfind',
      ["kMDItemCFBundleIdentifier == 'com.apple.dt.Devices'"],
      { timeout: 10_000 }
    )
    const hubs = stdout.split('\n').filter((p) => p.endsWith('.app') && existsSync(p))
    if (!hubs.length) return null
    const version = (hub: string): number[] => {
      const xcode = hub.replace(/\/Contents\/Applications\/[^/]+\.app$/, '')
      try {
        const plist = readFileSync(join(xcode, 'Contents', 'Info.plist'), 'utf8')
        const v =
          /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(plist)?.[1] ?? '0'
        return v.split('.').map(Number)
      } catch {
        return [0]
      }
    }
    return hubs.sort((a, b) => {
      const va = version(a)
      const vb = version(b)
      for (let i = 0; i < Math.max(va.length, vb.length); i++)
        if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0)
      return 0
    })[0]
  } catch {
    return null
  }
}

/** simfb's exit code when a multi-screen device changed which screen is lit. */
const SCREEN_SWITCHED = 4

/** @returns true if the native stream took over; false to use the mirror. */
function startNativeStream(window: BrowserWindow, udid: string, name: string): boolean {
  const bin = simfbPath()
  if (!bin) return false
  watchWindow(window)
  // Flipping modes quickly used to leave a helper per flip, all decoding the
  // same device — only ever one stream of either kind per device.
  stopNativeStream(udid)
  stopStream(udid)
  let proc: ChildProcessByStdio<null, Readable, Readable>
  try {
    proc = spawn(bin, ['--udid', udid, '--scale', '0.5', '--quality', '0.6', '--fps', '30'], {
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch {
    return false
  }

  let buf = Buffer.alloc(0)
  let header: { width: number; height: number } | null = null
  let sawFrame = false

  proc.stdout.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    if (!header) {
      const nl = buf.indexOf(0x0a)
      if (nl < 0) return
      try {
        header = JSON.parse(buf.subarray(0, nl).toString()) as { width: number; height: number }
      } catch {
        return
      }
      buf = buf.subarray(nl + 1)
    }
    // 4-byte big-endian length, then that many JPEG bytes.
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0)
      if (buf.length < 4 + n) break
      const jpeg = buf.subarray(4, 4 + n)
      buf = buf.subarray(4 + n)
      if (window.isDestroyed()) return
      sawFrame = true
      const pt = toPoints(header!.width, header!.height, name)
      window.webContents.send(`sim:frame:${udid}`, {
        url: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
        width: pt.width,
        height: pt.height
      })
    }
  })

  let stderr = ''
  proc.stderr.on('data', (c: Buffer) => {
    stderr += c.toString()
  })

  const done = (code?: number | null): void => {
    const deliberate = nativeStreams.get(udid) !== proc
    nativeStreams.delete(udid)
    if (deliberate || window.isDestroyed()) return
    // A foldable folded or unfolded: the screen being shown went dark and the
    // other lit up (simfb exits 4). Start again — it picks the lit one, and
    // the new frame size tells the pane how to map taps.
    if (code === SCREEN_SWITCHED) {
      startNativeStream(window, udid, name)
      return
    }
    if (sawFrame) {
      // It was working and stopped — almost always the device shutting down.
      // Say so rather than leaving a frozen picture on screen.
      window.webContents.send(`sim:gone:${udid}`)
      noteSimulatorClosed(udid)
      return
    }
    // Never produced a frame — the private API probably moved. Say why once,
    // then fall back so the pane still shows something.
    console.error('[simfb] no frames:', stderr.trim() || 'exited silently')
    if (!streams.has(udid)) startStream(window, udid, 2, name)
  }
  proc.on('exit', (code) => done(code))
  proc.on('error', () => done())

  nativeStreams.set(udid, proc)
  return true
}

function stopNativeStream(udid: string): void {
  const p = nativeStreams.get(udid)
  if (!p) return
  nativeStreams.delete(udid)
  try {
    p.kill()
  } catch {
    /* already gone */
  }
}

export function stopAllNativeStreams(): void {
  for (const udid of [...nativeStreams.keys()]) stopNativeStream(udid)
}

function startStream(window: BrowserWindow, udid: string, _fps: number, name = ''): void {
  watchWindow(window)
  stopStream(udid)
  stopNativeStream(udid)
  const stream: Stream = {
    udid,
    name,
    window,
    busy: false,
    stopped: false,
    generation: 0,
    timer: null,
    activeUntil: Date.now() + ACTIVE_WINDOW_MS,
    lastHash: '',
    misses: 0
  }
  const tick = async (): Promise<void> => {
    if (stream.stopped || window.isDestroyed()) return
    stream.busy = true
    const gen = stream.generation
    const frame = await grabFrame(udid, stream.name)
    stream.busy = false
    if (stream.stopped || window.isDestroyed()) return
    if (!frame) {
      // A few failures in a row means the device went away — say so once
      // rather than silently freezing on the last picture.
      stream.misses += 1
      if (stream.misses === 3) window.webContents.send(`sim:gone:${udid}`)
    } else {
      stream.misses = 0
      // A newer input landed while this grab was in flight, or the screen has
      // not changed: either way this picture is not worth an IPC round trip.
      if (gen === stream.generation && frame.hash !== stream.lastHash) {
        stream.lastHash = frame.hash
        window.webContents.send(`sim:frame:${udid}`, frame)
      }
    }
    if (stream.stopped) return
    const fast = Date.now() < stream.activeUntil
    stream.timer = setTimeout(tick, fast ? FAST_MS : IDLE_MS)
  }
  streams.set(udid, stream)
  void tick()
}

function stopStream(udid: string): void {
  const s = streams.get(udid)
  if (!s) return
  s.stopped = true
  if (s.timer) clearTimeout(s.timer)
  streams.delete(udid)
}

export function stopAllSimStreams(): void {
  stopAllNativeStreams()
  for (const udid of [...streams.keys()]) stopStream(udid)
}

/**
 * Quitting Superagent shuts down the simulators its conversations had: with
 * the agents gone nothing uses them, and each booted one holds gigabytes of
 * memory. A simulator the person started in Xcode is not on the list and is
 * left running. Shutting one down takes seconds, so it runs in a process of
 * its own that outlives the app; one already shut down only makes simctl say so.
 */
export function shutDownSimulatorsOnQuit(): void {
  // A test instance (COVE_USER_DATA, e.g. COVE_PERF_DATA on a copy of the real stores) carries the
  // real app's list of who owns which simulator, and on its quit shut down the simulators live
  // agents were using (2026-12-01: every quit of a real-data spec took the running agents' devices).
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_SIM_IDLE !== '1') return
  // The one left on for the next agent (sim-warm.ts) has no owner any more, and no next agent now.
  const warm = warmSimulator()?.udid
  const udids = simulatorsToShutDown(
    simOwners.entries().map(([udid]) => udid),
    simByChat.values(),
    warm ? [warm] : []
  )
  if (!udids.length || process.platform !== 'darwin') return
  try {
    const child = spawn(
      '/bin/sh',
      [
        '-c',
        'for u in "$@"; do /usr/bin/xcrun simctl shutdown "$u" >/dev/null 2>&1; done',
        'sh',
        ...udids
      ],
      { detached: true, stdio: 'ignore' }
    )
    child.unref()
    forgetWarm()
  } catch {
    // nothing to be done on the way out
  }
}

/** Force a fresh frame now — called right after input so the pane feels alive. */
function nudge(udid: string): void {
  const s = streams.get(udid)
  if (!s) return
  s.generation += 1
  s.activeUntil = Date.now() + ACTIVE_WINDOW_MS
  const w = s.window
  void grabFrame(udid, s.name).then((frame) => {
    if (!frame || w.isDestroyed() || s.stopped) return
    s.lastHash = frame.hash
    w.webContents.send(`sim:frame:${udid}`, frame)
  })
}

/**
 * "Attach" mode: instead of mirroring frames, put Apple's own Simulator window
 * exactly over the pane. Nothing is streamed, so it runs at native speed with
 * real touch and keyboard — the honest answer to "can't we just put the
 * simulator in there?".
 *
 * macOS has no supported way to reparent another application's window into
 * ours, so this is the closest legitimate thing: move and size the real window
 * to the pane's rectangle and keep it there. It needs Accessibility permission
 * (the same grant window managers ask for), and the window floats above ours
 * rather than being clipped by it — so the pane hides it when it scrolls away
 * or the app goes to the back.
 */
async function osa(script: string): Promise<string> {
  const { stdout } = await osascript(['-e', script])
  return stdout.trim()
}

async function moveSimulatorWindow(rect: {
  x: number
  y: number
  width: number
  height: number
}): Promise<{ ok: boolean; error?: string }> {
  // Three steps, not one script: the window keeps the device's aspect ratio, so
  // asking for a box gives back a different one, and reading that back inside
  // the same script returns the size we asked for rather than the size it took
  // (measured — the device then sat hard against the left edge instead of
  // centred). Set, read, then place using what it actually became.
  const win = 'tell application "System Events" to tell process "Simulator" to'
  try {
    const exists = await osa(
      'tell application "System Events" to if exists process "Simulator" then return "y"'
    )
    if (exists !== 'y') return { ok: false, error: 'no-process' }
    await osa(
      `${win} set size of window 1 to {${Math.round(rect.width)}, ${Math.round(rect.height)}}`
    )
    // The resize settles a beat after the call returns; reading immediately
    // gives back the size we asked for rather than the one it took.
    await new Promise((r) => setTimeout(r, 250))
    const got = await osa(`${win} get size of window 1`)
    const [w, h] = got.split(',').map((n) => Number(n.trim()))
    const x = Math.round(rect.x + (rect.width - (w || rect.width)) / 2)
    const y = Math.round(rect.y + (rect.height - (h || rect.height)) / 2)
    await osa(`${win} set position of window 1 to {${x}, ${y}}`)
    return { ok: true }
  } catch (err) {
    const msg = String(err)
    // -1719 is the permission refusal; everything else is a real failure.
    if (/1719/.test(msg)) return { ok: false, error: 'no-accessibility' }
    if (/window 1/.test(msg)) return { ok: false, error: 'no-window' }
    return { ok: false, error: msg.slice(0, 160) }
  }
}

/**
 * A card's picture without touching the main thread: simctl writes the screenshot, `sips` (a child
 * process) shrinks it, main only reads ~8 KB. The full-size decode+resize grabFrame does costs ~100 ms of
 * main-thread CPU per grab, which is fine for a pane at 2 fps and wrong for cards on a 17-agent list.
 */
async function grabThumb(
  udid: string
): Promise<{ url: string; width: number; height: number } | null> {
  const big = join(tmpdir(), `sa-simt-${udid.slice(0, 8)}.jpg`)
  const small = join(tmpdir(), `sa-simt-${udid.slice(0, 8)}-s.jpg`)
  try {
    await run(
      'xcrun',
      ['simctl', 'io', udid, 'screenshot', '--type=jpeg', ...(await litDisplayArgs(udid)), big],
      { timeout: 15_000 }
    )
    const { stdout } = await run(
      'sips',
      ['--resampleWidth', '200', '-s', 'formatOptions', '60', big, '--out', small],
      { timeout: 10_000 }
    )
    const m = /pixelWidth:\s*(\d+)[\s\S]*pixelHeight:\s*(\d+)/.exec(String(stdout))
    const buf = readFileSync(small)
    // Size in the device's own proportions (points do not matter to a picture of 200 px).
    const [w, h] = m ? [Number(m[1]), Number(m[2])] : [200, 430]
    return { url: `data:image/jpeg;base64,${buf.toString('base64')}`, width: w, height: h }
  } catch {
    return null
  } finally {
    for (const f of [big, small]) {
      try {
        unlinkSync(f)
      } catch {
        /* never written */
      }
    }
  }
}

/** A card's small picture: at most one grab per device every 2 s, shared by every card asking. */
const thumbs = new Map<
  string,
  { at: number; frame: { url: string; width: number; height: number } | null; busy?: Promise<void> }
>()
const THUMB_MS = 3000
async function thumbOf(
  udid: string
): Promise<{ url: string; width: number; height: number } | null> {
  const t = thumbs.get(udid) ?? { at: 0, frame: null }
  thumbs.set(udid, t)
  if (Date.now() - t.at < THUMB_MS) return t.frame
  if (!t.busy) {
    t.busy = grabThumb(udid)
      .then((f) => {
        t.frame = f
        t.at = Date.now()
      })
      .finally(() => {
        t.busy = undefined
      })
  }
  await t.busy
  return t.frame
}

/** Which conversation holds which RUNNING device, for the Conductor's cards. No simctl call when fresh. */
let holdersCache: { at: number; v: Record<string, { udid: string; name: string }> } | null = null
async function runningHolders(): Promise<Record<string, { udid: string; name: string }>> {
  if (holdersCache && Date.now() - holdersCache.at < 5000) return holdersCache.v
  const v = await runningHoldersNow()
  holdersCache = { at: Date.now(), v }
  return v
}
async function runningHoldersNow(): Promise<Record<string, { udid: string; name: string }>> {
  // Only the booted devices (a few lines of JSON), never the full list every few seconds.
  let list: SimDevice[] = []
  try {
    const { stdout } = await run('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], {
      timeout: 10_000
    })
    const j = JSON.parse(String(stdout)) as {
      devices: Record<string, { udid: string; name: string; state: string }[]>
    }
    list = Object.values(j.devices)
      .flat()
      .map((d) => ({ udid: d.udid, name: d.name, state: d.state, runtime: '' }))
  } catch {
    list = lastDevices
  }
  const byUdid = new Map(list.map((d) => [d.udid.toUpperCase(), d] as const))
  const out: Record<string, { udid: string; name: string }> = {}
  for (const [chatId, udid] of simulatorsByChat()) {
    const d = byUdid.get(udid.toUpperCase())
    if (d && d.state === 'Booted') out[chatId] = { udid: d.udid, name: d.name }
  }
  return out
}

export function registerSimulatorIpc(): void {
  ipcMain.handle('sim:holders', () => runningHolders())
  ipcMain.handle('sim:thumb', (_e, udid: unknown) => thumbOf(String(udid)))
  // The embedded screen (sim-view.ts): a native layer, not a stream.
  registerSimViewIpc(toPoints, noteSimulatorClosed)
  registerSimInputPort()
  registerSimDeviceMenu()
  // The pane tells us which device it is on, so the agent's tools can aim at
  // the same one.
  // The window's own pane announcing what it shows, so the phone can mirror a
  // simulator the USER opened — the agent's MCP tools record theirs, but a
  // pane opened by hand was invisible to the phone (simByChat never learned).
  ipcMain.handle('sim:note-open', (_e, chatId: string, udid: string) => {
    noteSimulatorOpen(String(chatId), String(udid))
    return true
  })
  ipcMain.handle('sim:note-closed', (_e, chatId: string) => {
    noteSimulatorClosedForChat(String(chatId))
    return true
  })
  // The device main holds for this conversation, if any: the pane asks before
  // it falls back to anything it remembered itself.
  ipcMain.handle('sim:for-chat', (_e, chatId: string) => mineOf(String(chatId)) ?? null)
  ipcMain.handle('sim:set-current', (_e, udid: string | null) => {
    currentUdid = udid && udid.length ? udid : null
    return true
  })
  // A single still of the device for the snip tool, at the device's native
  // resolution — the stream's frames are halved for IPC, which is right for a
  // live picture and wrong for a crop someone will read text off.
  ipcMain.handle('sim:screenshot', async (_e, udid: string) => {
    const file = join(tmpdir(), `sa-sim-still-${udid.slice(0, 8)}.jpg`)
    try {
      await run(
        'xcrun',
        ['simctl', 'io', udid, 'screenshot', '--type=jpeg', ...(await litDisplayArgs(udid)), file],
        {
          timeout: 15_000
        }
      )
      return `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`
    } catch {
      return null
    } finally {
      try {
        unlinkSync(file)
      } catch {
        /* it may never have been written */
      }
    }
  })
  ipcMain.handle('sim:attach-ready', () => ({
    trusted: systemPreferences.isTrustedAccessibilityClient(false)
  }))
  ipcMain.handle('sim:attach-request', () => ({
    // Passing true makes macOS show its own "grant access" dialog once.
    trusted: systemPreferences.isTrustedAccessibilityClient(true)
  }))
  ipcMain.handle('sim:attach-settings', () => {
    void shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    )
    return true
  })
  ipcMain.handle(
    'sim:attach',
    async (_e, udid: string, rect: { x: number; y: number; width: number; height: number }) => {
      // Attach mode IS the user asking for Apple's window.
      windowAskedFor.add(udid.toUpperCase())
      // Bring up Apple's Simulator showing this device, then park its window.
      await run('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', udid], {
        timeout: 20_000
      }).catch(() => {})
      // Once per run: the menu item doesn't expose its checked state through
      // accessibility (it always reads `missing value`), so clicking it on
      // every attach would toggle it back off half the time.
      if (!pinnedOnce) {
        pinnedOnce = true
        // Two Simulator settings make an attached window behave: "Stay On Top"
        // (otherwise clicking back into Superagent to type sends the device
        // behind our window and the pane looks empty) and bezels off.
        await osascript([
          '-e',
          `tell application "System Events" to tell process "Simulator"
           try
             set mi to menu item "Stay On Top" of menu 1 of menu bar item "Window" of menu bar 1
             set mark to value of attribute "AXMenuItemMarkChar" of mi
             if mark is missing value or mark is "" then click mi
           end try
         end tell`
        ]).catch(() => {})
      }
      // Device bezels carry a large minimum window size — with them on, the
      // window refuses to shrink into a pane (measured: 972px tall against a
      // 682px pane). Off, the same window fits happily, and the pane's own
      // frame reads better than a second one inside it.
      await osascript([
        '-e',
        `tell application "System Events" to tell process "Simulator"
           try
             set mi to menu item "Show Device Bezels" of menu 1 of menu bar item "Window" of menu bar 1
             set mark to value of attribute "AXMenuItemMarkChar" of mi
             if mark is not missing value and mark is not "" then click mi
           end try
         end tell`
      ]).catch(() => {})
      // The window needs a moment to exist before it can be positioned.
      for (let i = 0; i < 12; i++) {
        const res = await moveSimulatorWindow(rect)
        if (res.ok) return res
        if (res.error === 'no-accessibility') return res
        await new Promise((r) => setTimeout(r, 700))
      }
      return { ok: false, error: 'window-never-appeared' }
    }
  )
  ipcMain.handle('sim:attach-move', (_e, rect) => moveSimulatorWindow(rect))
  ipcMain.handle('sim:attach-hide', async () => {
    // Not when the device itself is what you just clicked. We hide on our own
    // blur, and tapping the parked window blurs us — so this used to snatch
    // away the very thing being tapped and put it straight back, which is the
    // flicker on every single interaction.
    if ((await frontmostApp()) === 'Simulator') return true
    // Hiding beats un-pinning: a window told to stay on top would otherwise
    // float over whatever the user switches to.
    await osascript([
      '-e',
      'tell application "System Events" to set visible of process "Simulator" to false'
    ]).catch(() => {})
    return true
  })
  /**
   * Done with the parked window for good — as opposed to hiding it while the
   * user is in another app. Drops "Stay On Top" so a Simulator opened later,
   * or left running beside the in-app mirror, stops floating over everything.
   */
  ipcMain.handle('sim:attach-release', async () => {
    await unpinSimulator()
    windowAskedFor.clear()
    void hideSimulatorApp(currentUdid ?? undefined)
    return true
  })
  /** The user explicitly asked for Apple's Simulator — stand aside and show it. */
  ipcMain.handle('sim:orientation', (_e, udid: string) => detectOrientation(udid))
  ipcMain.handle('sim:screens', (_e, udid: string) => simulatorScreens(String(udid)))
  ipcMain.handle('sim:fold', (_e, udid: string, angle: number) =>
    foldSimulator(String(udid), Number(angle))
  )
  ipcMain.handle('sim:open-app', async (_e, udid: string) => {
    // Stop the mirror's keep-hidden logic from putting it away again.
    windowAskedFor.add(String(udid).toUpperCase())
    // Boot first, or Simulator comes up on "No devices" — ignore "already booted".
    await starting(udid, () => run('xcrun', ['simctl', 'boot', udid], { timeout: 30_000 })).catch(() => {})
    // Xcode 27 has no Simulator app: Device Hub replaced it, and `open -a
    // Simulator` fails outright — so this button opened nothing. Open Device
    // Hub instead (the newest Xcode's: the one whose runtime a new device like
    // the iPhone Duo needs, and whose hinge slider folds it).
    const hub = await deviceHubPath()
    if (hub) {
      await run('open', ['-a', hub], { timeout: 20_000 }).catch(() => {})
      return true
    }
    // Launch (or focus) Apple's Simulator pointed at this device. --args only
    // takes on a cold launch, but a warm Simulator still gets activated below.
    await run('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', udid], {
      timeout: 20_000
    }).catch(() => {})
    // Two separate reasons "open" alone did nothing: while mirroring we set
    // the Simulator process invisible, and Superagent fills the screen, so a
    // plain `open` left the window hidden behind us — the visible/activate
    // below fixes that. But a Simulator already warm with a DIFFERENT
    // device's window frontmost (this device just isn't a cold launch, e.g.
    // one left open from an earlier build, or the phone streaming a second
    // device) just gets re-activated as-is — --args is ignored on a warm
    // launch, so the wrong window stays in front. Find this device's own
    // window by name and raise that one specifically.
    const name = (await listDevices()).find((d) => d.udid === udid)?.name
    const escaped = name ? escapeForAppleScript(name) : undefined
    await restoreSimulatorWindowPosition(udid)
    await osascript([
      // Unhiding is not the risky direction — only ever setting this false
      // touches every window in the process, which is why hideSimulatorApp
      // no longer does. Setting it true here is still fine: it takes nothing
      // away from any other conversation's window or position.
      '-e',
      'tell application "System Events" to if exists process "Simulator" then set visible of process "Simulator" to true',
      ...(escaped
        ? [
            '-e',
            `tell application "System Events" to tell process "Simulator" to try
              set targetWindows to (windows whose name contains "${escaped}")
              if (count of targetWindows) > 0 then perform action "AXRaise" of item 1 of targetWindows
            end try`
          ]
        : []),
      '-e',
      'tell application "Simulator" to activate'
    ]).catch(() => {})
    return true
  })
  ipcMain.handle('sim:attach-show', async () => {
    await osascript([
      '-e',
      'tell application "System Events" to set visible of process "Simulator" to true'
    ]).catch(() => {})
    return true
  })

  /**
   * The live view's frame source: Chromium's own window capture, which is
   * ScreenCaptureKit underneath on this macOS. It keeps producing frames for a
   * window that is behind ours or off-screen, which is the whole trick — the
   * Simulator window can sit out of the way while its pixels play inside the
   * pane. Returns the source id the renderer feeds to getUserMedia.
   */
  ipcMain.handle('sim:list', () => listDevices())
  ipcMain.handle('sim:boot', async (_e, udid: string) => {
    await bootDevice(udid)
    return true
  })
  ipcMain.handle('sim:shutdown', async (_e, udid: string) => {
    await run('xcrun', ['simctl', 'shutdown', udid], { timeout: 30_000 }).catch(() => {})
    windowAskOver(udid)
    stopStream(udid)
    return true
  })

  ipcMain.on('sim:stream-start', async (e, udid: string, fps = 2) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    const name = (await listDevices()).find((d) => d.udid === udid)?.name ?? ''
    // Native framebuffer first; the screenshot mirror is the fallback.
    if (startNativeStream(win, udid, name)) return
    startStream(win, udid, fps, name)
  })
  ipcMain.on('sim:stream-stop', (_e, udid: string) => {
    stopNativeStream(udid)
    stopStream(udid)
    endInputSession(udid)
  })

  ipcMain.handle('sim:input', (_e, udid: string, action: SimAction) => sendSimInput(udid, action))

  ipcMain.handle('sim:has-input', async () => !!siminputPath() || !!(await findBaguette()))
  ipcMain.handle('sim:hid-ready', (_e, udid: string) => hidReady(String(udid)))
}

export interface SimAction {
  type: 'tap' | 'swipe' | 'press' | 'text' | 'key' | 'orientation' | 'touch'
  [k: string]: unknown
}

export interface SimInputResult {
  ok: boolean
  error?: string
  out?: string
}

export interface SimInputOptions {
  /**
   * The pane streams gestures and benefits from a warm input process. Agent
   * tools value delivery over latency and use a fresh baguette process: a warm
   * session can acknowledge input after its HID connection has gone stale.
   */
  persistentSession?: boolean
}

export function usesPersistentSimSession(
  action: SimAction,
  options: SimInputOptions = {}
): boolean {
  return options.persistentSession !== false && SESSION_KINDS.has(action.type)
}

/** Convert a simctl screenshot point to baguette's portrait HID surface. */
export function simulatorScreenPoint(
  x: number,
  y: number,
  width: number,
  height: number
): { x: number; y: number; width: number; height: number } {
  return width > height
    ? { x: y, y: width - x, width: height, height: width }
    : { x, y, width, height }
}

/**
 * Drive the simulator through baguette. One path for everyone: the pane's
 * gestures and the agent's sim_* tools both come through here.
 *
 * Coordinates arrive in POINTS in the device's own space (baguette scales them
 * by the width/height it is given), so a caller working in screenshot pixels
 * just passes the screenshot's pixel size as width/height.
 */
export async function sendSimInput(
  udid: string,
  action: SimAction,
  options: SimInputOptions = {}
): Promise<SimInputResult> {
  // Xcode 27 first: through dtuhidd, the only input it still acts on (see
  // sim-hid.ts). Null means that path does not apply here, and baguette does.
  const viaHid = await sendHid(udid, action)
  if (viaHid) {
    if (viaHid.ok) nudge(udid)
    return viaHid
  }
  // A finger held down and moved is dtuhidd's alone; the pane falls back to
  // whole swipes when this says no.
  if (action.type === 'touch') return { ok: false, error: 'no-touch' }
  const bin = await findBaguette()
  if (!bin) return { ok: false, error: 'baguette-not-installed' }

  // A fresh agent action must not compete with a stale persistent HID client.
  // Closing it also settles any old queued resolvers instead of allowing them
  // to fire after the agent has moved on to a different control.
  if (options.persistentSession === false && SESSION_KINDS.has(action.type)) {
    endInputSession(udid)
  }

  // Fast path: tap/swipe/key go down the open session — no process to
  // start, so the device feels the gesture almost immediately.
  if (usesPersistentSimSession(action, options)) {
    const session = await inputSession(udid)
    if (session) {
      const payload: Record<string, unknown> =
        action.type === 'swipe'
          ? {
              type: 'swipe',
              startX: action.x,
              startY: action.y,
              endX: action.toX,
              endY: action.toY,
              width: action.width,
              height: action.height,
              // baguette's default is 0.25s per swipe. That is right for a
              // one-shot flick and far too slow for a drag, where it is the
              // whole of the lag between the finger and the screen — the
              // pane sends a short duration for each segment it streams.
              ...(action.duration ? { duration: action.duration } : {})
            }
          : action.type === 'key'
            ? {
                type: 'key',
                code: action.code,
                ...(action.modifiers ? { modifiers: action.modifiers } : {})
              }
            : {
                type: 'tap',
                x: action.x,
                y: action.y,
                width: action.width,
                height: action.height,
                ...(action.duration ? { duration: action.duration } : {})
              }
      const res = await sendGesture(session, payload)
      if (res.ok) {
        nudge(udid)
        return { ok: true }
      }
      // A slow/absent ack (timeout) does NOT mean the gesture didn't run:
      // baguette executes, THEN acks, so re-dispatching via the one-shot
      // command would double-fire it — a double tap on a destructive control.
      // Treat a timeout as "probably landed" and stop; only a genuine session
      // failure (ended/refused) falls through to retry via the one-shot.
      if (res.error === 'timeout') {
        nudge(udid)
        return { ok: true }
      }
      // Session refused it — fall through to the one-shot command rather
      // than dropping the gesture.
    }
  }

  const args: string[] = []
  if (action.type === 'key') {
    args.push('key', '--udid', udid, '--code', String(action.code))
    if (action.modifiers) args.push('--modifiers', String(action.modifiers))
  } else if (action.type === 'tap') {
    args.push(
      'tap',
      '--udid',
      udid,
      '--x',
      String(action.x),
      '--y',
      String(action.y),
      '--width',
      String(action.width),
      '--height',
      String(action.height)
    )
  } else if (action.type === 'swipe') {
    args.push(
      'swipe',
      '--udid',
      udid,
      '--start-x',
      String(action.x),
      '--start-y',
      String(action.y),
      '--end-x',
      String(action.toX),
      '--end-y',
      String(action.toY),
      '--width',
      String(action.width),
      '--height',
      String(action.height)
    )
    if (action.duration) args.push('--duration', String(action.duration))
  } else if (action.type === 'press') {
    args.push('press', '--udid', udid, '--button', String(action.button))
  } else if (action.type === 'orientation') {
    // portrait | landscape-left | landscape-right | portrait-upside-down.
    // The device turns; the stream reports the new frame size on its own, so
    // nothing here has to tell the pane how big the picture just became.
    args.push('orientation', '--udid', udid, String(action.value))
  } else {
    args.push('type', '--udid', udid, '--text', String(action.text))
  }
  try {
    const { stdout } = await run(bin, args, { timeout: 20_000 })
    nudge(udid) // show the result of the tap immediately
    return { ok: true, out: stdout.trim().slice(0, 200) }
  } catch (err) {
    return { ok: false, error: String(err).slice(0, 200) }
  }
}
