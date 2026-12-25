/**
 * Catches the next overlay that forgets it cannot win against a native view.
 *
 * The browser pane is a WebContentsView: an OS-level view the compositor stacks
 * on top of the window's entire HTML layer. It is not in the DOM, so no CSS
 * value reaches it — `z-index: 999999` on a modal still draws underneath. The
 * only way to put HTML above the pane is to take the pane away first, which is
 * what `useOverlayLock` does (main photographs the page, detaches the view, and
 * a still stands in until the overlay closes).
 *
 * That makes every overlay's correctness a thing someone has to remember, and
 * the record shows they do not: the lock existed for a long time while the
 * permission prompt, the branch menu and the intro splash all rendered without
 * it and were reported, repeatedly, as "the popup is behind the browser".
 *
 * So this watches instead of trusting. In development only, whenever an element
 * mounts that is positioned, stacked above the page, visible, and overlapping a
 * live pane while nothing holds the lock, it says so and names the element. It
 * changes no behaviour and ships as a no-op.
 */

/** Below this, an element is not trying to be an overlay. */
const Z_FLOOR = 50
/** Smaller than this and an "overlap" is a border or a rounding artefact. */
const MIN_OVERLAP = 12
/** More changed elements than this waiting for a frame: look at the whole page instead. */
const MAX_CHANGED = 500

function overlaps(a: DOMRect, b: DOMRect): boolean {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return w > MIN_OVERLAP && h > MIN_OVERLAP
}

/** Live, so "is there any pane" costs nothing: this runs on every DOM change, and a streaming reply
 *  changes the DOM on every token (a querySelectorAll over the whole page each time, plus a forced
 *  layout, showed in the renderer's profile with 11 agents working). */
let hostList: HTMLCollectionOf<Element> | null = null

function hasHosts(): boolean {
  hostList ??= document.getElementsByClassName('browser-host')
  return hostList.length > 0
}

function paneHosts(): HTMLElement[] {
  if (!hasHosts()) return []
  return [...document.querySelectorAll<HTMLElement>('.browser-host[data-pane-id]')].filter((h) => {
    const r = h.getBoundingClientRect()
    return r.width > MIN_OVERLAP && r.height > MIN_OVERLAP
  })
}

/** The pane draws its own furniture (the frozen still, the snip crosshair) over
 *  itself on purpose. Anything sharing the pane's own subtree is not the bug. */
function belongsToPane(el: Element, host: HTMLElement): boolean {
  if (el.contains(host)) return true
  const wrapper = host.parentElement
  return !!wrapper && wrapper.contains(el)
}

function offenders(root: Element, hosts: HTMLElement[]): HTMLElement[] {
  const found: HTMLElement[] = []
  if (!root.isConnected) return found
  // Depth first, and a subtree under `display: none` is skipped whole: nothing in it can show (a
  // Conductor keeps its other agents list mounted and hidden, thousands of elements).
  const stack: Element[] = [root]
  while (stack.length) {
    const el = stack.pop()!
    if (!(el instanceof HTMLElement)) {
      for (let c = el.lastElementChild; c; c = c.previousElementSibling) stack.push(c)
      continue
    }
    const style = getComputedStyle(el)
    if (style.display === 'none') continue
    for (let c = el.lastElementChild; c; c = c.previousElementSibling) stack.push(c)
    if (style.position !== 'fixed' && style.position !== 'absolute') continue
    if (style.visibility === 'hidden') continue
    // Invisible and staying so is no overlay; one fading in (a toast's entrance) is on its way and
    // must be noted now: nothing would look at it again once it is opaque (the Undo toast sat
    // half under the page, 2026-11-30).
    if (Number(style.opacity) === 0 && el.getAnimations().length === 0) continue
    const z = Number.parseInt(style.zIndex, 10)
    if (!Number.isFinite(z) || z < Z_FLOOR) continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= MIN_OVERLAP || rect.height <= MIN_OVERLAP) continue
    const hit = hosts.find(
      (h) => !belongsToPane(el, h) && overlaps(rect, h.getBoundingClientRect())
    )
    if (hit) found.push(el)
  }
  return found
}

/** The roots of one batch of changes, each once and none inside another: a pane opening flips
 *  classes on the desk and on many elements inside it, and each used to be walked again. */
