/**
 * The floating simulator's numbers, kept out of the component so they are tested without a window.
 * The screen is drawn by a native layer that follows a box (SimulatorPane), so everything here is
 * about the box: its size from the device's own shape, and a place that survives a smaller window.
 */

/** The pane draws the screen inside a stage with this much padding (10 sides, 10 top + 18 bottom). */
export const STAGE_PAD = { x: 20, y: 28 }
export const HEADER_H = 26
export const TOOLBAR_H = 40
export const MARGIN = 12

export interface FloatPlace {
  /** Distance from the window's right edge, and from its top. */
  right: number
  top: number
}

/** Upper right, under the chat's header and clear of the composer (bottom centre). */
export const DEFAULT_PLACE: FloatPlace = { right: 16, top: 56 }

/** The device's screen size for a box whose longer screen side is `longSide` px. */
export function screenFor(
  aspect: { w: number; h: number } | null,
  longSide: number
): { w: number; h: number } {
  const a = aspect && aspect.w > 0 && aspect.h > 0 ? aspect : { w: 9, h: 19.5 }
  const k = longSide / Math.max(a.w, a.h)
  return { w: Math.round(a.w * k), h: Math.round(a.h * k) }
}

/** The small preview's outer box. */
export function miniBox(aspect: { w: number; h: number } | null): { w: number; h: number } {
  const s = screenFor(aspect, 250)
  return { w: Math.max(150, s.w + STAGE_PAD.x), h: s.h + STAGE_PAD.y + HEADER_H }
}

/** The expanded modal's outer box: the biggest screen that fits the window, header and toolbar included. */
export function modalBox(
  aspect: { w: number; h: number } | null,
  win: { w: number; h: number }
): { w: number; h: number } {
  const chrome = { x: STAGE_PAD.x, y: STAGE_PAD.y + HEADER_H + TOOLBAR_H }
  const availW = Math.max(200, win.w * 0.92 - chrome.x)
  const availH = Math.max(300, win.h * 0.92 - chrome.y)
  const a = aspect && aspect.w > 0 && aspect.h > 0 ? aspect : { w: 9, h: 19.5 }
  const k = Math.min(availW / a.w, availH / a.h)
  const s = { w: Math.round(a.w * k), h: Math.round(a.h * k) }
  return { w: Math.max(320, s.w + chrome.x), h: s.h + chrome.y }
}

/** Keep the box fully inside the window, whatever the window became since it was saved. */
export function clampPlace(
  p: FloatPlace,
  box: { w: number; h: number },
  win: { w: number; h: number }
): FloatPlace {
  const right = Math.min(Math.max(4, p.right), Math.max(4, win.w - box.w - 4))
  const top = Math.min(Math.max(4, p.top), Math.max(4, win.h - box.h - 4))
  return { right, top }
}

export function readPlace(raw: string | null): FloatPlace {
  try {
    const p = JSON.parse(raw || 'null') as FloatPlace | null
    if (p && Number.isFinite(p.right) && Number.isFinite(p.top)) return p
  } catch {
    /* fall through */
  }
  return DEFAULT_PLACE
}

/** Does the box sit over the composer area (bottom centre of the window)? Used by the test. */
export function coversComposer(
  p: FloatPlace,
  box: { w: number; h: number },
  win: { w: number; h: number }
): boolean {
  const left = win.w - p.right - box.w
  const overlapX = left < win.w * 0.7 && left + box.w > win.w * 0.3
  const overlapY = p.top + box.h > win.h - 140
  return overlapX && overlapY
}

/** The words for a waiting agent, in plain language. */
export function busyWords(w: {
  device: string
  holder: string
  kind: 'working' | 'testing' | 'idle' | 'finished' | 'gone'
}): { title: string; detail: string } {
  const doing =
    w.kind === 'testing'
      ? 'running a test on it'
      : w.kind === 'working'
        ? 'working on it right now'
        : 'holding it'
  return {
    title: `${w.device} is busy`,
    detail: `${w.holder} is ${doing}. This chat's agent is waiting its turn; it never takes a device from an agent that works.`
  }
}

export const floatOffKey = (chatId: string): string => `cove.simFloatOff:${chatId}`

/** Put the floating simulator away for this conversation, until it holds a different device or waits anew. */
export function dismissSimFloat(chatId: string, stamp: string): void {
  localStorage.setItem(floatOffKey(chatId), stamp)
}
