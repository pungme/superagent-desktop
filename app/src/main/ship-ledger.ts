/**
 * What Superagent itself saw in the browser of a Ship check: everything a page has to open, press or fill
 * in, what of it was tried, and every error. "Ready" is worked out from this and never from what the agent
 * says: what is in here and was not tried is named under "Not checked", and one error is enough to not be
 * ready. It is no list of all there is: a click can be handled anywhere, so what cannot be told is said.
 */
import { isFinal, isLogOut, plainAddress } from '../shared/ship-limits'
import { isSide } from '../shared/ship-check'

/** A thing on a page. `n`: which of those with the same words. `shown`: a person could press it now. */
export interface Thing {
  kind: 'press' | 'field' | 'form' | 'link'
  words: string
  n: number
  shown: boolean
  /** Of a link. */
  url?: string
  /** Of a field: changes with what stands in it, and says nothing about it. */
  val?: number
}
export interface Shown {
  /** The address with all that makes it another page: a key in the ledger, never told or kept. */
  page: string
  /** The headings and fields in view: the next step of the same page has others. */
  sig: string
  things: Thing[]
  /** Parts nobody can look into. */
  blind: string[]
  /** Things beyond the first 500. */
  more: number
  /** Nothing stands on it at all. */
  empty?: boolean
}
/** What a press would land on. */
export type Target = Pick<Thing, 'kind' | 'words' | 'n'> & { page: string; sig: string }

/** `page`: the page itself answered with an error. `data`: something behind it did. `script`: an error nobody caught. `maybe`, `console`: it may be meant. */
export interface Fault {
  kind: 'page' | 'data' | 'script' | 'maybe' | 'console'
  /** What it was, without what stands after ? in an address. */
  what: string
  /** One plain sentence. */
  says: string
  status?: number
  /** Nothing answered, or a script stopped: that can come of what the check held back. */
  soft?: boolean
}
type Entry = Thing & { page: string; sig: string }
export interface Ledger {
  things: Map<string, Entry>
  tried: (Target & { stepped: boolean })[]
  /** Addresses that were opened, or that the first round named already. */
  opened: Set<string>
  /** Pages that could not be read, by their path. */
  unread: Set<string>
  blind: Map<string, string>
  more: Map<string, number>
  faults: Fault[]
  /** Said already, by kind and what. */
  met: Set<string>
}
export const newLedger = (): Ledger => ({ things: new Map(), tried: [], opened: new Set(), unread: new Set(), blind: new Map(), more: new Map(), faults: [], met: new Set() })