export function outermost(roots: Element[]): Element[] {
  const set = new Set(roots)
  const out: Element[] = []
  for (const r of set) {
    let p = r.parentElement
    while (p && !set.has(p)) p = p.parentElement
    if (!p) out.push(r)
  }
  return out
}

function describe(el: HTMLElement): string {
  const cls =
    el.className && typeof el.className === 'string'
      ? `.${el.className.split(/\s+/).filter(Boolean).join('.')}`
      : ''
  return `${el.tagName.toLowerCase()}${cls}`
}

/**
 * Start watching. `heldLock` reports whether anything currently holds the
 * overlay lock; returns a function that stops the watch.
 */
export function startOverlayGuard(heldLock: () => boolean): () => void {
  if (!import.meta.env.DEV) return () => undefined

  const warned = new WeakSet<HTMLElement>()
  let queued: number | null = null
  let pending: Element[] = []

  const check = (): void => {
    queued = null
    const roots = pending
    pending = []
    // Styles and layout settle a frame after mount; a lock taken in an effect
    // lands in the same window. Checking synchronously reports every overlay
    // exactly once, wrongly.
    if (heldLock()) return
    const hosts = paneHosts()
    if (hosts.length === 0) return
    for (const root of roots) {
      if (!root.isConnected) continue
      for (const el of offenders(root, hosts)) {
        if (warned.has(el)) continue
        warned.add(el)
        console.error(
          `[overlay-guard] ${describe(el)} is stacked over a browser pane but nothing holds the ` +
            `overlay lock, so it will render BEHIND the page. The pane is a native view; z-index ` +
            `cannot reach it. Call useOverlayLock(<visible>) in this component.`,
          el
        )
      }
    }
  }

  const schedule = (root: Element): void => {
    pending.push(root)
    if (queued !== null) return
    // Two frames: one for layout, one for the effect that takes the lock.
    queued = window.requestAnimationFrame(() => {
      queued = window.requestAnimationFrame(check)
    })
  }

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      for (const node of r.addedNodes) if (node instanceof Element) schedule(node)
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
  schedule(document.body)

  return () => {
    observer.disconnect()
    if (queued !== null) window.cancelAnimationFrame(queued)
  }
}

/**
 * The floating things that open and close by CSS alone: tooltips, the menus
 * under the message box, the usage list. Each of them can reach over a browser
 * pane — a 300px tooltip in a 280px chat column does — and a :hover tooltip
 * is no element arriving, so the watch below would not see it come; these are
 * looked for by name on every pointer move. Everything else is found as it
 * arrives (stacked, below).
 *
 * Something that stays up over a pane (a banner, a toast) holds the lock for
 * as long as it shows, and the page behind it is a photograph for that long:
 * lay such a thing out beside the pane, not over it. The development guard
 * names it.
 */
const FLOATING = [
  '.easy-ctx-tip',
  '.easy-control-menu',
  '.easy-mention-menu',
  '.easy-send-menu',
  '.usage-popover',
  '.board-stage-menu',
  '.sim-menu',
  '.skills-overlay',
  '[role="tooltip"]',
  '[role="menu"]'
].join(',')

function shown(el: HTMLElement): boolean {
  const style = getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden') return false
  // A tooltip fading in is on its way: counting it from the first frame is
  // what gets the pane out of the way before it has finished arriving.
  if (Number(style.opacity) === 0 && !el.matches(':hover') && !el.parentElement?.matches(':hover'))
    return false
  const r = el.getBoundingClientRect()
  return r.width > MIN_OVERLAP && r.height > MIN_OVERLAP
}

/**
 * Anything else stacked over a pane, found as it arrives. The list above is
 * the things that come and go by CSS alone; this is every other element that
 * is positioned, stacked above the page and over a live pane — a dialog, a
 * warning, whatever the next one is. Each new one was a report ("the popup is
 * behind the browser": the permission prompt, the branch menu, the intro, the
 * restart warning) until it was added to a list, so no list: the DOM is
 * watched, and the offenders() rule the development guard warns with is the
 * rule that takes the lock. Elements are kept, not re-found: a mutation scans
 * only what changed, and a tick looks again at the ones already known.
 */
const stacked = new Set<HTMLElement>()

