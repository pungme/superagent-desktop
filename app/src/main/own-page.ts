import { net, type Session, type WebContents } from 'electron'
import { openRefusal, requestRefusal } from '../shared/invoices'
import { MAX_FILE } from './invoice-mime'
import { onPageRequest } from './page-requests'

/**
 * A pane while "Get my invoices" looks at one company's site in it. Superagent only loads addresses there and
 * presses nothing. While it is held, whatever the page itself tries: nothing leaves it but plain reads (no POST, no
 * socket), it goes nowhere but that company's site, no window opens and no file comes. The rule is `requestRefusal`
 * (shared/invoices.ts), asked for every request and every hop of a redirect. A page that is loaded here can start no
 * worker (`worker-src 'none'` on it), since a shared or service worker outlives the page and its requests name no page.
 * Not covered: a service worker the site put into this browser on an earlier, ordinary visit. It is the person's
 * browser's, so it is not removed; it may answer for the site and send by itself, now and after Stop, as on any visit.
 * Let go, it is an ordinary pane again: its windows and downloads are browser.ts's and page-downloads.ts's.
 */
export interface Hold {
  readonly site: string
  /** What the page wanted to send and could not. */
  kept: number
  /** Where it was sent off to, when that is not the company's site. */
  off?: string
}
const held = new Map<number, Hold>()
const leaving = new Map<number, Promise<void>>()
const watched = new Map<Session, { n: number; off: () => void }>()

export const isHeld = (wc: WebContents | null | undefined): boolean => !!wc && held.has(wc.id)

export async function holdPage(wc: WebContents, site: string): Promise<Hold> {
  await leaving.get(wc.id)
  const h: Hold = { site, kept: 0 }
  const had = held.has(wc.id)
  held.set(wc.id, h)
  if (had) return h
  const ses = wc.session
  const w = watched.get(ses)
  if (w) w.n++
  else {
    let off: (() => void) | undefined
    try {
      off = onPageRequest(ses, stops, true)
      ses.webRequest.onHeadersReceived(noWorkers)
    } catch (e) {
      // Nobody would hold it: then it is not held, and nothing is opened in it.
      off?.()
      held.delete(wc.id)
      throw e
    }
    watched.set(ses, { n: 1, off })
  }
  const id = wc.id
  wc.once('destroyed', () => drop(id, ses))
  return h
}
function stops(d: Electron.OnBeforeRequestListenerDetails): boolean {
  // A page's worker has no page of its own: then every site that is being looked at counts.
  const mine = d.webContentsId === undefined ? [...held.values()] : [held.get(d.webContentsId)].filter((h) => !!h)
  for (const h of mine) {
    const no = requestRefusal({ method: d.method, type: d.resourceType, url: d.url, from: d.referrer, page: d.webContentsId !== undefined }, h.site)
    if (!no) continue
    if (no === 'sends') h.kept++
    else h.off = URL.canParse(d.url) ? new URL(d.url).hostname : d.url.slice(0, 80)
    return true
  }
  return false
}
/** One more policy beside the page's own: both hold. On every answer, since a page also comes by <object>, <embed> or under another type. */
function noWorkers(d: Electron.OnHeadersReceivedListenerDetails, answer: (r: Electron.HeadersReceivedResponse) => void): void {
  if (d.webContentsId === undefined || !held.has(d.webContentsId)) return answer({})
  const h = { ...d.responseHeaders }
  const key = Object.keys(h).find((k) => k.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy'
  h[key] = [...(h[key] ?? []), "worker-src 'none'"]
  answer({ responseHeaders: h })
}
function drop(id: number, ses: Session): void {
  if (!held.delete(id)) return
  const w = watched.get(ses)
  if (!w || --w.n > 0) return
  watched.delete(ses)
  w.off()
  ses.webRequest.onHeadersReceived(null)
}
/** The site's page goes first, then the hold: no page of it is left running without it, and it could start no worker. */
export function letGo(wc: WebContents): Promise<void> {
  const { id } = wc
  if (!held.has(id)) return Promise.resolve()
  const had = leaving.get(id)
  if (had) return had
  const p = (async () => {
    const ses = wc.isDestroyed() ? undefined : wc.session
    if (ses) {
      wc.stop()
      await wc.loadURL('about:blank').catch(() => undefined)
      // It would not go: the pane itself goes, and the next one is a new one.
      if (!wc.isDestroyed() && wc.getURL() !== 'about:blank' && wc.getURL() !== '') wc.close()
      drop(id, ses)
    }
    leaving.delete(id)
  })()
  leaving.set(id, p)
  return p
}

/** A file or a window a held page wants to give by itself. True: refused here, nobody else needs to look. */
export function refuseDownload(event: { preventDefault: () => void }, wc: WebContents | undefined): boolean {
  if (!isHeld(wc)) return false
  event.preventDefault()
  return true
}

/**
 * One file, fetched by Superagent itself with the browser's sign-ins: a plain GET, each hop of it on the company's
 * own site, into memory and never more than one paper's size. It is no page's download, so it meets no save window
 * and no row, and no download of a page can be taken for it.
 */
export function fetchFile(ses: Session, url: string, o: { site: string; from: string; signal: AbortSignal; ms?: number }): Promise<{ data: Buffer; from: string } | { why: string }> {
  return new Promise((resolve) => {
    const no = o.signal.aborted ? 'Stopped.' : openRefusal(url, [o.site])
    if (no) return resolve({ why: no })
    let at = url
    const req = net.request({ url, method: 'GET', session: ses, useSessionCookies: true, redirect: 'manual' })
    let over = false
    const done = (r: { data: Buffer; from: string } | { why: string }): void => {
      if (over) return
      over = true
      clearTimeout(timer)
      o.signal.removeEventListener('abort', stop)
      if ('why' in r) req.abort()
      resolve(r)
    }
    const stop = (): void => done({ why: 'Stopped.' })
    const timer = setTimeout(() => done({ why: 'No file came.' }), o.ms ?? 40_000)
    o.signal.addEventListener('abort', stop, { once: true })
    if (/^https?:/i.test(o.from)) req.setHeader('Referer', o.from)
    req.on('redirect', (_status, method, to) => {
      const why = method === 'GET' ? openRefusal(to, [o.site]) : 'It wants something sent.'
      if (why) return done({ why: `The link leads on to somewhere else. ${why}` })
      at = to
      req.followRedirect()
    })
    req.on('response', (res) => {
      if (res.statusCode !== 200) return done({ why: `Their site answered with ${res.statusCode} instead of a file.` })
      const parts: Buffer[] = []
      let size = 0
      res.on('data', (b) => {
        size += b.length
        if (size > MAX_FILE) return done({ why: 'That file is too big (over 20 MB).' })
        parts.push(b)
      })
      res.on('end', () => done({ data: Buffer.concat(parts), from: at }))
      res.on('error', () => done({ why: 'The download stopped before it was done.' }))
      res.on('aborted', () => done({ why: 'The download stopped before it was done.' }))
    })
    req.on('error', () => done({ why: 'The download stopped before it was done.' }))
    req.on('abort', () => done({ why: 'The download stopped before it was done.' }))
    req.end()
  })
}
