import { keyLabel } from './platform'
/**
 * Hover tooltips for the message box's buttons: their name and the key that does the same
 * (2026-12-07, "hover over this should show the hot key"). One listener for the whole window
 * (`installKeyTips`), so every composer gets it: a chat's, the Conductor's, an agent opened in it.
 *
 * A button opts in with `data-keytip` (its name), `data-keytip-keys` (keys, `|` between two ways:
 * "⌘.|Esc") and an optional `data-keytip-hint` (a quieter second line). Shown after the app's usual
 * half second, drawn on <body> with a fixed position, so no scrolling or clipped parent cuts it:
 * above the button (below when there is no room), kept inside the window, never over the button.
 */

export const KEYTIP_DELAY_MS = 500
const GAP = 8
const EDGE = 8

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/** Where the tip goes: centred on the button, above it unless it would leave the window. */
export function placeKeyTip(
  anchor: Rect,
  tip: { width: number; height: number },
  view: { width: number; height: number }
): { left: number; top: number; side: 'above' | 'below' } {
  const centred = anchor.left + anchor.width / 2 - tip.width / 2
  const left = Math.max(EDGE, Math.min(centred, view.width - EDGE - tip.width))
  const above = anchor.top - GAP - tip.height
  if (above >= EDGE) return { left, top: above, side: 'above' }
  const below = anchor.top + anchor.height + GAP
  if (below + tip.height <= view.height - EDGE) return { left, top: below, side: 'below' }
  // Neither fits whole (a tiny window): take the side with more room, still off the button.
  return anchor.top > view.height - (anchor.top + anchor.height)
    ? { left, top: Math.max(0, above), side: 'above' }
    : { left, top: below, side: 'below' }
}

/** The keys of a `data-keytip-keys` value: "⌘.|Esc" → ["⌘.", "Esc"]. */
export function keyTipKeys(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split('|')
    .map((k) => keyLabel(k.trim()))
    .filter(Boolean)
}

/** Starts the one listener; returns the way to take it down. */
export function installKeyTips(doc: Document = document): () => void {
  const win = doc.defaultView ?? window
  let target: HTMLElement | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  /** Pressed while hovered: not shown again until the pointer leaves it. */
  let pressed: HTMLElement | null = null
  let tip: HTMLDivElement | null = null
  /** While shown: the button can go under the pointer (Stop at a turn's end), and the tip with it. */
  let watch: ReturnType<typeof setInterval> | null = null

  const hide = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    if (watch) clearInterval(watch)
    watch = null
    tip?.remove()
    tip = null
  }

  const show = (el: HTMLElement): void => {
    hide()
    if (!el.isConnected || el === pressed) return
    const name = el.getAttribute('data-keytip')
    if (!name) return
    const node = doc.createElement('div')
    node.className = 'keytip'
    node.setAttribute('role', 'tooltip')
    const row = doc.createElement('div')
    row.className = 'keytip-row'
    const label = doc.createElement('span')
    label.className = 'keytip-name'
    label.textContent = name
    row.appendChild(label)
    const keys = keyTipKeys(el.getAttribute('data-keytip-keys'))
    keys.forEach((k, i) => {
      if (i > 0) {
        const or = doc.createElement('span')
        or.className = 'keytip-or'
        or.textContent = 'or'
        row.appendChild(or)
      }
      const kbd = doc.createElement('kbd')
      kbd.textContent = k
      row.appendChild(kbd)
    })
    node.appendChild(row)
    const hint = el.getAttribute('data-keytip-hint')
    if (hint) {
      const h = doc.createElement('div')
      h.className = 'keytip-hint'
      h.textContent = hint
      node.appendChild(h)
    }
    node.style.visibility = 'hidden'
    doc.body.appendChild(node)
    const a = el.getBoundingClientRect()
    const t = node.getBoundingClientRect()
    const at = placeKeyTip(
      { left: a.left, top: a.top, width: a.width, height: a.height },
      { width: t.width, height: t.height },
      { width: win.innerWidth, height: win.innerHeight }
    )
    node.style.left = `${Math.round(at.left)}px`
    node.style.top = `${Math.round(at.top)}px`
    node.dataset.side = at.side
    node.style.visibility = ''
    tip = node
    watch = setInterval(() => {
      if (!el.isConnected || el.getAttribute('data-keytip') !== name) hide()
    }, 250)
  }

  const arm = (el: HTMLElement): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (target === el) show(el)
    }, KEYTIP_DELAY_MS)
  }

  const tipOf = (n: EventTarget | null): HTMLElement | null =>
    n instanceof win.Element ? (n.closest('[data-keytip]') as HTMLElement | null) : null

  const over = (e: Event): void => {
    const el = tipOf(e.target)
    if (el === target) return
    hide()
    target = el
    if (pressed && pressed !== el) pressed = null
    if (el) arm(el)
  }
  const out = (e: Event): void => {
    const to = tipOf((e as MouseEvent).relatedTarget)
    if (to === target) return
    hide()
    if (pressed === target) pressed = null
    target = null
  }
  const down = (e: Event): void => {
    const el = tipOf(e.target)
    if (el) pressed = el
    hide()
  }
  const focusIn = (e: Event): void => {
    const el = tipOf(e.target)
    if (!el || !el.matches(':focus-visible')) return
    target = el
    arm(el)
  }
  const focusOut = (): void => {
    if (target && !target.matches(':hover')) {
      hide()
      target = null
    }
  }
  const away = (): void => {
    hide()
  }

  doc.addEventListener('pointerover', over, true)
  doc.addEventListener('pointerout', out, true)
  doc.addEventListener('pointerdown', down, true)
  doc.addEventListener('focusin', focusIn, true)
  doc.addEventListener('focusout', focusOut, true)
  doc.addEventListener('wheel', away, { capture: true, passive: true })
  doc.addEventListener('keydown', away, true)
  win.addEventListener('blur', away)
  win.addEventListener('resize', away)
  return () => {
    hide()
    doc.removeEventListener('pointerover', over, true)
    doc.removeEventListener('pointerout', out, true)
    doc.removeEventListener('pointerdown', down, true)
    doc.removeEventListener('focusin', focusIn, true)
    doc.removeEventListener('focusout', focusOut, true)
    doc.removeEventListener('wheel', away, true)
    doc.removeEventListener('keydown', away, true)
    win.removeEventListener('blur', away)
    win.removeEventListener('resize', away)
  }
}
