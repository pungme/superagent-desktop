import type { Page } from '@playwright/test'

/**
 * What a narrow window must never do to the Conductor (2026-12-01 review #236, beta.88: at the
 * 800px minimum and at 900–1100 the chat column was squeezed to ~230px, the message box wrapped
 * "M e s s a g e" one letter per line, the approval strip cut Deny off and the compact card's
 * Allow touched its edge). Measured in the page, shared by the fixture spec and the real-data one.
 */
export type NarrowReport = {
  width: number
  /** The Conductor chat column (0 when it is not on screen). */
  chat: number
  /** The agents pane beside it, or the compact agents column (0 when not on screen). */
  agents: number
  /** The page / To-dos beside the chat in the compact layout (0 otherwise). */
  view: number
  /** The narrowest message box on screen (0: none). */
  boxMin: number
  /** An opened agent's chat slot (0: none open). */
  open: number
  /** Main's chat stepped aside for an opened agent in a window too narrow for both. */
  mainAside: boolean
  /** The message box's text area. */
  box: number
  sidebar: number
  /** Buttons cut by an ancestor that clips, or whose own text overflows without an ellipsis. */
  clipped: string[]
  /** Text squeezed into a column a few letters wide (one word or letter per line). */
  squeezed: string[]
}

export async function narrowReport(page: Page): Promise<NarrowReport> {
  return page.evaluate(() => {
    const seen = (el: Element): boolean => {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return false
      for (let a: Element | null = el; a; a = a.parentElement) {
        const s = getComputedStyle(a)
        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05)
          return false
        // Inside a column kept mounted at no width (Main stepped aside, a floating chat): unseen.
        if (a !== el && s.overflow !== 'visible' && a.getBoundingClientRect().width < 1) return false
      }
      return true
    }
    const name = (el: Element): string => {
      const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
      const cls = (el.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')
      const id = el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? ''
      return `${el.tagName.toLowerCase()}.${cls}[${id}] "${t}"`
    }
    const width = (sel: string): number => {
      const el = [...document.querySelectorAll(sel)].find(seen)
      return el ? Math.round(el.getBoundingClientRect().width) : 0
    }
    const root = document.querySelector('.settings-page') ?? document.body
    const scope = [...document.querySelectorAll('.content, .settings-page')]
    const scopeEls = scope.length ? scope : [root]
    const clipped: string[] = []
    const squeezed: string[] = []
    const ellipsized = (el: Element): boolean =>
      [el, ...el.querySelectorAll('*')].some(
        (x) => getComputedStyle(x).textOverflow === 'ellipsis'
      )
    for (const sc of scopeEls)
      for (const b of sc.querySelectorAll('button, [role=button]')) {
        if (!seen(b)) continue
        const r = b.getBoundingClientRect()
        // Its own words run past its edge, with no ellipsis to say so.
        const own = b as HTMLElement
        if (own.scrollWidth > own.clientWidth + 1 && !ellipsized(b)) {
          const s = getComputedStyle(b)
          if (s.overflowX !== 'visible' || own.scrollWidth - own.clientWidth > 2)
            clipped.push(`${name(b)} overflows itself by ${own.scrollWidth - own.clientWidth}px`)
        }
        // Cut by a clipping ancestor (a sideways scroller is a choice, not a clip).
        for (let a = b.parentElement; a && a !== document.body; a = a.parentElement) {
          const s = getComputedStyle(a)
          if (s.overflowX === 'visible') continue
          const scrolls =
            (s.overflowX === 'auto' || s.overflowX === 'scroll') && a.scrollWidth > a.clientWidth + 1
          if (scrolls) break
          const ar = a.getBoundingClientRect()
          if (r.right > ar.right + 1 || r.left < ar.left - 1) {
            clipped.push(
              `${name(b)} cut by ${name(a).slice(0, 60)} (${Math.round(r.left)}–${Math.round(r.right)} vs ${Math.round(ar.left)}–${Math.round(ar.right)})`
            )
            break
          }
        }
      }
    // A text a few letters wide over several lines: the "M e s s a g e" look.
    for (const sc of scopeEls)
      for (const el of sc.querySelectorAll('*')) {
        const own = [...el.childNodes]
          .filter((n) => n.nodeType === 3)
          .map((n) => n.textContent ?? '')
          .join('')
          .trim()
        if (own.length < 8 || !own.includes(' ') || !seen(el)) continue
        const s = getComputedStyle(el)
        if (s.whiteSpace === 'nowrap' || s.whiteSpace === 'pre') continue
        const fs = parseFloat(s.fontSize) || 13
        const r = el.getBoundingClientRect()
        if (r.width < fs * 4.5 && r.height > fs * 3.6) squeezed.push(`${name(el)} ${Math.round(r.width)}px wide`)
      }
    // An agent card's title keeps its own line (2026-12-04: "Re…", "Bir…" beside the id pill, the
    // progress pill and the badges): a long title shows at least ~12 characters, never a few letters.
    for (const t of document.querySelectorAll('.cd-tree.compact .cr-title, .cd-tree.cards.compact .cr-title')) {
      if (!seen(t)) continue
      const w = t.getBoundingClientRect().width
      if ((t.textContent ?? '').trim().length >= 24 && w < 85)
        squeezed.push(`${name(t)} card title ${Math.round(w)}px wide (under ~12 characters)`)
    }
    const ta = [...document.querySelectorAll('textarea')].find(
      (t) => seen(t) && t.closest('.split-main.conductor, .split-side-chat.cd-beside')
    )
    return {
      width: window.innerWidth,
      chat: width('.split-main.conductor > .split-side-chat, .split-side-chat.cd-beside'),
      agents: width('.split-main.conductor > .split-side.desk, .cd-compact-col'),
      view: [...document.querySelectorAll('.split-side-chat.cd-beside')].some(seen)
        ? width('.split-main:not(.conductor) > .split-side.desk')
        : 0,
      box: ta ? Math.round(ta.getBoundingClientRect().width) : 0,
      // Every message box on screen (Main's, an opened agent's docked chat): the narrowest one.
      // A placeholder is no text node, so the squeeze check above cannot see "Messag / e" (#245).
      boxMin: (() => {
        const ws = [...document.querySelectorAll('textarea')]
          .filter((t) => seen(t) && t.closest('.content'))
          .map((t) => Math.round(t.getBoundingClientRect().width))
        return ws.length ? Math.min(...ws) : 0
      })(),
      open: width('.oa-chat-slot'),
      mainAside: !!document.querySelector('.split-side-chat[data-aside="true"]'),
      sidebar: width('.sidebar'),
      clipped: [...new Set(clipped)],
      squeezed: [...new Set(squeezed)]
    }
  })
}

/** Sets the window's outer width (height 900) and waits until the layout has settled. */
export async function sizeWindow(
  app: import('@playwright/test').ElectronApplication,
  page: Page,
  w: number
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.isVisible() !== undefined)!
    win.setSize(w, 900)
  }, w)
  let last = ''
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(250)
    const now = await page.evaluate(() =>
      [...document.querySelectorAll('.sidebar, .split-side-chat, .split-side.desk, .settings-page')]
        .map((e) => Math.round(e.getBoundingClientRect().width))
        .join(',') + `|${window.innerWidth}`
    )
    if (now === last) break
    last = now
  }
  await page.waitForTimeout(400)
}

/** The sidebar is see-through (vibrancy): give the window the backdrop it has on a Mac. */
export async function backdrop(page: Page, dark: boolean): Promise<void> {
  await page.evaluate((d) => {
    document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
    let s = document.getElementById('narrow-backdrop')
    if (!s) {
      s = document.createElement('style')
      s.id = 'narrow-backdrop'
      document.head.appendChild(s)
    }
    s.textContent = `html,body{background:${d ? '#26272e' : '#ececef'}!important}`
  }, dark)
  await page.waitForTimeout(350)
}
