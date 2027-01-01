/**
 * What Superagent itself saw in the browser of a Ship check: everything a page has to open, press or fill
 * in, what of it was tried, and every error. "No problems found" is worked out from this and never from what
 * the agent says: what is in here and was not tried is named under "Not checked". It is no list of all there
 * is: the result says in one plain line what a check cannot see.
 */
import { isFinal, isLogOut, plainAddress } from '../shared/ship-limits'
import { isSide } from '../shared/ship-check'

/** A thing on a page. `n`: which of those with the same words. `shown`: a person could press it now. */
export interface Thing {
  /** `row`: a line of text in a list whose box or page listens for presses, and nothing says that it reacts. */
  kind: 'press' | 'field' | 'form' | 'link' | 'row'
  words: string
  n: number
  shown: boolean
  /** Of a link. */
  url?: string
  /** Of a field: changes with what stands in it, and says nothing about it. */
  val?: number
  /** The very element, as long as its page stays loaded. */
  el?: string
  /** The words beside it, without numbers: another button of the same name stands beside others. */
  by?: string
  /** It stands in a menu or a row of tabs: the same thing whatever the page shows beside it. */
  steady?: boolean
  /** A link that does something of its own when it is pressed: its address says nothing about that. */
  own?: boolean
  /** A button that is there and cannot be pressed now. */
  grey?: boolean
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
  /** It says that it is still loading. */
  loading?: boolean
}
/** What a press would land on. */
export type Target = Pick<Thing, 'kind' | 'words' | 'n' | 'el' | 'by' | 'steady' | 'url'> & { page: string; sig: string }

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
type Entry = Thing & { page: string; sig: string; els: Map<string, string> }
export interface Ledger {
  things: Map<string, Entry>
  /** `tab`: the press brought up what it is called: "Notes" the heading "Notes". "Next" is another button on every step. */
  /** `as`: the element it was when it was first pressed: drawn anew by its own press it is still one thing. */
  tried: (Target & { tab: boolean; as?: string })[]
  /** Buttons that were grey when they were seen. */
  grey: Map<string, Entry>
  /** Pages that still said they were loading after the wait, by page and state. */
  loading: Map<string, string>
  /** Pages too long to be scrolled to their end. */
  low: Set<string>
  /** Pages whose own address answered as it should, without what is no other page, with the address itself. */
  docs: Map<string, string>
  /** Addresses that were opened, or that the first round named already. */
  opened: Set<string>
  /** Pages that could not be read, by their path. */
  unread: Set<string>
  blind: Map<string, string>
  more: Map<string, number>
  faults: Fault[]
  /** Said already, by kind and what. */
  met: Set<string>
  /**
   * Buttons that were pressed, by where they stand. `up`: the other words a press brought up beside the same button, and
   * the element it was then. `done`: the words beside which it was pressed. `counts`: the last press only counted a step on.
   */
  later: Map<string, { words: string; up: Map<string, string | undefined>; done: Set<string>; counts: boolean }>
}
export const newLedger = (): Ledger => ({ things: new Map(), tried: [], grey: new Map(), loading: new Map(), low: new Set(), docs: new Map(), opened: new Set(), unread: new Set(), blind: new Map(), more: new Map(), faults: [], met: new Set(), later: new Map() })

