// What this window tells main about itself when computer use works in Superagent's own window
// (main/self-guard.ts asks on every action; rules in shared/self-guard.ts).
//
// Marked in the markup, not guessed from pixels:
//  - `data-agent-off`      a region an agent never clicks, presses, fills or focuses: the permission
//                          and question cards, sign-in approvals, the Computer use / Logins / Remote
//                          control / Accounts / Connections settings.
//  - `data-agent-pending`  with it: something waits for the person, so keys that could answer it are refused.
//  - `data-agent-fence` … `data-agent-fence-end`  two zero-height markers in the settings page: everything
//                          between them (down the page, across its width) is a refused region.
//  - `data-agent-sealed`   a whole settings page (its content area) is a refused region and pending.
//  - `data-agent-unseen`   what the person visited or kept (set by `markUnseen` below, never by hand).
// The class names below are a second net for cards drawn before the marks existed (a new card forgets
// its mark; it must not be reachable for that reason).

import type { GuardReport } from '../../../shared/self-guard'

const OFF_CLASSES = [
  '.perm-btns',
  '.easy-guard',
  '.login-offer',
  '.sign-in-card',
  '.sign-in-ask',
  '.aps',
  '.cr-question',
  '.cr-qfold',
  '.clean-card',
  '.easy-choices:not(.settled):not(.answered):not(.stale)'
]
const OFF = ['[data-agent-off]', ...OFF_CLASSES].join(',')
const PENDING = ['[data-agent-pending]', ...OFF_CLASSES].join(',')
const TEXT_INPUT =
  'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="number"], input[type="tel"], textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'

type Rect = { x: number; y: number; w: number; h: number }

function rectOf(el: Element): Rect | null {
  const r = el.getBoundingClientRect()
  if (!Number.isFinite(r.left) || !Number.isFinite(r.top) || r.width <= 0 || r.height <= 0) return null
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}

let typedAt = 0

function regions(): Rect[] {
  const out: Rect[] = []
  for (const el of document.querySelectorAll(OFF)) {
    const r = rectOf(el)
    if (r) out.push(r)
  }
  // A page sealed as a whole.
  for (const el of document.querySelectorAll('[data-agent-sealed]')) {
    const r = rectOf(el)
    if (r) out.push(r)
  }
  // Fences: from a start marker down to the next end marker (or the bottom of its page).
  const marks = [...document.querySelectorAll('[data-agent-fence], [data-agent-fence-end]')]
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i]
    if (!m.hasAttribute('data-agent-fence')) continue
    const top = m.getBoundingClientRect()
    if (top.width === 0 && top.height === 0 && !m.isConnected) continue
    const page = m.closest('.settings-content') ?? m.parentElement
    const pr = page?.getBoundingClientRect()
    if (!pr) continue
    const next = marks.slice(i + 1).find((n) => n.hasAttribute('data-agent-fence-end'))
    const bottom = next ? next.getBoundingClientRect().top : pr.bottom
    const h = Math.max(bottom, top.top) - top.top
    if (h > 0 && pr.width > 0) out.push({ x: pr.left, y: top.top, w: pr.width, h })
    else if (!next && pr.width > 0) out.push({ x: pr.left, y: top.top, w: pr.width, h: pr.height })
  }
  return out
}

// --- lists of what the person visited or kept -------------------------------------------------
// Covered in an agent's pictures of the screen (main/self-guard.ts, watchLists). Main is told when the
// first appears and the last goes, before that is painted; while a picture is taken their places are
// noted at every frame, so one that opens, moves or closes meanwhile is covered where it was.

const lists = new Set<Element>()
/** Gone from the page, but maybe still on the screen for a frame. */
let gone: { rects: Rect[]; at: number }[] = []
const GONE_MS = 500
const watches = new Map<number, Map<string, Rect>>()

/** What of it can be seen: a list scrolled in its box covers no more than the box. */
function seenRect(el: Element): Rect | null {
  let r = rectOf(el)
  for (let p = el.parentElement; r && p; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === 'visible') continue
    const b = p.getBoundingClientRect()
    const [x, y] = [Math.max(r.x, b.left), Math.max(r.y, b.top)]
    const [w, h] = [Math.min(r.x + r.w, b.right) - x, Math.min(r.y + r.h, b.bottom) - y]
    r = w > 0 && h > 0 ? { x, y, w, h } : null
  }
  return r
}

/**
 * What of ours lies over a list and hides it (⌘K, Settings): the outermost opaque box found on top of it.
 * One that lets anything through hides nothing, and its round corners do not count.
 */
