/**
 * Ship check's first round through a web app: opens its screens one after the other as a new visitor,
 * takes a picture of each, and opens again whatever looked wrong. No model is in it, so the same page
 * gives the same answer; what it reports as a problem has happened twice. It follows links and presses
 * nothing. The browser comes in as a few functions, so the tests can use one of their own.
 */
import { isSide, liveHosts } from '../shared/ship-check'
import { bare, type Fault } from './ship-ledger'
import { isFinal, isLogOut, isLogOutAddress, linkStop, plainAddress } from '../shared/ship-limits'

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
  /** Notes what the open page has to press, fill in and follow. */
  see(): Promise<void>
  /** Waits, up to a limit, for what the page asked for. True: there was something to wait for. */
  settle(): Promise<boolean>
  /** Scrolls to the end of the page and back. */
  walk(): Promise<void>
  /** Errors Superagent saw since the last time it was asked. */
  faults(): Fault[]
  /** What the page wrote as an error, since `ts`. */
  errors(ts: number): string[]
  wait(ms: number): Promise<void>
  /** Time that went by while the person was asked something, in all. */
  waited(): number
  /** What stands at a file's address, asked without fetching it: null when it is there. */
  file(url: string): Promise<string | null>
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
  /** Links beyond the first 200. */
  more: number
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
    more: Math.max(0, document.querySelectorAll('a[href]').length - 200),
    links: [...document.querySelectorAll('a[href]:not([href^="javascript:"])')].filter(vis).map((a) => ({ url: a.href, name: say(a.innerText || a.getAttribute('aria-label')), main: !!a.closest('nav,header,[role=navigation]') })).slice(0, 200)
  }
})()`

const saysOf = (all: Fault[]): string => [...new Set(all.map((f) => f.says))].slice(0, 3).join(' ')
/** Held back by the check itself, and no counting service. */
const ours = (h: { host: string; kind: string }): boolean => /^(own|other|socket|near)$/.test(h.kind) && !isSide(h.host)
/** What is wrong with a page as a visitor would meet it. Warnings in the console are not. */
function signs(p: Seen, status: number, errors: string[], faults: Fault[]): Sign[] {
  const out: Sign[] = []
  if (status >= 400)
    out.push({ key: 'status', weight: 'stops', title: (n) => `“${n}” does not open`, meets: `The page answers with an error (${status}) instead of its content.` })
  else if (!p.text && !p.things)
    out.push({ key: 'blank', weight: 'stops', title: (n) => `“${n}” stays empty`, meets: errors.length ? 'Nothing appears on the page: it stops with an error while it loads.' : 'Nothing appears on the page.' })
  // Every one counts, each time: a page that looks fine and says "could not load" is not.
  const [data, script] = (['data', 'script'] as const).map((k) => faults.filter((f) => f.kind === k))
  if (data.length) out.push({ key: 'behind', weight: 'stops', title: (n) => `Something behind “${n}” failed`, meets: saysOf(data) })
  if (script.length) out.push({ key: 'script', weight: 'stops', title: (n) => `“${n}” runs into an error`, meets: saysOf(script) })
  if (p.broken.length)
    out.push({ key: 'pictures', weight: 'small', title: (n) => `Missing pictures on “${n}”`, meets: `${p.broken.length === 1 ? 'A picture does' : `${p.broken.length} pictures do`} not load: ${p.broken.join(', ')}.` })
  if (p.wide > 8)
    out.push({ key: 'wide', weight: 'small', title: (n) => `“${n}” is wider than the window`, meets: `The page can be moved sideways by ${p.wide} points, and its right edge is cut off.` })
  return out
}

const decodeURIComponentSafe = (s: string): string => {
  try {
    return decodeURIComponent(s).slice(0, 60)
  } catch {
    return s.slice(0, 60)
  }
}
/** Left alone on purpose, from a closed list that is written here and nowhere else: this, and files that are there. */
export const LOG_OUT = { what: 'Log out', why: 'It is left alone on purpose, or the check would be signed out.', aside: true } as const

export interface Looked {
  screens: Screen[]
  problems: Problem[]
  /** Hosts its data comes from that may be real. */
  live: string[]
  /** The pages it opened or would have, by address. */
  pages: string[]
  /** Links that were left alone, for "Not checked". */
  left: { what: string; why: string; aside?: true }[]
  /** Addresses it opened, queued or named: nothing else speaks for them. */
  known: string[]
  /** The errors it reported, by kind and what. */
  met: string[]
  /** Errors that came after a page was done with. */
  late: Fault[]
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
  const from = Date.now() - b.waited()
  let slow = 0
  const out: Looked = { screens: [], problems: [], live: [], left: [], known: [], met: [], late: [], pages: [], hints: [] }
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
  const files = new Map<string, string>()
  const known = new Set(queue.map((x) => bare(x.url)))

  type Good = { page: Seen; at: string; signs: Sign[]; errors: string[]; faults: Fault[]; net: ReturnType<LookBrowser['net']>; held: ReturnType<LookBrowser['held']>; picture?: string }
  type Visit = Good | { error: string; why?: string }
  const look = async (url: string): Promise<Visit> => {
    const ts = Date.now()
    out.late.push(...b.faults())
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
      if (await b.settle()) page = (await b.run(READ)) as Seen
      const picture = await b.picture().catch(() => undefined)
      await b.see()
      await b.walk()
      const net = b.net(ts)
      const errors = b.errors(ts)
      const held = b.held(ts)
      const faults = b.faults()
      out.met.push(...faults.map((f) => `${f.kind} ${f.what}`))
      // Named by the round itself, so the second look at the end does not name it again.
      if (!page.text && !page.things && b.status() < 400) out.met.push(`page ${plainAddress(at)} empty`)
      // What stops after something was held back may be the check's doing.
      const doubt = held.some(ours) ? faults.filter((f) => f.soft && f.kind !== 'console') : []
      return { page, at, signs: signs(page, b.status(), errors, faults.filter((f) => !doubt.includes(f))), errors, net, held, faults: faults.map((f) => (doubt.includes(f) ? { ...f, kind: 'maybe', says: `${f.says} It came after the check held something back.` } : f)), picture }
    } catch (e) {
      // That it is a file is known a moment after the page gave up.
      await b.wait(300)
      b.faults()
      const held = b.held(ts)
      const late = !!(e as { slow?: boolean })?.slow
      if (late) slow++
      const why = held.some((h) => h.kind === 'file') ? 'It is a file, not a screen.' : held.some((h) => h.kind === 'page') ? 'It leads to another site.' : late ? 'It did not finish loading.' : undefined
      return { error: String((e as Error)?.message ?? e).slice(0, 200), ...(why ? { why } : {}) }
    }
  }

  // Pages that never end do not hold the others up for long, and the whole round has an end.
  for (let n = 0; queue.length && n < max && slow < 4 && Date.now() - b.waited() - from < 200_000 && !o.stopped?.(); n++) {
    const { url, name } = queue.shift()!
    const path = new URL(url).pathname
    out.pages.push(url)
    const screen: Screen = { id: `${o.check}-s${n + 1}`, check: o.check, name: name || (n ? path : 'Start page'), state: 'trying' }
    put('screens', { ...screen })
    const visits: Visit[] = [await look(url)]
    const elsewhere = (v: Visit): boolean => 'error' in v && /file|another/.test(v.why ?? '')
    // Only the start: its server may still be starting, and then the first answer counts.
    if (!n && 'error' in visits[0] && !elsewhere(visits[0])) {
      out.hints.push(`${screen.name}: ${visits[0].error}`)
      await b.wait(1500)
      if (!o.stopped?.()) visits[0] = await look(url)
    }
    const stops = (v: Visit): boolean => 'error' in v || v.signs.some((s) => s.weight === 'stops')
    // It did not open at all, or something behind it went wrong.
    const shut = (v: Visit): boolean => 'error' in v || v.signs.some((s) => /^(status|blank)$/.test(s.key))
    const met = (v: Visit): string => ('error' in v ? 'none' : v.signs.filter((s) => s.weight === 'stops').map((s) => s.key).join())
    // Whatever looks wrong is opened again; what then differs, a third time.
    const more = (): boolean => !o.stopped?.() && !elsewhere(visits[0])
    if (more() && ('error' in visits[0] || visits[0].signs.length)) {
      if ('error' in visits[0]) await b.wait(1500)
      visits.push(await look(url))
      if (more() && met(visits[0]) !== met(visits[1])) visits.push(await look(url))
    }
    if (o.stopped?.()) break
    const good = visits.filter((v): v is Good => !('error' in v))
    // How the screen looks when it opens.
    const first = good.findLast((v) => !stops(v)) ?? good.at(-1)
    for (const v of visits) if ('error' in v) out.hints.push(`${screen.name}: ${v.error}`)
    if (!first) {
      const why = visits.map((v) => ('error' in v ? v.why : undefined)).find(Boolean)
      Object.assign(screen, { state: 'unopened', why: why ?? 'It did not answer, twice.' })
    } else {
      const { page } = first
      // The given address may have sent on to the app's real one (www, https).
      if (!n) origin = new URL(first.at).origin
      if (!name && page.title && n) screen.name = page.title
      out.live = [...new Set([...out.live, ...liveHosts(b.hosts())])]
      if (!mine(first.at)) Object.assign(screen, { state: 'unopened', why: 'It leads to another site.' })
      else if (n && page.password && bare(first.at) !== bare(url)) Object.assign(screen, { state: 'unopened', why: 'It asks for a sign-in.' })
      // Empty because of our own limit is no fault of the app.
      else if (good.some((v) => v.held.some((h) => /^(own|other|socket|near)$/.test(h.kind)) && v.signs.some((s) => s.key === 'blank')))
        Object.assign(screen, { state: 'unopened', why: 'It shows nothing before it has sent or fetched something, and a check held that back.' })
      else {
        screen.picture = first.picture
        screen.state = 'fine'
        const label = screen.name === path ? path : screen.name
        const found = (key: string, over: Pick<Problem, 'title' | 'meets' | 'weight' | 'tries' | 'seen'>, picture?: string): void => {
          const p: Problem = {
            id: `${screen.id}-${key}`,
            check: o.check,
            screen: screen.id,
            steps: [path === '/' ? 'Open the start page' : label === path ? `Open ${path}` : `Open “${label}” (${path})`],
            ...over,
            ...(picture ? { picture } : {})
          }
          out.problems.push(p)
          put('problems', p)
          if (over.weight === 'stops') Object.assign(screen, { state: 'problem', why: p.title, ...(picture ? { picture } : {}) })
        }
        const bad = visits.filter(shut)
        if (bad.length) {
          const v = bad.findLast((x): x is Good => !('error' in x))
          const s = v?.signs.find((x) => /^(status|blank)$/.test(x.key))
          const meets = s?.meets ?? 'The page did not answer.'
          if (bad.length < visits.length) found('sometimes', { title: `“${label}” sometimes does not open`, meets: `${meets} Another time it opened as it should.`, weight: 'stops', tries: visits.length, seen: bad.length }, v?.picture)
          else found(s!.key, { title: s!.title(label), meets, weight: 'stops', tries: visits.length, seen: bad.length }, v?.picture)
        }
        // What failed behind a page, and small things, on the visits that opened.
        const open = good.filter((v) => !shut(v))
        for (const s of new Map(open.flatMap((v) => v.signs).map((x) => [x.key, x])).values()) {
          const met = open.filter((v) => v.signs.some((x) => x.key === s.key))
          found(s.key, { title: s.title(label), meets: s.meets, weight: s.weight, tries: open.length, seen: met.length }, met.at(-1)?.picture)
        }
        // Not to be told whether it is meant: said as such.
        for (const f of new Map(good.flatMap((v) => v.faults).filter((f) => f.kind === 'maybe').map((f) => [f.what, f])).values()) leave(`An error on “${label}”`, `${f.says} Superagent cannot tell whether that is meant.`)
        if (good.some((v) => v.faults.some((f) => f.kind === 'console'))) leave(`Errors that “${label}” reports about itself`, 'They stand in the browser’s console, and Superagent cannot tell whether they matter.')
        for (const e of first.errors.slice(0, 2)) out.hints.push(`${screen.name}: error in the page: ${e.replace(/\s+/g, ' ').slice(0, 160)}`)
        for (const x of first.net.filter((x) => (x.status ?? 0) >= 400 && bare(x.url) !== bare(url)).slice(0, 3))
          out.hints.push(`${screen.name}: ${x.status} for ${plainAddress(x.url).slice(0, 120)}`)
        if (page.more) leave(`${page.more} more links on “${label}”`, 'There were too many to look at each.')
        for (const l of page.links) {
          if (known.has(bare(l.url))) continue
          known.add(bare(l.url))
          if (!mine(l.url)) {
            const web = /^https?:/i.test(l.url)
            const to = web ? new URL(l.url).host : l.url.split(':')[0]
            leave(l.name ? `${l.name} (${to})` : to, web ? 'It leads to another site.' : 'It opens another program.')
            continue
          }
          const what = l.name || plainAddress(l.url).slice(origin.length)
          const stop = linkStop(l.url) ?? (isFinal(l.name) ? 'acts' : null)
          if (isLogOut(l.name) || (!l.name && isLogOutAddress(l.url))) {
            if (!out.left.some((x) => x.what === LOG_OUT.what)) out.left.push({ ...LOG_OUT })
          } else if (stop === 'file' && !new URL(l.url).search) files.set(l.url, what)
          else if (stop) leave(what, stop === 'file' ? 'It is a file, not a screen.' : 'Opening it may change something.')
          else if (o.live && (new URL(l.url).search || !l.main)) leave(what, 'Of a live app only the pages of its main navigation are opened.')
          else queue.push(l)
        }
      }
    }
    if (o.stopped?.()) break
    out.screens.push(screen)
    put('screens', { ...screen })
  }
  // Files are not opened, but whether they are there is known.
  const there: string[] = []
  for (const [i, [address, what]] of (o.stopped?.() ? [] : [...files]).entries()) {
    const why = i < 20 ? await b.file(address).catch(() => 'It did not answer.') : 'Nobody looked whether it is there.'
    if (why) leave(what, why)
    else there.push(decodeURIComponentSafe(new URL(address).pathname.split('/').at(-1)!))
  }
  out.known = [...known]
  for (const what of there.length > 3 ? [`${there.length} files`] : there) out.left.push({ what, why: 'It is a file and is there. A check does not open files.', aside: true })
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
