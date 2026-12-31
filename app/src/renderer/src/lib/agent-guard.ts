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
//  - `data-agent-unseen`   what the person visited or kept: covered in an agent's pictures of the screen.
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

/** What of it can be seen: a list scrolled in its box covers no more than the box. */
function unseen(): Rect[] {
  const out: Rect[] = []
  for (const el of document.querySelectorAll('[data-agent-unseen]')) {
    let r = rectOf(el)
    for (let p = el.parentElement; r && p; p = p.parentElement) {
      if (getComputedStyle(p).overflowY === 'visible') continue
      const b = p.getBoundingClientRect()
      const [x, y] = [Math.max(r.x, b.left), Math.max(r.y, b.top)]
      const [w, h] = [Math.min(r.x + r.w, b.right) - x, Math.min(r.y + r.h, b.bottom) - y]
      r = w > 0 && h > 0 ? { x, y, w, h } : null
    }
    if (r) out.push(r)
  }
  return out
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
    unseen: unseen(),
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
  ;(window as unknown as { __agentGuard?: () => GuardReport }).__agentGuard = report
}