function boxesOver(el: Element, r: Rect): Rect[] {
  const found = new Map<Element, Rect>()
  for (let i = 0; i < 25; i++) {
    const top = document.elementFromPoint(r.x + (r.w * ((i % 5) + 0.5)) / 5, r.y + (r.h * (Math.floor(i / 5) + 0.5)) / 5)
    if (!top || el.contains(top)) continue
    let box: Element | null = null
    let clear = false
    for (let p: Element | null = top; p && !p.contains(el); p = p.parentElement) {
      const s = getComputedStyle(p)
      if (s.opacity !== '1') clear = true
      if (/^rgb\(/.test(s.backgroundColor)) box = p
    }
    if (!box || clear || found.has(box)) continue
    const b = box.getBoundingClientRect()
    const round = parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0
    found.set(box, { x: b.left + round, y: b.top + round, w: b.width - 2 * round, h: b.height - 2 * round })
  }
  return [...found.values()].filter((b) => b.w > 0 && b.h > 0)
}
/** The parts of `r` outside `b`. */
function without(r: Rect, b: Rect): Rect[] {
  const [x0, y0] = [Math.max(r.x, b.x), Math.max(r.y, b.y)]
  const [x1, y1] = [Math.min(r.x + r.w, b.x + b.w), Math.min(r.y + r.h, b.y + b.h)]
  if (x1 <= x0 || y1 <= y0) return [r]
  return [
    { x: r.x, y: r.y, w: r.w, h: y0 - r.y },
    { x: r.x, y: y1, w: r.w, h: r.y + r.h - y1 },
    { x: r.x, y: y0, w: x0 - r.x, h: y1 - y0 },
    { x: x1, y: y0, w: r.x + r.w - x1, h: y1 - y0 }
  ].filter((p) => p.w > 0 && p.h > 0)
}
const listRects = (): Rect[] =>
  [...lists].flatMap((el) => {
    const r = seenRect(el)
    return r ? boxesOver(el, r).reduce((parts, b) => parts.flatMap((p) => without(p, b)), [r]) : []
  })

function look(rects = listRects()): void {
  for (const w of watches.values()) for (const r of rects) w.set(`${r.x},${r.y},${r.w},${r.h}`, r)
}

/** This element lists what the person visited or kept, or no longer does. */
export function markUnseen(el: Element, on: boolean): void {
  if (on === lists.has(el)) return
  if (watches.size) look()
  if (!on) {
    const r = seenRect(el)
    gone = [...gone.filter((g) => Date.now() - g.at < GONE_MS), { rects: r ? [r] : [], at: Date.now() }]
  }
  el.toggleAttribute('data-agent-unseen', on)
  if (on) lists.add(el)
  else lists.delete(el)
  if (watches.size) look()
  if (lists.size === (on ? 1 : 0)) window.cove.agentLists?.(on)
}

function startWatch(id: number): true {
  const idle = !watches.size
  watches.set(id, new Map())
  look([...listRects(), ...gone.filter((g) => Date.now() - g.at < GONE_MS).flatMap((g) => g.rects)])
  // Never asked for again (the picture failed): not for ever.
  setTimeout(() => watches.delete(id), 30_000)
  if (idle) {
    // Before each frame, and after it: what the frame itself moved.
    const after = new MessageChannel()
    after.port1.onmessage = () => look()
    const frame = (): void => {
      if (!watches.size) return after.port1.close()
      look()
      after.port2.postMessage(0)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }
  return true
}
/** Where lists were since the watch started; null when it was not running. */
function stopWatch(id: number): Rect[] | null {
  look()
  const w = watches.get(id)
  watches.delete(id)
  return w ? [...w.values()] : null
}

function pending(): boolean {
  for (const el of document.querySelectorAll(PENDING)) if (rectOf(el)) return true
  // A sealed settings page: every key is refused in it.
  for (const el of document.querySelectorAll('[data-agent-sealed], [data-agent-fence]')) if (rectOf(el) || el.hasAttribute('data-agent-fence')) return true
  return false
}

function report(): GuardReport {
  const rs = regions()
  const a = document.activeElement
  let focusIn = false
  let editable = false
  let composer = false
  if (a && a !== document.body) {
    if (a.closest(OFF) || a.closest('[data-agent-sealed]')) focusIn = true
    const r = rectOf(a)
    if (r) {
      const cx = r.x + r.w / 2
      const cy = r.y + r.h / 2
      if (rs.some((g) => cx >= g.x && cx <= g.x + g.w && cy >= g.y && cy <= g.y + g.h)) focusIn = true
    }
    const isPassword = a instanceof HTMLInputElement && a.type === 'password'
    composer = !focusIn && (a instanceof HTMLTextAreaElement || (a as HTMLElement).isContentEditable === true)
    editable = !focusIn && !isPassword && a.matches(TEXT_INPUT) && !(a as HTMLInputElement).disabled && !(a as HTMLInputElement).readOnly
  }
  return {
    regions: rs,
    pending: pending(),
    focusIn,
    editable,
    composer,
    typedAt,
    zoom: 1
  }
}

export function installAgentGuard(): void {
  if (typeof window === 'undefined' || location.hash === '#dot') return
  // The last key pressed in a field of this window, whoever pressed it (main tells the agent's apart).
  window.addEventListener(
    'keydown',
    (e) => {
      const t = e.target as Element | null
      if (t && t.nodeType === 1 && (t.matches?.(TEXT_INPUT) ?? false)) typedAt = Date.now()
    },
    true
  )
  Object.assign(window, { __agentGuard: report, __agentLists: { start: startWatch, stop: stopWatch } })
  // A page just loaded has none. Said after its first paint: until then the screen may still show the page before it.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!lists.size) window.cove?.agentLists?.(false)
    })
  )
}
