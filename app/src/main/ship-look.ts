/**
 * Ship check's first round through a web app: opens its screens one after the other as a new visitor,
 * takes a picture of each, and opens again whatever looked wrong. No model is in it, so the same page
 * gives the same answer; what it reports as a problem has happened twice. It follows links and presses
 * nothing. The browser comes in as a few functions, so the tests can use one of their own.
 */
import { liveHosts } from '../shared/ship-check'
import { isFinal, linkStop, plainAddress } from '../shared/ship-limits'

export interface LookBrowser {
  open(url: string): Promise<string>
  /** Runs an expression in the page, in a world its own scripts cannot reach, and gives its value. */
  run(js: string): Promise<unknown>
  /** A small picture of the page as it is now, as a data: address. */
  picture(): Promise<string | undefined>
  /** What the page fetched since `ts`. */
  net(ts: number): { url: string; status?: number; failed?: string }[]
  /** The last answer for the page itself, after every redirect: its status. */
  status(): number
  /** What was held back since `ts` (main/ship-session.ts). */
  held(ts: number): { what: string; host: string; kind: string }[]
  /** Where the page gets data from. */
  hosts(): string[]
  /** Errors nobody caught, since `ts`. */
  errors(ts: number): string[]
  wait(ms: number): Promise<void>
}
export interface Screen {
  id: string
  check: string
  name: string
  state: 'trying' | 'fine' | 'problem' | 'unopened'
  why?: string
  picture?: string
}
export interface Problem {
  id: string
  check: string
  screen: string
  title: string
  meets: string
  steps: string[]
  weight: 'stops' | 'small'
  tries: number
  seen: number
  picture?: string
}
interface Sign {
  key: string
  weight: Problem['weight']
  title: (name: string) => string
  meets: string
}
interface Seen {
  title: string
  text: number
  things: number
  broken: string[]
  wide: number
  password: boolean
  links: { url: string; name: string; main: boolean }[]
}

