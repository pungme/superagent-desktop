import { ipcMain, type BrowserWindow, type Session, type WebContents } from 'electron'
import { randomUUID } from 'crypto'
import { settingGet, settingSet } from './computer-settings'
import { namesIncognito } from './incognito-ids'
import { isId, isOneOf, speaksFor } from './pane-caller'
import {
  askWords,
  canRemember,
  parseGrants,
  permissionRule,
  siteOf,
  withGrant,
  type PermissionDetails,
  type Remembered,
  type SiteGrants,
  type SiteKind
} from '../shared/site-permissions'

/**
 * Asks the person before a website uses something of theirs (rules: shared/site-permissions.ts).
 *
 * - The question is a bar in Superagent's own window, over no page: a page cannot draw, press or time it,
 *   and computer use is refused there (`data-agent-off`). Only the window that page is in may read or answer
 *   it (pane-caller.ts), and not in the first half second, so a click meant for the page is never a yes.
 * - Only a page on screen, and only its own top document's site, may ask. Hidden pages (an agent's), frames
 *   of other sites and pop-ups are refused, and nothing is remembered from that.
 * - Kept answers are in the sealed settings (computer-settings.ts): an agent's shell cannot write itself one.
 */

const KEY = 'browser:site-permissions'
const ANSWER_AFTER_MS = 500
const MAX_WAITING = 5

interface Pane {
  id: string
  window: BrowserWindow
  visible: boolean
}
interface Waiting {
  id: string
  pane: Pane
  wc: WebContents
  site: string
  kind: SiteKind
  about?: string
  shownAt: number
  answer: (yes: boolean) => void
}

export interface PermissionCard {
  id: string
  title: string
  detail?: string
  remember: boolean
}

let findPane: (wc: WebContents) => Pane | null = () => null
/** The question must be seen: a page in full screen steps back first. */
let beforeAsking: (pane: Pane) => void = () => {}
const waiting: Waiting[] = []
/** Yes for now: until the page leaves the site. By page, "site kind [about]". */
const forNow = new WeakMap<WebContents, Set<string>>()
/** Closed without an answer: not asked again until the page is loaded anew. */
const closed = new WeakMap<WebContents, Set<string>>()
const watched = new WeakSet<WebContents>()

const noteKey = (site: string, kind: SiteKind, about?: string): string =>
  `${site} ${kind}${kind === 'files' ? ` ${about ?? ''}` : ''}`
const note = (map: WeakMap<WebContents, Set<string>>, wc: WebContents, key: string): void => {
  const set = map.get(wc) ?? new Set<string>()
  map.set(wc, set.add(key))
}

/** An incognito chat's answers are for now only: a kept one is a list of the sites it opened. */
const mayRemember = (w: Waiting): boolean => canRemember(w.kind) && !namesIncognito(w.pane.id)

const grants = (): SiteGrants => parseGrants(settingGet(KEY))

export function siteGrants(site: string): Partial<Record<SiteKind, Remembered>> {
  return grants()[site] ?? {}
}

export function setSiteGrant(site: string, kind: SiteKind, value: Remembered | null): void {
  settingSet(KEY, JSON.stringify(withGrant(grants(), site, kind, value)))
}

/** The card a pane shows now: its oldest question. */
function cardOf(paneId: string): PermissionCard | null {
  const w = waiting.find((x) => x.pane.id === paneId)
  if (!w) return null
  if (!w.shownAt) w.shownAt = Date.now()
  return { id: w.id, ...askWords(w.site, w.kind, w.about), remember: mayRemember(w) }
}

function show(pane: Pane): void {
  if (!pane.window.isDestroyed())
    pane.window.webContents.send(`browser:permission:${pane.id}`, cardOf(pane.id))
}

function settle(w: Waiting, yes: boolean): void {
  const i = waiting.indexOf(w)
  if (i < 0) return
  waiting.splice(i, 1)
  w.answer(yes)
  show(w.pane)
}