export const bare = (u: string): string => u.replace(/#(?!!?\/).*$/, '').replace(/\/$/, '')
export const pathOf = (u: string): string => {
  try {
    const x = new URL(u)
    return decodeURIComponent(x.pathname) + (/^#!?\//.test(x.hash) ? x.hash.split('?')[0] : '')
  } catch {
    return u.split(/[?#]/)[0]
  }
}

/** What only counts or tells the time is no other thing: "Cart (2)", "3 notes left", "Resend in 12 s". Every other number is: "Order 2". */
const COUNTS = `(s) => s.replace(/\\(\\d+\\)/g, '(#)').replace(/^\\d+ (?=\\p{Ll})/u, '# ').replace(/\\b\\d+:\\d\\d\\b|\\b\\d+ ?s\\b/g, '#').replace(/[$€£] ?\\d+([.,]\\d+)*|\\d+([.,]\\d+)* ?[$€£]/g, '#')`
const counts = new Function(`return ${COUNTS}`)() as (s: string) => string
const digits = (s: string): string => s.replace(/\d+/g, '#')
const same = (a: Target, b: Target): boolean => a.page === b.page && a.kind === b.kind && counts(a.words) === counts(b.words) && a.n === b.n
export function sawPage(l: Ledger, s: Shown): void {
  l.opened.add(bare(s.page))
  l.unread.delete(pathOf(s.page))
  const state = `${s.page}\n${s.sig}`
  if (s.loading) l.loading.set(state, pathOf(s.page))
  else l.loading.delete(state)
  for (const x of s.things) {
    const key = [state, x.kind, counts(x.words), x.n, x.url ?? ''].join('\n')
    const all = x.grey ? l.grey : l.things
    const had = all.get(key)
    if (had) {
      had.shown ||= x.shown
      if (x.el) had.els.set(x.el, x.by ?? '')
    } else if (all.size < 5000) all.set(key, { ...x, page: s.page, sig: s.sig, els: new Map(x.el ? [[x.el, x.by ?? '']] : []) })
    else l.more.set('all pages', 1)
  }
  for (const b of s.blind) l.blind.set(`${s.page}\n${b}`, b)
  if (s.more) l.more.set(pathOf(s.page), s.more)
}
/** The words beside it only count on, or a list there grew or shrank. */
const kin = (a: string, b: string): boolean => digits(a) === digits(b) || (!!a && !!b && (a.includes(b) || b.includes(a)))
const STEP = 'steps?|pages?|part|question|screen|slide|schritt|seite|teil|frage|folie|étape|partie|écran|paso|página|pagina|parte|pregunta|pantalla|passo|domanda|passaggio|schermata|tela|stap|vraag|scherm'
/**
 * Words beside a button that count steps, without their numbers: "Step 1 of 3", "Page 2/5", or "1 / 3" with nothing
 * else but the way back. "1 of 3 done", "Rated 4/5" and "Open until 31/12" count something else.
 */
const STEPS = new RegExp(`(?<!\\p{L})(${STEP}) ?# ?(of|/|von|de|sur|di|van) ?#(?! ?/)|^((back|previous|zurück|retour|atrás|indietro|terug|[‹«←<]) ?)?# ?/ ?#$`, 'iu')
/** Beside a button that goes on, two numbers alone count steps too, "1 of 3" or "(1/3) Your name": but not a date, a rating or what is done. */
const ON = /(?<!\p{L})(next|continue|proceed|weiter|nächste[rs]?|suivante?|continuer|siguiente|continuar|avanti|continua|próxim[ao]|seguinte|volgende|verder)(?!\p{L})/iu
const PAIR = /(?<!(rated|rating|until|till|bis) ?|\/ ?)# ?(of|\/|von|de|sur|di|van) ?#(?! ?(\/|stars?|★|sterne|done|completed?|finished|erledigt|fertig|terminée?s?|hech[oa]s?|completad[oa]s?|fatt[oie]|klaar))/iu
/** "Step 1" with no total. A page number alone counts none: a list goes on for ever. */
const ONE = /(?<!\p{L})(steps?|schritt|étape|paso|passo|passaggio|stap) ?#/iu
const counted = (t: Target, by: string): boolean => STEPS.test(by) || (ON.test(t.words) && (PAIR.test(by) || ONE.test(by)))
const placeOf = (t: Pick<Target, 'page' | 'sig' | 'kind' | 'words' | 'n'>): string => [t.page, t.sig, t.kind, counts(t.words), t.n].join('\n')
/** It was pressed, sent or filled in, there and in that state. */
export function wasTried(l: Ledger, t: Target, after?: Shown): void {
  const say = t.words.toLowerCase()
  const tab = !!after && (after.page !== t.page || after.sig !== t.sig) && after.sig.toLowerCase().split('|').some((h) => h === say) && !t.sig.toLowerCase().split('|').includes(say)
  const as = l.tried.find((x) => x.el && x.el === t.el)?.as ?? t.el
  // Pressed before, as another element: what its press brings up again and again ("Next" of a calendar) was tried enough.
  const twice = l.tried.some((x) => x.as !== as && x.sig === t.sig && same(x, t))
  l.tried.push({ ...t, tab, as })
  // "Likes 1" that says "Likes 2" after its own press is the button that was pressed.
  const now = after?.page === t.page && !after.things.some((x) => same({ ...x, page: t.page, sig: t.sig }, t)) ? after.things.find((x) => x.kind === t.kind && x.n === t.n && digits(x.words) === digits(t.words)) : undefined
  if (now) l.tried.push({ ...t, words: now.words, sig: after!.sig, tab, as })
  // What its own press put beside it stands beside it from then on: "Add", and the list that grew.
  const beside = after?.page === t.page ? after.things.find((x) => x.el === t.el && x.kind === t.kind) : undefined
  if (t.el && beside && beside.by !== t.by) l.tried.push({ ...t, by: beside.by, sig: after!.sig, tab, as })
  // Drawn anew by its own press: the button that was pressed. Beside other words it may be the one of the next step.
  const anew = !now && after?.page === t.page && after.sig === t.sig ? after.things.find((x) => same({ ...x, page: t.page, sig: t.sig }, t) && x.el !== t.el) : undefined
  const akin = kin(t.by ?? '', anew?.by ?? '')
  if (anew && (twice || akin)) l.tried.push({ ...t, el: anew.el, by: anew.by, tab, as })
  // What the next press would bring up nobody has seen: a step that is broken there reads as none.
  const place = placeOf(t)
  const s = l.later.get(place) ?? { words: t.words, up: new Map(), done: new Set(), counts: false }
  l.later.set(place, s)
  s.done.add(t.by ?? '')
  // The words beside it may have changed since its step came up: it is that button all the same.
  for (const [by, el] of s.up) if (el && el === t.el) s.done.add(by)
  if (anew && !akin) s.up.set(anew.by ?? '', anew.el)
  if (after) s.counts = !!anew && akin && counted(t, anew.by ?? '')
}
/** Fields that hold something else than before the tool: the tool filled them in. */
export function wasFilled(l: Ledger, before: Shown | undefined, after: Shown | undefined): void {
  if (!before || !after || before.page !== after.page) return
  for (const f of after.things) {
    if (f.kind !== 'field') continue
    const was = before.things.find((x) => x.kind === 'field' && counts(x.words) === counts(f.words) && x.n === f.n && (before.sig === after.sig || (!!x.el && x.el === f.el)))
    // Another field of the same name in the next tab was not filled in by getting there. What it brought up may have a heading of its own: it was filled in before that, too.
    if (was && was.val !== f.val) for (const { sig } of [before, after]) wasTried(l, { ...f, page: after.page, sig })
  }
}

/**
 * Only the very thing that was pressed or filled in, in that state of the page, was tried. The same element
 * counts once when it is a tab (its press brings up the heading of its name) or stands in a menu; so does a
 * link in the menu of every page. What is covered or in a closed menu now was tried where it could be reached.
 */
const triedOf = (l: Ledger, e: Entry): boolean =>
  !another(l, e) &&
  ((e.kind === 'link' && (e.own && l.docs.has(bare(e.url ?? '')) ? false : l.opened.has(bare(e.url ?? '')))) ||
  l.tried.some((t) =>
    same(t, e)
      ? t.sig === e.sig || !e.shown || (!!t.el && e.els.has(t.el) && (t.tab || !!e.steady))
      : t.kind === e.kind && counts(t.words) === counts(e.words) && ((!!t.el && e.els.has(t.el) && (t.tab || !!e.steady)) || (!!t.steady && !!e.steady && !!t.url && bare(t.url) === bare(e.url ?? '')))
  ))
/**
 * A new element with the words of one that was pressed is another button when it stands beside other words: "Save"
 * in the next tab, whose title is no heading. A page that only draws itself anew has the same words around it.
 */
function another(l: Ledger, e: Entry): boolean {
  if (e.kind !== 'press' && e.kind !== 'field') return false
  const doc = (el: string): string => el.split(':')[0]
  const here = l.tried.filter((t) => t.el && t.sig === e.sig && same(t, e))
  return here.length > 0 && [...e.els].some(([el, by]) => {
    const those = here.filter((t) => doc(t.el!) === doc(el))
    return those.length > 0 && !those.some((t) => t.el === el || (t.by ?? '') === by)
  })
}

export interface Rest {
  press: string[]
  links: string[]
  fields: string[]
  forms: string[]
  /** Links whose address opens and that nobody pressed, though they do something of their own then. */
  clicks: string[]
  /** Buttons that never could be pressed. */
  grey: string[]
  /** Lines of text that may react to a press. */
  rows: string[]
  /** Buttons with more steps behind them. */
  later: string[]
  /** Pages that said they were loading, and pages too long to be seen to their end. */
  loading: string[]
  low: string[]
  /** What nobody could look into. */
  blind: string[]
  logOut: boolean
}
/** Everything that was found and not opened, pressed or tried. What pays or deletes first: that is what somebody wants to know. */
export function restOf(l: Ledger): Rest {
  const left = [...l.things.values()].filter((e) => !triedOf(l, e))
  const all = [...l.things.values()]
  const pages = (e: Entry): number => new Set(all.filter((x) => x.kind === e.kind && x.words === e.words).map((x) => x.page)).size
  const say = (e: Entry): string => {
    if (e.kind === 'link') return e.words
    // One of the same name was tried on this page: which one it is, then.
    const t = l.tried.find((t) => t.page === e.page && t.kind === e.kind && counts(t.words) === counts(e.words) && t.sig !== e.sig)
    const under = t && e.sig.split('|').find((x) => x && !x.startsWith('·') && !t.sig.split('|').includes(x))
    return `${e.words}${under ? ` under “${under.slice(0, 40)}”` : ''}${pages(e) > 1 ? ` on ${pathOf(e.page)}` : ''}`
  }
  const sorted = (of: Entry[]): string[] => [...new Set(of.filter((e) => e.kind === 'field' || !isLogOut(e.words)).map(say))].sort((a, b) => Number(isFinal(b)) - Number(isFinal(a)))
  const names = (kind: Thing['kind']): string[] => sorted(left.filter((e) => e.kind === kind && !clicked(e)))
  const clicked = (e: Entry): boolean => e.kind === 'link' && !!e.own && l.docs.has(bare(e.url ?? ''))
  // Grey once, and pressable later in the same place: that one is looked for among the others.
  const grey = [...l.grey.values()].filter((g) => !all.some((e) => e.kind === 'press' && e.page === g.page && ([...g.els.keys()].some((x) => e.els.has(x)) || (e.sig === g.sig && e.n === g.n && counts(e.words) === counts(g.words)))))
  return {
    press: names('press'),
    links: names('link'),
    fields: names('field'),
    forms: names('form'),
    rows: names('row'),
    // Open as long as anything a press brought up was not pressed beside as well: starting over ends nothing. A step that stands among the buttons already is not named twice.
    later: [...new Set([...l.later].filter(([at, s]) => (s.counts || [...s.up.keys()].some((by) => !s.done.has(by))) && !left.some((e) => placeOf(e) === at)).map(([, s]) => s.words))],
    clicks: sorted(left.filter(clicked)),
    grey: sorted(grey),
    loading: [...new Set(l.loading.values())],
    low: [...l.low],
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

/** Still busy, in its own words: what it shows now is not all there is. The first element that says so. */
export const IS_LOADING = `(all) => [...all].find((e) => {
  const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ').replace(/\\s+/g, ' ').trim()
  return (e.getAttribute('aria-busy') === 'true' || (own.length < 60 && /^(still )?(loading|please wait|one moment|just a moment|fetching|bitte warten|wird geladen|lädt|chargement|cargando|caricamento|carregando)(?![\\p{L}\\d-])/iu.test(own))) && !e.closest('a,button,label,option') && e.getBoundingClientRect().height > 1 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true })
})`

/**
 * In the page, apart from its own scripts: every thing it has, through frames of the same site and open
 * shadow roots, also what stands in a closed menu. `heard`: the paths of elements with a click of their own
 * that the browser itself knows of (`heardIn` in ship-session.ts), `top` for the page itself. Defines `found`, `page`, `sig`, `blind`.
 */
export const collect = (heard: string[]): string => `
  const flat = (s) => String(s || '').replace(/\\s+/g, ' ').trim()
  const nameOf = ${NAME_OF}
  const paths = new Set(${JSON.stringify(heard)}), PATH = ${PATH_OF}
  const roots = [document], every = [], blind = []
  const size = (e) => e.getBoundingClientRect()
  const seen = (e) => { const r = size(e); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' }
  const digits = (s) => s.replace(/\\d+/g, '#'), counts = ${COUNTS}
  const ids = (globalThis.__shipIds ??= { doc: Math.random().toString(36).slice(2, 8), of: new WeakMap(), n: 0 })
  const idOf = (e) => { if (!ids.of.has(e)) ids.of.set(e, ids.doc + ':' + ++ids.n); return ids.of.get(e) }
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
  const strong = new Map(), grey = new Set()
  // Asked of the browser: a field called "elements" stands in the form's own way.
  const partsIn = (f) => [...Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get.call(f)]
  const place = (e, h) => { const t = h.replace(/^#/, ''); try { return e.getRootNode().getElementById?.(decodeURIComponent(t)) || document.getElementsByName(t)[0] } catch { return null } }
  for (const e of every) {
    if (e.closest('[inert]')) continue
    const off = e.matches(':disabled')
    if ((off || e.getAttribute('aria-disabled') === 'true') && e.matches('${IS_BUTTON}')) { strong.set(e, 'press'); grey.add(e); continue }
    if (off) continue
    const raw = /^(a|area)$/i.test(e.tagName) ? e.getAttribute('href') ?? e.getAttribute('xlink:href') : null
    if (e.matches('${IS_BUTTON}')) strong.set(e, 'press')
    else if (raw !== null && !/^#(?!!?\\/)/.test(raw)) strong.set(e, 'link')
    else if (raw !== null) { if (raw === '#' || raw === '#!' || (raw !== '#top' && !place(e, raw)) || e.matches('${IS_PRESSED}')) strong.set(e, 'press') }
    else if (e.matches('${IS_FIELD}')) { if (!e.readOnly || e.matches('[type=checkbox],[type=radio]')) strong.set(e, 'field') }
    else if (e.matches('${IS_PRESSED}')) strong.set(e, 'press')
    else if (e.tagName === 'FORM' && partsIn(e).some((x) => x.matches('${IS_FIELD}')) && ![...partsIn(e), ...e.querySelectorAll('input[type=image]')].some((x) => /^(submit|image)$/.test(x.type))) strong.set(e, 'form')
  }
  const up = (e) => e.parentElement || (e.getRootNode().host ?? null)
  const within = (e) => { for (let a = up(e); a; a = up(a)) if (strong.has(a) && strong.get(a) !== 'form') return true; return false }
  const heard = new Set(paths.size ? every.filter((e) => paths.has(PATH(e))) : [])
  // What only looks or listens like something to press. One that holds others listens for them.
  const holds = new Set()
  for (const e of [...strong.keys(), ...heard]) for (let a = up(e); a; a = up(a)) { if (holds.has(a)) break; holds.add(a) }
  // So does a list of plain lines: it is no button named with all its words.
  for (const e of heard) if (!strong.has(e) && e.querySelectorAll('li,tr,article,[role=row],[role=listitem]').length > 1) holds.add(e)
  // A menu item that is only the box around a link is pressed as that link.
  for (const e of [...strong.keys()]) if (holds.has(e) && strong.get(e) === 'press' && !e.matches('${IS_BUTTON}') && !e.matches('[onclick],[onmousedown],[onpointerdown]')) strong.delete(e)
  const page = location.origin + location.pathname + location.search + (/^#!?\\//.test(location.hash) ? location.hash : '')
  const kinds = new Map(strong)
  for (const e of every) {
    if (strong.has(e) || e === document.body || e === document.documentElement || (e.tagName === 'LABEL' && e.control) || e.matches('a[href],area[href]')) continue
    const hand = getComputedStyle(e).cursor === 'pointer' && !(up(e) && getComputedStyle(up(e)).cursor === 'pointer')
    if ((hand || (heard.has(e) && !holds.has(e))) && !within(e)) kinds.set(e, 'press')
  }
  // A box or the page itself listens for what is in it: lines that are marked count as buttons, the others may be.
  const boxes = [...(paths.has('top') ? [document.documentElement] : []), ...[...heard].filter((e) => holds.has(e) || e === document.body || e === document.documentElement)]
  const lists = boxes.filter((b) => b !== document.body && b !== document.documentElement && !(b.parentElement === document.body && b.contains(document.querySelector('h1'))))
  if (boxes.length) for (const e of every) {
    if (kinds.has(e) || holds.has(e) || within(e) || !flat(e.textContent) || !boxes.some((b) => b !== e && b.contains(e)) || !seen(e)) continue
    // A number to find it by, or a place for the focus, says nothing about a press.
    const marked = e.tabIndex >= 0 && e.hasAttribute('tabindex') || [...e.attributes].some((a) => /^data-(act|action|click|href|url|open|target|toggle|go|to)$/.test(a.name))
    // Where only the page as a whole listens, such as to close a menu, a line is a line. So is the head of a table.
    const alike = lists.some((b) => b !== e && b.contains(e)) && !(e.querySelector('th') && !e.querySelector('td')) && !e.closest('thead') && (e.matches('li,tr,article,[role=row],[role=listitem]') || (e.tagName === 'DIV' && e.className)) && [...(e.parentElement?.children || [])].filter((x) => x.tagName === e.tagName && x.className === e.className).length > 1
    if ((marked || alike) && !(() => { for (let a = up(e); a; a = up(a)) if (kinds.has(a) && kinds.get(a) !== 'form') return true })() && !e.querySelector('h1,h2,h3,li,tr,article')) kinds.set(e, marked ? 'press' : 'row')
  }
  const labelled = (e) => flat(e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map((i) => i && e.getRootNode().getElementById?.(i)?.textContent).filter(Boolean).join(' ') || [...(e.labels || [])].map((l) => { const c = l.cloneNode(true); for (const x of c.querySelectorAll('input,select,textarea')) x.remove(); return c.textContent }).join(' ') || e.placeholder || e.title || e.name || e.id || (e.type && e.type !== 'text' ? 'a field for ' + e.type : 'a field without a name')).slice(0, 40)
  const hash = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h }
  const count = new Map(), found = []
  const beside = (e, own) => { for (let a = up(e), i = 0; a && i < 4 && a !== document.body; a = up(a), i++) { const t = digits(flat(a.innerText)).split(digits(own)).join('').trim(); if (t) return t.slice(0, 80) } return '' }
  for (const e of every) {
    const kind = kinds.get(e)
    if (!kind) continue
    const words = kind === 'field' ? labelled(e) : kind === 'form' ? labelled(partsIn(e).find((x) => x.matches('${IS_FIELD}')) || e) : kind === 'link' ? flat(e.innerText || e.textContent || e.getAttribute('aria-label') || e.querySelector('img[alt]')?.alt || new URL(e.getAttribute('href') || '', e.baseURI).pathname).slice(0, 60) : /^(VIDEO|AUDIO)$/.test(e.tagName) ? (e.title || e.tagName.toLowerCase()) : nameOf(e)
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
    const menu = e.closest('nav,[role=navigation],[role=tablist],[role=menubar]')
    found.push({ e, kind, words, key: counts(words), n, shown, url, el: idOf(e), by: kind === 'press' || kind === 'field' ? beside(e, words) : undefined, grey: grey.has(e) || undefined, own: (kind === 'link' && (heard.has(e) || e.matches('[onclick],[onmousedown],[onpointerdown]'))) || undefined, steady: e.matches('[role=tab],[aria-selected],[aria-current]') || (menu && !menu.querySelector('h1,h2,h3,h4,input,select,textarea')) || undefined, val: kind === 'field' ? hash(/^(checkbox|radio)$/.test(e.type) ? String(e.checked) : e.tagName === 'SELECT' ? [...e.options].map((o) => +o.selected).join('') : e.files ? String(e.files.length) : String(e.value ?? e.textContent)) : undefined })
  }
  // "Order 2" is another one than "Order 1"; "Cart (2)" is the same page.
  const sig = [...every.filter((e) => e.matches('h1,h2,h3,h4,legend,[role=heading],dialog[open],[role=dialog],[aria-current=step]') && seen(e)).map((e) => counts(flat(e.getAttribute('aria-label') || (/dialog/i.test(e.tagName + e.getAttribute('role')) ? 'dialog' : e.innerText)).slice(0, 60))), ...found.filter((f) => f.kind === 'field' && f.shown).map((f) => '·' + f.key)].join('|').replace(/\\n/g, ' ').slice(0, 1200)
`
/** Where an element stands, the same for two worlds of one page. */
export const PATH_OF = `(e) => { const at = []; for (let n = e; n && n.nodeType === 1; ) { const p = n.parentNode; at.push(p ? [].indexOf.call(p.childNodes, n) : 0); if (p && p.nodeType === 11) { at.push('s'); n = p.host } else if (p && p.nodeType === 9) { n = p.defaultView && (() => { try { return p.defaultView.frameElement } catch { return null } })(); if (n) at.push('f') } else n = p } return at.join('.') }`
export const things = (heard: string[]): string => `(() => {${collect(heard)}
  return { page, sig, loading: !!(${IS_LOADING})(every), empty: !flat(document.body?.innerText) && !every.some((e) => /^(img|svg|canvas|video|input|iframe)$/i.test(e.tagName) && seen(e)), blind: [...new Set(blind)].slice(0, 12), more: Math.max(0, found.length - 500), things: found.slice(0, 500).map(({ e, key, ...x }) => JSON.parse(JSON.stringify(x))) }
})()`
/** One window further down, in the page and in every large part of it that scrolls by itself; `0`: back to the top. True: there is more. */
export const scrollOn = (step: number): string => `(() => {
  let more = false
  for (const e of [document.scrollingElement, ...document.querySelectorAll('body, body *')]) {
    if (!e || e.scrollHeight - e.clientHeight < 40 || e.clientHeight < innerHeight * 0.4 || (e !== document.scrollingElement && !/auto|scroll/.test(getComputedStyle(e).overflowY))) continue
    e.scrollTo({ top: ${step} * e.clientHeight * 0.85, behavior: 'instant' })
    if (e.scrollTop + e.clientHeight < e.scrollHeight - 8) more = true
  }
  return more
})()`
