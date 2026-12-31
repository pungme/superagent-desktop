import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'

/**
 * Who may speak for a browser pane, and what they may say. Every channel about a page's questions, downloads,
 * find and site menu goes through here, reads too: only the main frame of the very window the pane is in.
 * Another of our windows, a frame inside ours, a page or a pop-up gets nothing. TypeScript's types are gone at
 * run time, so what arrives is looked at as well.
 */
export type Caller = Pick<IpcMainEvent | IpcMainInvokeEvent, 'sender' | 'senderFrame'>

export function speaksFor(e: Caller, window: BrowserWindow | null | undefined): boolean {
  try {
    if (!window || window.isDestroyed()) return false
    const wc = window.webContents
    return (
      e.sender === wc &&
      !wc.isDestroyed() &&
      !!e.senderFrame &&
      e.senderFrame.frameTreeNodeId === wc.mainFrame.frameTreeNodeId
    )
  } catch {
    // The frame went away while it was asking.
    return false
  }
}

const MAX_ID = 300
export const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= MAX_ID

/** A person's search words; a whole pasted file is not one. */
export const MAX_FIND = 1000
export const isFindText = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_FIND

export const isOneOf = <T extends string>(all: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (all as readonly string[]).includes(v)

/** A place in a window. */
export function pointOf(v: unknown): { x: number; y: number } | null {
  if (!v || typeof v !== 'object') return null
  const { x, y } = v as { x?: unknown; y?: unknown }
  const ok = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 20_000
  return ok(x) && ok(y) ? { x: Math.round(x), y: Math.round(y) } : null
}