function noteStacked(root: Element, hosts: HTMLElement[] = paneHosts()): void {
  if (hosts.length === 0) return
  for (const el of offenders(root, hosts)) stacked.add(el)
}

function stackedOverPane(): boolean {
  if (stacked.size === 0) return false
  const hosts = paneHosts()
  for (const el of stacked) {
    if (!el.isConnected) {
      stacked.delete(el)
      continue
    }
    if (hosts.length === 0 || !shown(el)) continue
    const style = getComputedStyle(el)
    if (style.position !== 'fixed' && style.position !== 'absolute') continue
    const rect = el.getBoundingClientRect()
    if (hosts.some((h) => !belongsToPane(el, h) && overlaps(rect, h.getBoundingClientRect())))
      return true
  }
  return false
}

/** Whether a floating element is, right now, reaching over a live pane. */
export function floatingOverPane(): boolean {
  const hosts = paneHosts()
  if (hosts.length === 0) return false
  for (const el of document.querySelectorAll<HTMLElement>(FLOATING)) {
    if (!shown(el)) continue
    const rect = el.getBoundingClientRect()
    if (hosts.some((h) => !belongsToPane(el, h) && overlaps(rect, h.getBoundingClientRect())))
      return true
  }
  return stackedOverPane()
}

/**
 * Take the overlay lock by itself whenever a tooltip or menu reaches over a
 * browser pane, and give it back when it has gone.
 *
 * The lock was something each overlay had to remember, and the ones that are
 * not components at all could not: the Memory tooltip, the model menu and the
 * usage list were all drawn behind the page whenever the column they open from
 * was narrower than they are. This looks instead — on the events that can make
 * one appear, and a little after, for the fade.
 */
export function startAutoOverlayLock(enter: () => void, exit: () => void): () => void {
  let held = false
  let frame: number | null = null
  let later: ReturnType<typeof setTimeout> | null = null

  // What changed since the last look. Looked at in the next frame, before it is drawn, not in the
  // observer: that runs between React's commit and everything else that still writes to the page, so
  // measuring there laid the whole window out once more on every click (up to 120 ms with a
  // Conductor's full list on screen, 2026-12-25).
  let changed = new Set<Element>()

  const check = (): void => {
    frame = null
    if (changed.size > 0) {
      const roots = [...changed]
      changed = new Set()
      const hosts = paneHosts()
      if (hosts.length > 0) for (const root of outermost(roots)) noteStacked(root, hosts)
    }
    const over = floatingOverPane()
    if (over === held) return
    held = over
    if (over) enter()
    else exit()
  }
  const schedule = (): void => {
    if (frame === null) frame = window.requestAnimationFrame(check)
    // Again once a fade has run: a tooltip leaving is still there for a moment.
    if (later) clearTimeout(later)
    later = setTimeout(() => {
      later = null
      if (frame === null) frame = window.requestAnimationFrame(check)
    }, 200)
  }

  const observer = new MutationObserver((records) => {
    // What arrived, and what changed its look (a class or style flip is how a
    // dialog kept in the tree is shown): the only places a new overlay can be.
    // Nothing at all without a pane.
    if (hasHosts()) {
      for (const r of records) {
        if (r.type === 'attributes' && r.target instanceof Element) changed.add(r.target)
        for (const node of r.addedNodes) if (node instanceof Element) changed.add(node)
      }
      // No frames come while the window is hidden: the whole page once, not an endless list.
      if (changed.size > MAX_CHANGED) changed = new Set([document.body])
      schedule()
    } else if (held || stacked.size > 0) schedule()
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open']
  })
  noteStacked(document.body)
  const events = ['pointerover', 'pointerout', 'focusin', 'focusout', 'resize'] as const
  for (const e of events) window.addEventListener(e, schedule, true)
  // Never leave the page a photograph, and never leave one behind a dialog
  // that moved: whatever was missed, look again.
  const safety = setInterval(() => {
    if (held || stacked.size > 0) schedule()
  }, 500)

  return () => {
    observer.disconnect()
    for (const e of events) window.removeEventListener(e, schedule, true)
    clearInterval(safety)
    if (later) clearTimeout(later)
    if (frame !== null) window.cancelAnimationFrame(frame)
    if (held) exit()
  }
}
