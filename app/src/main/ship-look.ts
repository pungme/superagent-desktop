/**
 * Ship check's first round through a web app: opens its screens one after the other as a new visitor,
 * takes a picture of each, and opens again whatever looked wrong. No model is in it, so the same page
 * gives the same answer; what it reports as a problem has happened twice. It follows links and presses
 * nothing. The browser comes in as a few functions, so the tests can use one of their own.
 */
import { isFinal, liveHosts } from '../shared/ship-check'

export interface LookBrowser {
  open(url: string): Promise<string>
  /** Runs an expression in the page and gives its value. */
  run(js: string): Promise<unknown>
  /** A small picture of the page as it is now, as a data: address. */
  picture(): Promise<string | undefined>
  /** What the page fetched since `ts`. */
  net(ts: number): { url: string; status?: number; failed?: string }[]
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
  hosts: string[]
  links: { url: string; name: string }[]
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
    hosts: [...new Set(performance.getEntriesByType('resource').filter((e) => /fetch|xmlhttprequest|beacon/.test(e.initiatorType)).map((e) => { try { return new URL(e.name).host } catch { return '' } }).filter(Boolean))].slice(0, 20),
    links: [...document.querySelectorAll('a[href]')].filter((a) => vis(a) && !a.hasAttribute('download')).map((a) => ({ url: a.href, name: say(a.innerText || a.getAttribute('aria-label')) })).slice(0, 200)
  }
})()`

/** A link that would do something when followed is left alone, as is a file. */
const DOES = /(log|sign)-?out|delete|remove|unsubscribe|cancel|checkout\/(pay|confirm)|\/(pay|buy|order|send|publish)(\/|$|\?)|\.(zip|dmg|pdf|exe|pkg|csv|xlsx?|png|jpe?g|svg|mp4)($|\?)/i
const bare = (u: string): string => u.replace(/#(?!\/).*$/, '').replace(/\/$/, '')

/** What is wrong with a page as a visitor would meet it. Warnings in the console are not. */
function signs(p: Seen, url: string, net: ReturnType<LookBrowser['net']>, errors: string[]): Sign[] {
  const out: Sign[] = []
  const status = net.find((n) => bare(n.url) === bare(url))?.status ?? 0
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
  /** For the agent: errors that no visitor sees by themselves, by screen. */
  hints: string[]
}

export async function shipLook(
  b: LookBrowser,
  o: { check: string; start: string; more?: string[]; max?: number; stopped?: () => boolean },
  put: (list: 'screens' | 'problems', x: Screen | Problem) => void
): Promise<Looked> {
  const max = o.max ?? 10
  const origin = new URL(o.start).origin
  const out: Looked = { screens: [], problems: [], live: [], hints: [] }
  const mine = (u: string): boolean => {
    try {
      return new URL(u).origin === origin
    } catch {
      return false
    }
  }
  const queue: { url: string; name: string }[] = [{ url: o.start, name: '' }, ...(o.more ?? []).filter(mine).map((url) => ({ url, name: '' }))]
  const known = new Set(queue.map((x) => bare(x.url)))

  const look = async (url: string): Promise<{ page: Seen; at: string; signs: Sign[]; errors: string[]; net: ReturnType<LookBrowser['net']> } | { error: string }> => {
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
      return { page, at, signs: signs(page, url, net, errors), errors, net }
    } catch (e) {
      return { error: String((e as Error)?.message ?? e).slice(0, 200) }
    }
  }

  for (let n = 0; queue.length && n < max && !o.stopped?.(); n++) {
    const { url, name } = queue.shift()!
    const path = new URL(url).pathname
    const screen: Screen = { id: `${o.check}-s${n + 1}`, check: o.check, name: name || (n ? path : 'Start page'), state: 'trying' }
    put('screens', { ...screen })
    let first = await look(url)
    // A server that is still starting, or a Mac that is busy, gets a second chance.
    if ('error' in first) {
      await b.wait(1500)
      first = await look(url)
    }
    if ('error' in first) {
      Object.assign(screen, { state: 'unopened', why: 'It did not answer, twice.' })
      out.hints.push(`${screen.name}: ${first.error}`)
    } else {
      const { page } = first
      if (!name && page.title && n) screen.name = page.title
      out.live = [...new Set([...out.live, ...liveHosts(page.hosts)])]
      if (!mine(first.at)) Object.assign(screen, { state: 'unopened', why: 'It leads to another site.' })
      else if (n && page.password && bare(first.at) !== bare(url)) Object.assign(screen, { state: 'unopened', why: 'It asks for a sign-in.' })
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
          out.hints.push(`${screen.name}: ${x.status} for ${x.url.slice(0, 120)}`)
        for (const l of page.links) {
          if (!mine(l.url) || known.has(bare(l.url)) || DOES.test(l.url) || isFinal(l.name)) continue
          known.add(bare(l.url))
          queue.push(l)
        }
      }
    }
    out.screens.push(screen)
    put('screens', { ...screen })
  }
  // What was not reached is said, never dropped.
  for (const [i, l] of (o.stopped?.() ? [] : queue.slice(0, 20)).entries()) {
    const s: Screen = { id: `${o.check}-m${i + 1}`, check: o.check, name: l.name || new URL(l.url).pathname, state: 'unopened', why: 'Not reached in the first round.' }
    out.screens.push(s)
    put('screens', s)
  }
  return out
}