/** A page that goes elsewhere takes its questions and its "for now" with it. */
function watch(wc: WebContents): void {
  if (watched.has(wc)) return
  watched.add(wc)
  const drop = (): void => {
    for (const w of waiting.filter((x) => x.wc === wc)) settle(w, false)
  }
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return
    drop()
    closed.delete(wc)
    const site = siteOf(d.url)
    const kept = [...(forNow.get(wc) ?? [])].filter((k) => site && k.startsWith(`${site} `))
    forNow.set(wc, new Set(kept))
  })
  wc.once('destroyed', drop)
}

/** What is known without asking: a kept answer, or a yes for now. Undefined: nobody has said. */
function known(wc: WebContents, site: string, kind: SiteKind, about?: string): boolean | undefined {
  if (canRemember(kind)) {
    const kept = siteGrants(site)[kind]
    if (kept) return kept === 'allow'
  }
  return forNow.get(wc)?.has(noteKey(site, kind, about)) || undefined
}

export function guardSession(
  ses: Session,
  paneOf: typeof findPane,
  before: typeof beforeAsking = () => {}
): void {
  findPane = paneOf
  beforeAsking = before
  ses.setDevicePermissionHandler(() => false)
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const rule = permissionRule(permission, details)
    if (rule.do !== 'ask') return rule.do === 'allow'
    // A page that only looks sees "no" until the person said yes: Electron has no "would ask" to give it.
    const top = wc && !wc.isDestroyed() ? siteOf(wc.getURL()) : null
    if (!wc || !top || siteOf(details.requestingUrl ?? requestingOrigin) !== top) return false
    return known(wc, top, rule.kind, details.filePath) === true
  })
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const rule = permissionRule(permission, details as PermissionDetails)
    if (rule.do !== 'ask') return callback(rule.do === 'allow')
    const site = siteOf(wc.getURL())
    const { kind } = rule
    const about =
      ('externalURL' in details && details.externalURL) ||
      ('filePath' in details && details.filePath) ||
      undefined
    if (!site || siteOf(details.requestingUrl) !== site) return callback(false)
    const said = known(wc, site, kind, about)
    if (said !== undefined) return callback(said)
    const pane = findPane(wc)
    if (
      !pane?.visible ||
      closed.get(wc)?.has(noteKey(site, kind)) ||
      waiting.filter((w) => w.wc === wc).length >= MAX_WAITING
    )
      return callback(false)
    beforeAsking(pane)
    watch(wc)
    let over = false
    waiting.push({
      id: randomUUID(),
      pane,
      wc,
      site,
      kind,
      about,
      shownAt: 0,
      answer: (yes) => {
        if (!over) callback(yes)
        over = true
      }
    })
    show(pane)
  })
}

const ANSWERS = ['allow', 'once', 'block', 'close'] as const
export type PermissionAnswer = (typeof ANSWERS)[number]

export function registerSitePermissionsIpc(): void {
  ipcMain.handle('browser:permission-now', (e, paneId: unknown): PermissionCard | null => {
    const w = isId(paneId) && waiting.find((x) => x.pane.id === paneId)
    return w && speaksFor(e, w.pane.window) ? cardOf(w.pane.id) : null
  })
  ipcMain.handle('browser:permission-answer', (e, id: unknown, answer: unknown): boolean => {
    const w = isId(id) && waiting.find((x) => x.id === id)
    if (!w || !speaksFor(e, w.pane.window) || !isOneOf(ANSWERS, answer)) return false
    const yes = answer === 'allow' || answer === 'once'
    if (yes && (!w.shownAt || Date.now() - w.shownAt < ANSWER_AFTER_MS)) return false
    if (answer === 'allow' && mayRemember(w)) setSiteGrant(w.site, w.kind, 'allow')
    else if (yes && w.kind !== 'app') note(forNow, w.wc, noteKey(w.site, w.kind, w.about))
    else if (answer === 'block' && mayRemember(w)) setSiteGrant(w.site, w.kind, 'block')
    else if (!yes) note(closed, w.wc, noteKey(w.site, w.kind))
    settle(w, yes)
    return true
  })
}