export const bare = (u: string): string => u.replace(/#(?!!?\/).*$/, '').replace(/\/$/, '')
export const pathOf = (u: string): string => {
  try {
    const x = new URL(u)
    return decodeURIComponent(x.pathname) + (/^#!?\//.test(x.hash) ? x.hash.split('?')[0] : '')
  } catch {
    return u.split(/[?#]/)[0]
  }
}

/** A number in it may count what was pressed. */
const digits = (s: string): string => s.replace(/\d+/g, '#')
const same = (a: Target, b: Target): boolean => a.page === b.page && a.kind === b.kind && digits(a.words) === digits(b.words) && a.n === b.n
export function sawPage(l: Ledger, s: Shown): void {
  l.opened.add(bare(s.page))
  l.unread.delete(pathOf(s.page))
  for (const x of s.things) {
    const key = [s.page, s.sig, x.kind, digits(x.words), x.n, x.url ?? ''].join('\n')
    const had = l.things.get(key)
    if (had) had.shown ||= x.shown
    else if (l.things.size < 5000) l.things.set(key, { ...x, page: s.page, sig: s.sig })
    else l.more.set('all pages', 1)
  }
  for (const b of s.blind) l.blind.set(`${s.page}\n${b}`, b)
  if (s.more) l.more.set(pathOf(s.page), s.more)
}
/**
 * It was pressed, sent or filled in. After a press that brought up the next step of the same page, a button
 * with the same words there is another one.
 */
export function wasTried(l: Ledger, t: Target, after?: Shown): void {
  l.tried.push({ ...t, stepped: !!after && after.page === t.page && after.sig !== t.sig })
}
/** Fields that hold something else than before the tool: the tool filled them in. */
export function wasFilled(l: Ledger, before: Shown | undefined, after: Shown | undefined): void {
  if (!before || !after || before.page !== after.page) return
  for (const f of after.things) {
    if (f.kind !== 'field') continue
    const was = before.things.find((x) => x.kind === 'field' && digits(x.words) === digits(f.words) && x.n === f.n)
    if (was && was.val !== f.val) wasTried(l, { ...f, page: after.page, sig: after.sig }, after)
  }
}

const triedOf = (l: Ledger, e: Entry): boolean =>
  e.kind === 'link' ? l.opened.has(bare(e.url ?? '')) : l.tried.some((t) => same(t, e) && (t.sig === e.sig || !t.stepped || !e.shown))

export interface Rest {
  press: string[]
  links: string[]
  fields: string[]
  forms: string[]
  /** What nobody could look into. */
  blind: string[]
  logOut: boolean
}
/** Everything that was found and not opened, pressed or tried. What pays or deletes first: that is what somebody wants to know. */
export function restOf(l: Ledger): Rest {
  const left = [...l.things.values()].filter((e) => !triedOf(l, e))
  const names = (kind: Thing['kind']): string[] => {
    const mine = left.filter((e) => e.kind === kind && !(kind !== 'field' && isLogOut(e.words)))
    const pages = (w: string): number => new Set([...l.things.values()].filter((e) => e.kind === kind && e.words === w).map((e) => e.page)).size
    const all = new Set(mine.map((e) => (kind !== 'link' && pages(e.words) > 1 ? `${e.words} on ${pathOf(e.page)}` : e.words)))
    return [...all].sort((a, b) => Number(isFinal(b)) - Number(isFinal(a)))
  }
  return {
    press: names('press'),
    links: names('link'),
    fields: names('field'),
    forms: names('form'),
    blind: [...new Set(l.blind.values()), ...[...l.unread].map((p) => `what was on ${p}`), ...[...l.more].map(([p, n]) => `${n} more things on ${p}`)],
    logOut: left.some((e) => (e.kind === 'press' || e.kind === 'link') && isLogOut(e.words))
  }
}
export const listed = (all: string[], max = 8): string => all.slice(0, max).join(', ') + (all.length > max ? ` and ${all.length - max} more` : '')

/** An answer with an error, or none: what it means for the verdict. Null: nothing. */
export function answerFault(r: { url: string; type: string; method: string; status?: number; error?: string; own: boolean }): Fault | null {
  const what = plainAddress(r.url).slice(0, 160)
  const name = r.own ? pathOf(r.url).slice(0, 120) : what
  if (r.error) {
    // Given up by the page itself, or held back by us.
    if (r.type === 'mainFrame' || r.type === 'image' || /ERR_(ABORTED|BLOCKED_BY_)/.test(r.error)) return null
    return r.own ? { kind: 'data', what, says: `${name} did not answer.`, soft: true } : isSide(hostOf(r.url)) ? null : { kind: 'maybe', what, says: `${name} did not answer.`, soft: true }
  }
  const status = r.status ?? 0
  if (status < 400) return null
  if (r.type === 'mainFrame') return { kind: 'page', what, says: `The page answers with an error (${status}).`, status }
  if (!r.own && isSide(hostOf(r.url))) return null
  const says = `${name} answered with an error (${status}).`
  if (status >= 500) return { kind: 'data', what, says, status }
  // A missing picture is one of the small things the first round measures; a browser asks for icons by itself.
  if (r.type === 'image' || r.method === 'HEAD' || /\/(favicon\.ico|apple-touch-icon[^/]*|@vite\/client)$/.test(what)) return null
  return { kind: /^(script|stylesheet|subFrame|font)$/.test(r.type) ? 'data' : 'maybe', what, says, status }
}
const hostOf = (u: string): string => {
  try {
    return new URL(u).host
  } catch {
    return ''
  }
}
/** A line of the page's console. What a browser says about a request is known from the request already. */
export function consoleFault(message: string): Fault | null {
  const text = message.replace(/\b(https?|wss?):\/\/[^\s'")]+/g, (u) => plainAddress(u)).replace(/\s+/g, ' ').trim().slice(0, 160)
  if (/^Failed to load resource|^Access to .+ has been blocked by CORS policy|^WebSocket connection to /.test(text)) return null
  if (/^Uncaught\b/.test(text)) return { kind: 'script', what: text, says: `A script of the page stops with an error: ${text}`, soft: true }
  return { kind: 'console', what: text, says: text, soft: true }
}

/** The words on a thing, as a person reads them. */
export const NAME_OF = `(b) => String(b.getAttribute('aria-label') || b.innerText || b.value || b.alt || b.title || b.querySelector('img[alt]')?.alt || b.querySelector('svg title')?.textContent || 'a button without words').replace(/\\s+/g, ' ').trim().slice(0, 40)`
export const IS_BUTTON = 'button,summary,input[type=submit],input[type=button],input[type=image],input[type=reset],[role=button]:not(a[href]),a[href^="javascript:"]'
const IS_PRESSED = '[onclick],[ondblclick],[onmousedown],[onmouseup],[onpointerdown],[onpointerup],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=treeitem],[role=link],[role=switch],[role=checkbox],[role=radio],[role=slider],video[controls],audio[controls]'
const IS_FIELD = 'input:not([type=hidden]),select,textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox]'

/**
 * In the page, apart from its own scripts: every thing it has, through frames of the same site and open
 * shadow roots, also what stands in a closed menu. `heard`: the paths of elements with a click of their own
 * that the browser itself knows of (`heardIn` in ship-session.ts). Defines `found`, `page`, `sig`, `blind`.
 */
export const collect = (heard: string[]): string => `
  const flat = (s) => String(s || '').replace(/\\s+/g, ' ').trim()
  const nameOf = ${NAME_OF}
  const paths = new Set(${JSON.stringify(heard)}), PATH = ${PATH_OF}
  const roots = [document], every = [], blind = []
  const size = (e) => e.getBoundingClientRect()
  const seen = (e) => { const r = size(e); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' }
  const digits = (s) => s.replace(/\\d+/g, '#')
  for (let i = 0; i < roots.length && i < 300; i++) for (const e of roots[i].querySelectorAll('*')) {
    every.push(e)
    if (e.shadowRoot) roots.push(e.shadowRoot)
    else if (e.tagName.includes('-') && !e.childElementCount && !flat(e.textContent) && seen(e) && !(e.namespaceURI || '').includes('svg')) blind.push('the part <' + e.tagName.toLowerCase().slice(0, 30) + '>')
    if (/^(iframe|frame|object|embed)$/i.test(e.tagName)) {
      let d = null
      try { d = e.contentDocument } catch {}
      if (d) roots.push(d)
      else if (seen(e)) blind.push('a part from another place (' + (() => { try { return new URL(e.src || e.data, e.baseURI).host || 'inside the page' } catch { return 'inside the page' } })() + ')')
    }
    if (e.tagName === 'CANVAS' && seen(e) && size(e).width * size(e).height > innerWidth * innerHeight * 0.4) blind.push('a drawing that fills the page')
  }
  const strong = new Map()
  const place = (e, h) => { const t = h.replace(/^#/, ''); try { return e.getRootNode().getElementById?.(decodeURIComponent(t)) || document.getElementsByName(t)[0] } catch { return null } }
  for (const e of every) {
    if (e.disabled || e.closest('[inert]')) continue
    const raw = /^(a|area)$/i.test(e.tagName) ? e.getAttribute('href') ?? e.getAttribute('xlink:href') : null
    if (e.matches('${IS_BUTTON}')) strong.set(e, 'press')
    else if (raw !== null && !/^#(?!!?\\/)/.test(raw)) strong.set(e, 'link')
    else if (raw !== null) { if (raw === '#' || raw === '#!' || (raw !== '#top' && !place(e, raw)) || e.matches('${IS_PRESSED}')) strong.set(e, 'press') }
    else if (e.matches('${IS_FIELD}')) { if (!e.readOnly || e.matches('[type=checkbox],[type=radio]')) strong.set(e, 'field') }
    else if (e.matches('${IS_PRESSED}')) strong.set(e, 'press')
    else if (e.tagName === 'FORM' && [...e.elements].some((x) => x.matches('${IS_FIELD}')) && ![...e.elements, ...e.querySelectorAll('input[type=image]')].some((x) => /^(submit|image)$/.test(x.type))) strong.set(e, 'form')
  }
  const up = (e) => e.parentElement || (e.getRootNode().host ?? null)
  const within = (e) => { for (let a = up(e); a; a = up(a)) if (strong.has(a) && strong.get(a) !== 'form') return true; return false }
  const heard = new Set(paths.size ? every.filter((e) => paths.has(PATH(e))) : [])
  // What only looks or listens like something to press. One that holds others listens for them.
  const holds = new Set()
  for (const e of [...strong.keys(), ...heard]) for (let a = up(e); a; a = up(a)) { if (holds.has(a)) break; holds.add(a) }
  // A menu item that is only the box around a link is pressed as that link.
  for (const e of [...strong.keys()]) if (holds.has(e) && strong.get(e) === 'press' && !e.matches('${IS_BUTTON}') && !e.matches('[onclick],[onmousedown],[onpointerdown]')) strong.delete(e)
  const page = location.origin + location.pathname + location.search + (/^#!?\\//.test(location.hash) ? location.hash : '')
  const kinds = new Map(strong)
  for (const e of every) {
    if (strong.has(e) || e === document.body || e === document.documentElement || (e.tagName === 'LABEL' && e.control) || e.matches('a[href],area[href]')) continue
    const hand = getComputedStyle(e).cursor === 'pointer' && !(up(e) && getComputedStyle(up(e)).cursor === 'pointer')
    if ((hand || (heard.has(e) && !holds.has(e))) && !within(e)) kinds.set(e, 'press')
  }
  const labelled = (e) => flat(e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map((i) => i && e.getRootNode().getElementById?.(i)?.textContent).filter(Boolean).join(' ') || [...(e.labels || [])].map((l) => { const c = l.cloneNode(true); for (const x of c.querySelectorAll('input,select,textarea')) x.remove(); return c.textContent }).join(' ') || e.placeholder || e.title || e.name || e.id || (e.type && e.type !== 'text' ? 'a field for ' + e.type : 'a field without a name')).slice(0, 40)
  const hash = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h }
  const count = new Map(), found = []
  for (const e of every) {
    const kind = kinds.get(e)
    if (!kind) continue
    const words = kind === 'field' ? labelled(e) : kind === 'form' ? labelled([...e.elements].find((x) => x.matches('${IS_FIELD}')) || e) : kind === 'link' ? flat(e.innerText || e.textContent || e.getAttribute('aria-label') || e.querySelector('img[alt]')?.alt || new URL(e.getAttribute('href') || '', e.baseURI).pathname).slice(0, 60) : /^(VIDEO|AUDIO)$/.test(e.tagName) ? (e.title || e.tagName.toLowerCase()) : nameOf(e)
    const key = kind + '|' + digits(words), n = (count.get(key) || 0) + 1
    count.set(key, n)
    let shown = seen(e)
    if (shown) {
      const r = size(e), x = r.left + r.width / 2, y = r.top + r.height / 2, w = e.ownerDocument.defaultView
      const over = x >= 0 && y >= 0 && w && x < w.innerWidth && y < w.innerHeight ? e.getRootNode().elementFromPoint?.(x, y) : e
      shown = !over || over === e || e.contains(over) || over.contains(e) || [...(e.labels || [])].some((l) => l.contains(over))
    }
    let url
    if (kind === 'link') try { url = new URL(e.getAttribute('href') ?? e.getAttribute('xlink:href'), e.baseURI).href } catch { url = '' }
    found.push({ e, kind, words, key: digits(words), n, shown, url, val: kind === 'field' ? hash(/^(checkbox|radio)$/.test(e.type) ? String(e.checked) : e.tagName === 'SELECT' ? [...e.options].map((o) => +o.selected).join('') : e.files ? String(e.files.length) : String(e.value ?? e.textContent)) : undefined })
  }
  // "Step 1 of 3" is another step; "Cart (2)" is the same page.
  const step = (s) => (/\\d+\\s*(\\/|of|von|de|di|van|sur)\\s*\\d+|\\b(step|schritt|étape|paso)\\s*\\d/i.test(s) ? s : digits(s))
  const sig = [...every.filter((e) => e.matches('h1,h2,h3,h4,legend,[role=heading],dialog[open],[role=dialog],[aria-current=step]') && seen(e)).map((e) => step(flat(e.getAttribute('aria-label') || (/dialog/i.test(e.tagName + e.getAttribute('role')) ? 'dialog' : e.innerText)).slice(0, 60))), ...found.filter((f) => f.kind === 'field' && f.shown).map((f) => f.key)].join('|').slice(0, 1200)
`
/** Where an element stands, the same for two worlds of one page. */
export const PATH_OF = `(e) => { const at = []; for (let n = e; n && n.nodeType === 1; ) { const p = n.parentNode; at.push(p ? [].indexOf.call(p.childNodes, n) : 0); if (p && p.nodeType === 11) { at.push('s'); n = p.host } else if (p && p.nodeType === 9) { n = p.defaultView && (() => { try { return p.defaultView.frameElement } catch { return null } })(); if (n) at.push('f') } else n = p } return at.join('.') }`
export const things = (heard: string[]): string => `(() => {${collect(heard)}
  return { page, sig, empty: !flat(document.body?.innerText) && !every.some((e) => /^(img|svg|canvas|video|input|iframe)$/i.test(e.tagName) && seen(e)), blind: [...new Set(blind)].slice(0, 12), more: Math.max(0, found.length - 500), things: found.slice(0, 500).map(({ kind, words, n, shown, url, val }) => ({ kind, words, n, shown, ...(url === undefined ? {} : { url }), ...(val === undefined ? {} : { val }) })) }
})()`