/** Read in the page. Only numbers, short names and addresses leave it. */
const READ = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' }
  const say = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
  return {
    title: say(document.querySelector('h1')?.innerText || document.title),
    text: (document.body?.innerText || '').trim().length,
    things: [...document.querySelectorAll('img,svg,canvas,video,input,button')].filter(vis).length,
    broken: [...document.images].filter((i) => i.complete && !i.naturalWidth && i.getAttribute('src') && i.loading !== 'lazy').map((i) => say(i.alt || i.getAttribute('src').split('/').pop())).slice(0, 5),
    wide: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    password: [...document.querySelectorAll('input[type=password]')].some(vis),
    links: [...document.querySelectorAll('a[href]')].filter(vis).map((a) => ({ url: a.href, name: say(a.innerText || a.getAttribute('aria-label')), main: !!a.closest('nav,header,[role=navigation]') })).slice(0, 200)
  }
})()`

const bare = (u: string): string => u.replace(/#(?!\/).*$/, '').replace(/\/$/, '')

/** What is wrong with a page as a visitor would meet it. Warnings in the console are not. */
function signs(p: Seen, status: number, errors: string[]): Sign[] {
  const out: Sign[] = []
  if (status >= 400)
    out.push({ key: 'status', weight: 'stops', title: (n) => `“${n}” does not open`, meets: `The page answers with an error (${status}) instead of its content.` })
  else if (!p.text && !p.things)
    out.push({ key: 'blank', weight: 'stops', title: (n) => `“${n}” stays empty`, meets: errors.length ? 'Nothing appears on the page: it stops with an error while it loads.' : 'Nothing appears on the page.' })
  if (p.broken.length)
    out.push({ key: 'pictures', weight: 'small', title: (n) => `Missing pictures on “${n}”`, meets: `${p.broken.length === 1 ? 'A picture does' : `${p.broken.length} pictures do`} not load: ${p.broken.join(', ')}.` })
  if (p.wide > 8)
    out.push({ key: 'wide', weight: 'small', title: (n) => `“${n}” is wider than the window`, meets: `The page can be moved sideways by ${p.wide} points, and its right edge is cut off.` })
  return out
}

export interface Looked {
  screens: Screen[]
  problems: Problem[]
  /** Hosts its data comes from that may be real. */
  live: string[]
  /** The pages it opened or would have, by address. */
  pages: string[]
  /** Links that were left alone, for "Not checked". */
  left: { what: string; why: string }[]
  /** For the agent: errors that no visitor sees by themselves, by screen. */
  hints: string[]
}

export async function shipLook(
  b: LookBrowser,
  o: { check: string; start: string; more?: string[]; max?: number; live?: boolean; stopped?: () => boolean },
  put: (list: 'screens' | 'problems', x: Screen | Problem) => void
): Promise<Looked> {
  const max = o.max ?? 10
  let origin = new URL(o.start).origin
  const from = Date.now()
  let slow = 0
  const out: Looked = { screens: [], problems: [], live: [], left: [], pages: [], hints: [] }
  const mine = (u: string): boolean => {
    try {
      return new URL(u).origin === origin
    } catch {
      return false
    }
  }
  // Of a live app only what a visitor's own first step leads to: no address the agent thought of.
  const queue: { url: string; name: string }[] = [{ url: o.start, name: '' }, ...(o.live ? [] : (o.more ?? [])).filter((u) => mine(u) && !linkStop(u)).map((url) => ({ url, name: '' }))]
  const leave = (what: string, why: string): void => {
    if (!out.left.some((x) => x.what === what)) out.left.push({ what, why })
  }
  const known = new Set(queue.map((x) => bare(x.url)))

  const look = async (url: string): Promise<{ page: Seen; at: string; signs: Sign[]; errors: string[]; net: ReturnType<LookBrowser['net']>; held: ReturnType<LookBrowser['held']> } | { error: string; why?: string }> => {
    const ts = Date.now()
    try {
      const at = await b.open(url)
      // Until it has something to show, but a page that never does is not waited for long.
      let page = (await b.run(READ)) as Seen
      for (let i = 0; i < 8 && !page.text && !page.things; i++) {
        await b.wait(300)
        page = (await b.run(READ)) as Seen
      }
      // Late text belongs in the picture: it has settled once nothing new came for a while.
      for (let quiet = 0, i = 0; quiet < 3 && i < 12; i++) {
        await b.wait(400)
        const now = (await b.run(READ)) as Seen
        quiet = now.text === page.text && now.things === page.things ? quiet + 1 : 0
        page = now
      }
      const net = b.net(ts)
      const errors = b.errors(ts)
      return { page, at, signs: signs(page, b.status(), errors), errors, net, held: b.held(ts) }
    } catch (e) {
      // That it is a file is known a moment after the page gave up.
      await b.wait(300)
      const held = b.held(ts)
      const late = !!(e as { slow?: boolean })?.slow
      if (late) slow++
      const why = held.some((h) => h.kind === 'file') ? 'It is a file, not a screen.' : held.some((h) => h.kind === 'page') ? 'It leads to another site.' : late ? 'It did not finish loading.' : undefined
      return { error: String((e as Error)?.message ?? e).slice(0, 200), ...(why ? { why } : {}) }
    }
  }

  // Pages that never end do not hold the others up for long, and the whole round has an end.
  for (let n = 0; queue.length && n < max && slow < 4 && Date.now() - from < 200_000 && !o.stopped?.(); n++) {
    const { url, name } = queue.shift()!
    const path = new URL(url).pathname
    out.pages.push(url)
    const screen: Screen = { id: `${o.check}-s${n + 1}`, check: o.check, name: name || (n ? path : 'Start page'), state: 'trying' }
    put('screens', { ...screen })
    let first = await look(url)
    // A server that is still starting, or a Mac that is busy, gets a second chance.
    if ('error' in first && !/file|another/.test(first.why ?? '')) {
      await b.wait(1500)
      if (!o.stopped?.()) first = await look(url)
    }
    if (o.stopped?.()) break
    if ('error' in first) {
      Object.assign(screen, { state: 'unopened', why: first.why ?? 'It did not answer, twice.' })
      out.hints.push(`${screen.name}: ${first.error}`)
    } else {
      const { page } = first
      // The given address may have sent on to the app's real one (www, https).
      if (!n) origin = new URL(first.at).origin
      if (!name && page.title && n) screen.name = page.title
      out.live = [...new Set([...out.live, ...liveHosts(b.hosts())])]
      if (!mine(first.at)) Object.assign(screen, { state: 'unopened', why: 'It leads to another site.' })
      else if (n && page.password && bare(first.at) !== bare(url)) Object.assign(screen, { state: 'unopened', why: 'It asks for a sign-in.' })
      // Empty because of our own limit is no fault of the app.
      else if (first.held.some((h) => h.kind === 'own' || h.kind === 'other') && first.signs.some((s) => s.key === 'blank'))
        Object.assign(screen, { state: 'unopened', why: 'It shows nothing before it has sent something, and a check held that back.' })
      else {
        screen.picture = await b.picture().catch(() => undefined)
        screen.state = 'fine'
        if (first.signs.length) {
          const met = screen.picture
          const again = await look(url)
          const picture = 'error' in again ? undefined : ((await b.picture().catch(() => undefined)) ?? screen.picture)
          // The second visit was right: that is how the screen looks.
          if (!('error' in again) && !again.signs.length && picture) screen.picture = picture
          for (const s of first.signs) {
            const back = !('error' in again) && again.signs.some((x) => x.key === s.key)
            const label = screen.name === path ? path : screen.name
            const p: Problem = {
              id: `${screen.id}-${s.key}`,
              check: o.check,
              screen: screen.id,
              title: s.title(label),
              meets: s.meets,
              steps: [path === '/' ? 'Open the start page' : label === path ? `Open ${path}` : `Open “${label}” (${path})`],
              weight: s.weight,
              tries: 2,
              seen: back ? 2 : 1,
              // Seen once: the picture of that one time.
              ...((back ? picture : met) ? { picture: back ? picture : met } : {})
            }
            out.problems.push(p)
            put('problems', p)
            if (back && s.weight === 'stops') Object.assign(screen, { state: 'problem', why: p.title, ...(picture ? { picture } : {}) })
          }
        }
        for (const e of first.errors.slice(0, 2)) out.hints.push(`${screen.name}: error in the page: ${e.replace(/\s+/g, ' ').slice(0, 160)}`)
        for (const x of first.net.filter((x) => (x.status ?? 0) >= 400 && bare(x.url) !== bare(url)).slice(0, 3))
          out.hints.push(`${screen.name}: ${x.status} for ${plainAddress(x.url).slice(0, 120)}`)
        for (const l of page.links) {
          if (!mine(l.url) || known.has(bare(l.url))) continue
          known.add(bare(l.url))
          const what = l.name || plainAddress(l.url).slice(origin.length)
          const stop = linkStop(l.url) ?? (isFinal(l.name) ? 'acts' : null)
          if (stop) leave(what, stop === 'file' ? 'It is a file, not a screen.' : 'Opening it may change something.')
          else if (o.live && (new URL(l.url).search || !l.main)) leave(what, 'Of a live app only the pages of its main navigation are opened.')
          else queue.push(l)
        }
      }
    }
    if (o.stopped?.()) break
    out.screens.push(screen)
    put('screens', { ...screen })
  }
  // What was not reached is said, never dropped.
  out.pages.push(...queue.map((l) => l.url))
  if (queue.length > 20 && !o.stopped?.()) leave(`${queue.length - 20} more pages`, 'Not reached in the first round.')
  for (const [i, l] of (o.stopped?.() ? [] : queue.slice(0, 20)).entries()) {
    const s: Screen = { id: `${o.check}-m${i + 1}`, check: o.check, name: l.name || new URL(l.url).pathname, state: 'unopened', why: slow >= 4 ? 'Too many pages did not finish loading.' : 'Not reached in the first round.' }
    out.screens.push(s)
    put('screens', s)
  }
  return out
}
