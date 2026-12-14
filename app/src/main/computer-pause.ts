import { createPauseController, type PauseUi, type ReviewResult } from './review-pause'
import { clampPauseMs, PAUSE_DEFAULT_MS } from '../shared/computer-pause'

/**
 * The app's one review pause: the settings (length, "always ask"), the
 * window, and what Stop does to it. Kept out of computer-use.ts so tools can
 * use it without Electron being there (a test run has no window and asks).
 */

const SECS_KEY = 'computer.pauseSecs'
const ALWAYS_KEY = 'computer.pauseAlwaysAsk'
let secsNow: number | null = null
let alwaysNow: boolean | null = null

type Settings = typeof import('./computer-settings')
let settings: Settings | null = null
async function store(): Promise<Settings | null> {
  try {
    settings ??= await import('./computer-settings')
    return settings
  } catch {
    return null
  }
}

export async function loadPauseSettings(): Promise<void> {
  const s = await store()
  if (!s) return
  try {
    const a = s.settingGet(SECS_KEY)
    if (typeof a === 'string') secsNow = clampPauseMs(Number(a) * 1000)
    const b = s.settingGet(ALWAYS_KEY)
    if (typeof b === 'string') alwaysNow = b === '1'
  } catch {
    /* defaults */
  }
}

export function pauseMs(): number {
  return secsNow === null ? PAUSE_DEFAULT_MS : secsNow
}
/** Whether even a lower-tier risk waits for a yes. Off by default. */
export function pauseAlwaysAsk(): boolean {
  return alwaysNow ?? false
}

export async function setPauseSettings(p: { secs?: number; alwaysAsk?: boolean }): Promise<void> {
  const s = await store()
  if (p.secs !== undefined) {
    secsNow = clampPauseMs(p.secs * 1000)
    try {
      s?.settingSet(SECS_KEY, String(secsNow / 1000))
    } catch {
      /* kept for this run */
    }
  }
  if (p.alwaysAsk !== undefined) {
    alwaysNow = !!p.alwaysAsk
    try {
      s?.settingSet(ALWAYS_KEY, p.alwaysAsk ? '1' : '0')
    } catch {
      /* kept for this run */
    }
  }
}

let ui: PauseUi | null = null
let testUi: PauseUi | null = null
let controller: ReturnType<typeof createPauseController> | null = null

/** For a test: a stand-in for the window (and a way to see the countdown). */
export function setPauseUiForTest(u: PauseUi | null): void {
  testUi = u
  controller = null
  ui = null
}

async function ensure(): Promise<ReturnType<typeof createPauseController>> {
  if (controller) return controller
  if (testUi) {
    controller = createPauseController(testUi)
    return controller
  }
  const w = await import('./review-pause-window')
  ui = w.createPauseWindow((id, c) => controller?.answer(id, c))
  controller = createPauseController(ui)
  return controller
}

/** Whether a countdown can be put on screen: a real app, not a test run. */
export function canShowPause(): boolean {
  if (testUi) return true
  if (process.env.COVE_USER_DATA && process.env.COVE_E2E_PAUSE !== '1') return false
  return process.platform === 'darwin' && !!process.versions.electron
}

export async function reviewPause(what: string): Promise<ReviewResult> {
  return (await ensure()).review(what, pauseMs())
}

export function answerPause(id: string, c: 'cancel' | 'now'): boolean {
  return controller?.answer(id, c) ?? false
}

/** Stop: every countdown that is up ends as "stopped", and its action never happens. */
export function stopPauses(): void {
  controller?.stopAll()
}
