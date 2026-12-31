import { BrowserWindow, WebContentsView, type WebContents, type WebPreferences } from 'electron'
import { popupAddress } from '../shared/site-address'

/**
 * A page's small window ("Continue with …"), under a bar of ours that names the site it is on. The window's
 * own page is the bar; the site is a view below it, so it cannot draw over the bar, set its words or the
 * window's title, or cover it with full screen.
 */
export const POPUP_BAR = 38

/** How the site's part must be made (the window.open handler gives it to Electron). */
export const popupPagePreferences: WebPreferences = {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  // Full screen stays inside the view, below the bar.
  disableHtmlFullscreenWindowResize: true
}

const BAR = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Pop-up</title><style>
:root{color-scheme:light dark;--bg:#f3f3f5;--text:#1d1d1f;--soft:#6e6e73;--line:rgba(0,0,0,.1);--bad:#c5221f}
@media (prefers-color-scheme:dark){:root{--bg:#1e1f24;--text:#f2f2f4;--soft:#a1a1a8;--line:rgba(255,255,255,.1);--bad:#ff8a80}}
body{margin:0;background:var(--bg)}
header{box-sizing:border-box;height:${POPUP_BAR}px;display:flex;align-items:center;gap:8px;padding:0 14px;border-bottom:1px solid var(--line);font:13px/1 -apple-system,system-ui,sans-serif;color:var(--text);cursor:default;user-select:none}
svg{flex:none;fill:none;stroke:var(--soft);stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.open svg{stroke:var(--bad)}
#say{flex:none;color:var(--bad)}
#say:empty{display:none}
/* Cut at its beginning: the end of a site's name says whose it is. */
#site{flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;direction:rtl;font-weight:600;line-height:1.4}
#path{flex:1 100 0;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--soft);line-height:1.4;margin-left:-8px}
</style><header id="bar" role="status"><svg id="lock" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3.2" y="7" width="9.6" height="6.4" rx="1.6"/><path id="bow"/></svg><span id="say"></span><span id="site"><bdi id="name" dir="ltr"></bdi></span><span id="path"></span></header>`

/** Runs in the bar, with words main worked out; text only, never markup. */
const DRAW = `(a) => {
  const $ = (id) => document.getElementById(id)
  $('bar').className = a.connection ?? ''
  $('lock').style.display = a.connection ? '' : 'none'
  $('bow').setAttribute('d', a.connection === 'open' ? 'M5.4 7V4.8a2.6 2.6 0 0 1 5-1' : 'M5.4 7V4.8a2.6 2.6 0 0 1 5.2 0V7')
  $('say').textContent = a.connection === 'open' ? 'Not secure' : ''
  $('name').textContent = a.site
  $('path').textContent = a.path
}`

export function openPopupWindow(o: {
  parent: BrowserWindow
  width: number
  height: number
  show: boolean
  /** The site the opener was on, for a pop-up that has no address yet. */
  openedBy: string
  /** Where it goes, and in whose cookies: the browser's own session, with its questions and guards. */
  url: string
  partition: string
  /**
   * The page Electron made for window.open; it keeps the link to its opener, and Electron loads it. For a
   * Shift-click there is none, and then loading is ours.
   */
  contents?: WebContents
  /** Before it loads anything. `changed`: a sign-in question came, went or is another, so the bar is written again. */
  wire: (window: BrowserWindow, page: WebContents, changed: () => void) => void
  /** The site of the sign-in question on screen ('' for a proxy's on no site); null: none (browser-http-auth.ts). */
  asks?: (page: WebContents) => string | null
  /** The window came to the front: gives the keyboard to the site, or to a question over it. */
  focus?: (window: BrowserWindow, page: WebContents) => void
}): WebContents {
  const window = new BrowserWindow({
    width: o.width,
    height: o.height + POPUP_BAR,
    parent: o.parent,
    show: o.show,
    autoHideMenuBar: true,
    title: 'Pop-up',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  })
  const view = new WebContentsView(
    o.contents
      ? { webContents: o.contents }
      : { webPreferences: { ...popupPagePreferences, partition: o.partition } }
  )
  const page = view.webContents
  view.setBackgroundColor('#ffffff')
  window.contentView.addChildView(view)
  const fit = (): void => {
    if (window.isDestroyed()) return
    const { width, height } = window.getContentBounds()
    view.setBounds({ x: 0, y: POPUP_BAR, width, height: Math.max(0, height - POPUP_BAR) })
  }
  fit()
  window.on('resize', fit)

  // The bar is ours: it goes nowhere and opens nothing, also not with a file dropped on it.
  const bar = window.webContents
  bar.on('will-navigate', (e) => e.preventDefault())
  bar.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.on('page-title-updated', (e) => e.preventDefault())
  let ready = false
  const say = (): void => {
    if (!ready || window.isDestroyed() || page.isDestroyed()) return
    // The address the page is on, not one it is on its way to. While a sign-in is asked for, only the site that
    // asks: any other name beside the question would vouch for it. No site at all: no name.
    const asks = o.asks?.(page) ?? null
    const a = asks === '' ? { site: '', path: '', connection: null } : popupAddress(asks ?? page.getURL(), o.openedBy)
    window.setTitle(a.site || 'Pop-up')
    bar.executeJavaScript(`(${DRAW})(${JSON.stringify(a)})`).catch(() => {})
  }
  page.on('did-navigate', say)
  page.on('did-navigate-in-page', say)
  void bar
    .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(BAR))
    .then(() => {
      ready = true
      say()
    })
    .catch(() => {})

  // The person came to this window: what they type is for the site (the window already has the keyboard).
  window.on('focus', () => !page.isDestroyed() && (o.focus ? o.focus(window, page) : page.focus()))
  page.once('destroyed', () => !window.isDestroyed() && window.close())
  window.once('closed', () => !page.isDestroyed() && page.close())
  o.wire(window, page, say)
  if (!o.contents) page.loadURL(o.url).catch(() => {})
  return page
}
