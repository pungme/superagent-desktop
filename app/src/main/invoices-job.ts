import { app, nativeImage } from 'electron'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { cleanCompany, movedSum, nowRead, openDoubts, REMARK, type Doubt, type Facts } from '../shared/invoice-facts'
import {
  addressDoubt,
  type Sited,
  INVOICES_ID,
  keepsOut,
  remember,
  mayBeCompany,
  sameCompany,
  stateOf,
  tally,
  tallyWords,
  WHY,
  expected,
  type Row,
  type RowState,
  type Tally,
  type Senders,
  type Why
} from '../shared/invoices'
import { isMonth, likelyMonth, monthAfter, monthWords } from '../shared/months'
import { aboutOne, arrange, besideWords, dayWords, endsOf, groupOf, isIn, isOut, mailFor, mailWords, mayBeOne, ownable, pairOf, place, plainNumber, quietWords, second, twinIn, goesFirst, type Line, type OpenMail, type Own } from '../shared/invoice-mails'
import type { AppAgentState, AppGiven } from '../shared/user-apps'
import { kindOf, markFromWeb, markOf, nameFor, partName, plainFiles, putFile, realFolder, sameIn, type Kind } from './invoice-files'
import { MAX_FILE } from './invoice-mime'
import { inPlace, reach, readIn, takePlace, type Place } from './invoice-place'
import { grant, revoke, type Grip, type Power, type Run } from './invoice-run'
import { mailConnected } from './mail'
import { getChatProvider, getDb, kvGet, kvSet } from './store'
import { appPaths, type AppPaths } from './user-app-files'
import { handIn } from './user-app-hand'
import { keptIn, type Kept } from './user-app-start'
import { registerAppSteps } from './user-app-steps'

/**
 * The month "Get my invoices" is on, and what is known of it. The rows are main's own (kv), told to the page as
 * they change; the agent never writes one. What the person changed in the page is theirs and is read back from it.
 */
export interface Job {
  month: string
  folder: string
  /** The folders themselves, known again even when something else stands at their path (invoice-place.ts). */
  place: Place
  at: number
  phase: 'mail' | 'sites' | 'done' | 'stopped'
  /** What the last press asked for, for "Try again". What it may do now is not here but in invoice-run.ts. */
  powers: Power[]
  row?: string
  /** Per month whose mails were gone through to the end: whether the mailbox was too large, in words, or nothing. */
  looked?: Record<string, string>
}
export interface Rec {
  id: string
  key: string
  name: string
  site: string
  state: RowState
  why?: Why
  note?: string
  /** In cents. */
  facts?: Facts
  /** Of one the person dated into this month: what the paper itself says. `facts` has their day and sum. */
  own?: Facts
  /** The month of its first line, for one that has no day of its own. */
  home?: string
  /** How many times that file was dated into another month before this line: of its lines the last one counts. */
  turn?: number
  /** The marks of the papers that may be the same invoice (`mayBeOne`): asked about, each by itself, while both count. Of two, one of them has the other here. */
  twins?: string[]
  /** Its name in the month's folder, and the mark of what it held. */
  file?: string
  mark?: string
  from?: Row['from']
  /** The one mail this line stands for: the one it was made for, or the one its paper answers when it came another way. */
  mail?: string
  /** The site of the address its paper was mailed from, and whether that is not one known for its name. */
  via?: string
  strange?: true
  /** It does not count while that line, with that paper, is here: they are one expense (`place`). */
  beside?: { id: string; mark: string; sure: boolean; /** Only because nobody could read one of them (`workOut`). */ unread?: true }
}
const paths = (id: string): AppPaths => appPaths(join(app.getPath('userData'), 'apps'), id)
const json = <T>(key: string, or: T): T => {
  try {
    return (JSON.parse(kvGet(key) ?? 'null') as T | null) ?? or
  } catch {
    return or
  }
}
export const jobOf = (id: string): Job | undefined => json<Job | undefined>(`invoices.job:${id}`, undefined)
const setJob = (id: string, j: Job): void => kvSet(`invoices.job:${id}`, JSON.stringify(j))
/** Notes something on the job that is there. */
export const noteJob = (id: string, o: Partial<Job>): void => {
  const j = jobOf(id)
  if (j) setJob(id, { ...j, ...o })
}
export const sendersOf = (id: string): Senders => json(`invoices.senders:${id}`, {})
export const saveSenders = (id: string, s: Senders): void => kvSet(`invoices.senders:${id}`, JSON.stringify(s))
export const rowsOf = (id: string, month: string): Rec[] => json(`invoices.rows:${id}:${month}`, [])
const saveRows = (id: string, month: string, r: Rec[]): void => kvSet(`invoices.rows:${id}:${month}`, JSON.stringify(r))
export const recall = (what: 'accountant' | 'sheet', id: string): string => kvGet(`invoices.${what}:${id}`) ?? ''
export const keepInMind = (what: 'accountant' | 'sheet', id: string, v: string): void => kvSet(`invoices.${what}:${id}`, v)

// ---------- the start ----------
/** The person's Documents; a test copy has its own. */
const documents = (): string => (process.env.COVE_USER_DATA ? join(process.env.COVE_USER_DATA, 'Documents') : app.getPath('documents'))
const lastFolder = (id: string): string => kvGet(`invoices.folder:${id}`) || join(documents(), 'Invoices')

const invoicesOffer = (a: { id: string }): AppAgentState['offer'] => ({ month: likelyMonth(new Date()), folder: lastFolder(a.id), ...(jobOf(a.id) ? {} : { first: true }) })
/** What it does itself around a start (user-app-steps.ts). Only one start at a time, so a run after `ready` is that start's. */
export const registerInvoiceSteps = (): void =>
  registerAppSteps(INVOICES_ID, {
    ready: async (a, given, kept) => {
      try {
        return await readyInvoices(a, given, kept)
      } catch (e) {
        // Allowed and then not kept: nothing stays allowed.
        invoicesOver(a.id)
        throw e
      }
    },
    over: (id) => invoicesOver(id),
    offer: invoicesOffer
  })

/** Before its agent hears of it. Nothing but the person's own start comes here (user-app-start.ts). */
export async function readyInvoices(a: { id: string; catalogId: string | null; chatId: string }, g: AppGiven, kept: Kept): Promise<{ why: string; mail?: true } | undefined> {
  if (process.platform !== 'darwin') return { why: 'This agent reads Apple Mail, so it needs a Mac.' }
  // Codex has a shell nobody can hold back here (shared/invoices.ts invoicesToolRefusal).
  if (getChatProvider(a.chatId) === 'codex') return { why: 'This agent reads what strangers wrote, so it has to run on Claude. Choose Claude under its chat.' }
  if (!mailConnected()) return { why: 'Apple Mail is not connected yet.', mail: true }
  const was = jobOf(a.id)
  // "Get it", a button or a follow-up is about the month on the page.
  const about = [g.item?.slice(0, 7), kept.month, was?.month].find(isMonth)
  if (g.month === undefined) {
    if (!was || !about) return { why: 'Choose a month and a folder first.' }
    const { powers, row } = g.again ? { powers: was.powers, row: was.row } : powersOf(g)
    try {
      // Another month of the same folder; the folder itself has to be the one that was chosen.
      if (about === was.month) reach(was.place)
      const place = about === was.month ? was.place : takePlace(was.folder, about)
      if (place.is.ino !== was.place.is.ino || place.is.born !== was.place.is.born) return { why: GONE }
      return begin(a, { ...was, month: about, place, powers, row })
    } catch {
      return { why: GONE }
    }
  }
  const asked = g.paths?.[0] ?? ''
  if (!isMonth(g.month) || g.month > likelyMonth(new Date(Date.now() + 40 * 864e5))) return { why: 'That month has not come yet.' }
  try {
    // Only our own default is made; a chosen folder is there.
    if (asked === join(documents(), 'Invoices') && !existsSync(asked)) mkdirSync(asked, { recursive: true })
  } catch {
    return { why: 'Superagent may not write into Documents. Choose another folder.' }
  }
  const folder = realFolder(asked, homedir())
  if (!folder) return { why: `“${basename(asked)}” cannot take the invoices. Choose another folder.` }
  let place: Place
  try {
    place = takePlace(folder, g.month)
  } catch (e) {
    return { why: `${basename(folder)} cannot take the invoices: ${String((e as Error).message ?? e).slice(0, 120)}` }
  }
  kvSet(`invoices.folder:${a.id}`, folder)
  return begin(a, { month: g.month, folder, place, at: Date.now(), phase: 'mail', powers: ['mail', 'sites', 'table'], looked: was?.looked })
}
const GONE = 'The folder is not the one you chose any more. Press New and choose it again.'
const AN_ADDRESS = /[^\s@<>,;]+@[a-z0-9-]+(\.[a-z0-9-]+)+/i
/** What a press may do: its own work and nothing else. Typed words may add a company and fetch; a draft only with an address in them. */
export function powersOf(g: AppGiven): { powers: Power[]; row?: string } {
  if (g.item) return { powers: ['sites', 'table'], row: g.item }
  if (g.action?.startsWith('Look again')) return { powers: ['mail', 'sites', 'table'] }
  if (g.action?.startsWith('Update')) return { powers: ['table'] }
  if (g.action?.startsWith('Send')) return { powers: ['draft'] }
  if (g.action) return { powers: [] }
  return { powers: ['add', 'sites', 'table', ...(AN_ADDRESS.test(g.words ?? '') ? (['draft'] as const) : [])] }
}
function begin(a: { id: string; chatId: string }, was: Job): undefined {
  learnTheirs(a.id)
  const run = grant(a.id, a.chatId, was.powers, was.row)
  if (!run.powers.includes('mail')) return void setJob(a.id, was)
  const { [was.month]: _, ...looked } = was.looked ?? {}
  setJob(a.id, { ...was, at: run.at, phase: 'mail', looked })
  tellMails(a.id, was.month)
  tellMonth(a.id, 'mail', { cut: false, left: '', why: '', aside: [] })
  sweepParts(was.place)
}
/** Halves of ours that a crash left in the month's folder: only names nobody else gives. */
function sweepParts(p: Place): void {
  const [head, tail] = partName().split(/[0-9a-f]{8}-[0-9a-f-]{27}/)
  try {
    inPlace(p, (dir) => {
      for (const n of readdirSync(dir)) if (n.startsWith(head) && n.endsWith(tail) && /^[0-9a-f-]{36}$/.test(n.slice(head.length, -tail.length))) rmSync(join(dir, n), { force: true })
    })
  } catch {
    // Then the first file says that the folder is not there.
  }
}

/** Its chat is quiet and the job was not finished: the page says so, instead of looking busy. */
export function invoicesOver(id: string, only?: Run, why = ''): void {
  if (only && !revoke(id, only)) return
  revoke(id)
  const j = jobOf(id)
  if (!j || j.phase === 'done' || j.phase === 'stopped') return
  for (const r of rowsOf(id, j.month)) if (r.state === 'fetching') setWhy(id, j, r.id, 'later')
  tellMonth(id, 'stopped', { why })
}
/** Its app is gone: nothing of what was kept here stays. */
export function forgetInvoices(id: string): void {
  revoke(id)
  getDb().prepare("DELETE FROM kv WHERE key GLOB 'invoices.*:' || ? OR key GLOB 'invoices.*:' || ? || ':*'").run(id, id)
}

/** What the page shows of the month as a whole. */
export function tellMonth(id: string, phase: Job['phase'], more: Record<string, unknown> = {}): void {
  const j = jobOf(id)
  if (!j) return
  setJob(id, { ...j, phase })
  handIn(paths(id), { say: '', mine: true, put: { months: [{ id: j.month, folder: monthName(j), at: j.at, phase, ...more }] } })
}
/** The draft is in Mail: said on the month it is of, whatever the person has started since. That one is not touched. */
export function noteDraft(id: string, month: string, to: string): void {
  handIn(paths(id), { say: '', mine: true, put: { months: [{ id: month, draft: to }] } })
}
/** "~/Documents/…": how the person knows it. */
const tilde = (path: string): string => path.replace(new RegExp(`^${homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/)`), '~')
const monthName = (j: Job): string => tilde(join(j.folder, j.month))

// ---------- the rows ----------
/** What is here of the months around: an invoice is paid, and its receipt comes, weeks later. */
const AROUND = [-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6]
/** Every month that has a line, and those around that one: what belongs together is not cut by the month looked at. */
const monthsOf = (id: string, month: string): string[] => [...new Set([month, ...AROUND.map((n) => monthAfter(month, n)), ...[...onPage(id).keys()].map((x) => x.slice(0, 7)).filter(isMonth)])]
/** The table of that month is not as things stand now. */
const tellChanged = (id: string, month: string): void => void handIn(paths(id), { say: '', mine: true, put: { months: [{ id: month, changed: true }] } })
/** The entries as the page has them, with what the person changed: `mine` names those fields, `out` leaves one out. */
interface Page { id: string; mine?: string[]; /** Doubts they said they checked, by what they are about. */ seen?: string[]; out?: boolean; /** The paper that was there when they left it out. */ outFor?: string; /** The site they said is that company's. */ theirs?: string; /** The paper they said counts too, beside another like it. */ both?: string; /** Each two papers they said are two (`pairOf`). */ two?: string[]; date?: string; /** When they said that day. */ dayAt?: number; amount?: number; cur?: string; tax?: number; number?: string; name?: string; /** The paper `mine` and `seen` were said about. */ said?: string }
/** What the person said counts for the paper they said it about, never for the next one on the same line. */
const saidOf = (p: Page | undefined, r: Rec): Page | undefined => (p && p.said === r.mark ? p : undefined)
const onPage = (id: string): Map<string, Page> => new Map((keptIn(paths(id)).lists('invoices') as unknown as Page[]).map((r) => [r.id, r]))
/** Of lines that each point at the next and back at the first, this one counts: an invoice before its receipt. The page has the same rule. */
const firstOf = (a: Rec, b: Rec): Rec => (Number(!!aboutOne(paperOf(a))) - Number(!!aboutOne(paperOf(b))) || (a.id < b.id ? -1 : 1)) < 0 ? a : b
/** The line this one does not count beside, as things stand now: gone, changed or undone by the person, this one counts again. Never all of them at once: of a ring, one counts. */
export function restsOn(id: string, r: Rec, page: Map<string, Page>): Rec | undefined {
  const o = pointsAt(id, r, page)
  const ring = [r]
  for (let x = o; x; x = pointsAt(id, x, page)) {
    if (x.id === r.id) return ring.reduce(firstOf).id === r.id ? undefined : o
    if (ring.some((y) => y.id === x!.id)) break
    ring.push(x)
  }
  return o
}
function pointsAt(id: string, r: Rec, page: Map<string, Page>): Rec | undefined {
  // "Count it too" is about another paper: the same one is counted once, where they dated it.
  if (!r.beside || r.state !== 'found' || (page.get(r.id)?.both === r.mark && r.beside.mark !== r.mark)) return undefined
  const o = rowsOf(id, r.beside.id.slice(0, 7)).find((x) => x.id === r.beside!.id)
  return o?.state === 'found' && o.mark === r.beside.mark ? o : undefined
}
/** They said it is the same as the paper it rests beside: of those two only. */
const saidSame = (r: Rec, page: Map<string, Page>): boolean => !!saidOf(page.get(r.id), r)?.seen?.includes(`beside ${r.beside?.mark}`)
/** Nothing to ask about it: one expense for certain, or by the person's word. What they left out settles only that paper. The page has the same rule. */
const settledBeside = (r: Rec, o: Rec, page: Map<string, Page>): boolean => r.mark === o.mark || (!!r.beside?.sure && !isOut(page.get(o.id), o.mark)) || saidSame(r, page)
/** Why it does not count, as things stand now. The page has the same words. */
export function whyBeside(note: string, is: { mark?: string; month: string }, o: { mark?: string; month: string; date?: string; out: boolean }): string {
  if (is.mark !== o.mark) return o.out ? `${note.replace(', and counts there', '')} You left that one out.` : note
  return `You dated it ${o.date?.startsWith(o.month) ? `${dayWords(o.date)}${o.date.slice(0, 4) === is.month.slice(0, 4) ? '' : ` ${o.date.slice(0, 4)}`}` : `into ${monthWords(o.month)}`}. ${o.out ? 'You left it out there.' : 'It counts there.'}`
}
/** Not counted, and why: for the table and the draft. */
export function resting(id: string, month: string): { rec: Rec; name: string; why: string; sure: boolean; /** Its file goes along: nobody could read one of the two, or it is the invoice of a receipt that counts because the person said so. */ along: boolean; facts: Facts }[] {
  const page = onPage(id)
  return rowsOf(id, month).flatMap((r) => {
    const o = isOut(page.get(r.id), r.mark) ? undefined : restsOn(id, r, page)
    const to = o?.id.slice(0, 7)
    // Dated away and back again: this very paper counts here, on its other line.
    if (!o || !to || (o.mark === r.mark && to === month)) return []
    const sure = settledBeside(r, o, page)
    const day = saidOf(page.get(o.id), o)?.mine?.includes('date') ? page.get(o.id)!.date : o.facts?.date
    return [{ rec: r, name: r.name, why: whyBeside(r.note ?? '', { mark: r.mark, month }, { mark: o.mark, month: to, date: day || undefined, out: isOut(page.get(o.id), o.mark) }), sure, along: sure ? goesFirst(r.facts!, o.facts!) : !!r.beside!.unread, facts: r.facts! }]
  })
}
/** What goes into the zip of a month: all that counts, and those that go along (`more`). */
export function forZip(id: string, month: string): { files: Rec[]; more: Rec[] } {
  const more = resting(id, month).filter((r) => r.along).map((r) => r.rec)
  return { files: [...known(id, month).map((k) => k.rec).filter((r) => r.state === 'found'), ...more], more }
}
const money = (c: number | undefined): number | undefined => (c === undefined ? undefined : c / 100)

/** What is asked about two papers, as things stand now: the same on the page (`asks` in catalog/invoices.html). */
function twinDoubts(id: string, month: string, r: Rec, page: Map<string, Page>, counting: () => { told: Set<string>; at: Map<string, { x: Rec; m: string }> }): Doubt[] {
  if (r.state !== 'found' || isOut(page.get(r.id), r.mark) || restsOn(id, r, page)) return []
  // Beside this one, and nobody has said yet that it is the same.
  const here = rowsOf(id, month).filter((x) => x.beside?.id === r.id && restsOn(id, x, page) && !isOut(page.get(x.id), x.mark) && !settledBeside(x, r, page))
  const { told, at } = r.twins?.length ? counting() : { told: new Set<string>(), at: new Map<string, { x: Rec; m: string }>() }
  const both = (r.twins ?? []).filter((m) => !told.has(pairOf(r.mark!, m))).flatMap((m) => at.get(m) ?? [])
  const which = (x: Rec): string => [paperOf(x).number, paperOf(x).date && dayWords(paperOf(x).date!)].filter(Boolean).join(', ')
  return [
    ...both.map(({ x, m }) => ({ of: 'second' as const, say: twinIn(m === month ? undefined : m, both.filter((o) => o.m === m).length > 1 ? which(x) : undefined) })),
    ...here.map((x) => ({ of: 'second' as const, say: second(paperOf(r), paperOf(x), x.beside!.unread) }))
  ]
}
/** They said since that it counts too: then it was not taken from its month after all. */
const countsToo = (id: string, row: string, page: Map<string, Page>): boolean => { const both = page.get(row)?.both; return !!both && both === rowsOf(id, row.slice(0, 7)).find((x) => x.id === row)?.mark }
/** What stands for this one now: the paper's word, and the person's over it. */
export interface Known { rec: Rec; name: string; date?: string; amount?: number; cur?: string; tax?: number; number?: string; doubts: Doubt[]; /** Said, and nothing to ask: see `REMARK`. */ remark: string; state: RowState }
/** `outToo`: also those the person left out. */
export function known(id: string, month: string, outToo = false): Known[] {
  const page = onPage(id)
  // All papers that count now, whatever their month, and what the person said of two: read once, and only when asked for.
  let all: { told: Set<string>; at: Map<string, { x: Rec; m: string }> } | undefined
  const counting = (): NonNullable<typeof all> => (all ??= {
    told: new Set([...page.values()].flatMap((p) => p.two ?? [])),
    at: new Map(monthsOf(id, month).flatMap((m) => rowsOf(id, m).filter((x) => x.mark && x.state === 'found' && !isOut(page.get(x.id), x.mark) && !restsOn(id, x, page)).map((x) => [x.mark!, { x, m }] as const)))
  })
  return rowsOf(id, month)
    .filter((r) => (outToo || !isOut(page.get(r.id), r.mark)) && !restsOn(id, r, page))
    .map((rec) => {
      const f = rec.facts
      const p = saidOf(page.get(rec.id), rec)
      const mine = new Set(p?.mine ?? [])
      const own = <T>(k: keyof Page, or: T): T => (mine.has(k) ? (p![k] as T) : or)
      const date = own('date', f?.date)
      // Corrected into another month: it may be booked there too. The page has the same rule.
      const strays: Doubt[] = rec.state === 'found' && mine.has('date') && date && date.slice(0, 7) !== month ? [{ of: 'month', say: `Its day is in ${monthWords(date.slice(0, 7))}. It counts there once you look for that month’s invoices.` }] : []
      return { rec, state: rec.state, name: cleanCompany(own('name', rec.name)) || rec.name, date, amount: own('amount', money(f?.amount)), cur: own('cur', f?.cur), tax: own('tax', money(f?.tax)), number: own('number', f?.number), remark: rec.state === 'found' && f?.remark && !(f.remark === 'name' && (mine.has('amount') || p?.seen?.includes('remark'))) ? REMARK[f.remark] : '', doubts: [...twinDoubts(id, month, rec, page, counting), ...openDoubts([...(f?.doubts ?? []).filter((d) => !d.by || !countsToo(id, d.by, page)), ...strays], p)] }
    })
}
export const tallyOf = (rows: Known[]): Tally => tally(rows.map((k) => ({ ...k, doubts: k.doubts.map((d) => d.say) })))
/** Why the mails themselves were not all gone through. A pass that never came to its end is no whole month either. */
export const cutOf = (id: string, month: string): string => jobOf(id)?.looked?.[month] ?? `${NOT_THROUGH} Press Look again.`
const NOT_THROUGH = 'The mail was not gone through to the end.'
/** The same for the accountant, who has no such button: that one sentence of ours, never words of a name. */
export const cutForThem = (cut: string): string => (cut === `${NOT_THROUGH} Press Look again.` ? NOT_THROUGH : cut)

// ---------- the mails ----------
const mailsOf = (id: string, month: string): OpenMail[] => json(`invoices.mails:${id}:${month}`, [])
/** The mails nobody has an answer for (shared/invoice-mails.ts), as things stand now. */
export const openMails = (id: string, month: string): OpenMail[] => mailEnds(id, month).open
function mailEnds(id: string, month: string): ReturnType<typeof endsOf> {
  const here = new Map<string, Set<string>>()
  for (const by of [-3, -2, -1, 0, 1])
    for (const r of rowsOf(id, monthAfter(month, by))) if (r.state === 'found' && r.facts?.number) here.set(r.key, (here.get(r.key) ?? new Set()).add(plainNumber(r.facts.number)))
  const said = (keptIn(paths(id)).lists('mails') as { id?: unknown; ok?: unknown }[]).filter((m) => m.ok === 'have' || m.ok === 'not').map((m) => ({ ok: m.ok, id: String(m.id) }))
  const settled = new Set(said.map((m) => m.id))
  // "Not an invoice" is so in every month; "I have it" is about the month it was said in.
  const none = new Set(said.filter((m) => m.ok === 'not').map((m) => m.id.slice(8)))
  const page = onPage(id)
  const rows = rowsOf(id, month).map((r) => (restsOn(id, r, page) ? { ...r, state: 'beside' } : r))
  // A paper that could be of two months is asked about in both, until the person has said its day on its line.
  const lines = new Map([...AROUND, 0].map((n) => monthAfter(month, n)).flatMap((m) => rowsOf(id, m).filter((r) => r.mark && r.state === 'found').map((r) => [r.mark!, { m, r }] as const)))
  const settledIn = (mark: string): string | undefined => {
    const at = lines.get(mark)
    if (!at || isOut(page.get(at.r.id), mark)) return undefined
    const p = saidOf(page.get(at.r.id), at.r)
    const day = p?.mine?.includes('date') ? String(p.date ?? '') : at.r.facts?.date
    return openDoubts(at.r.facts?.doubts, p).some((d) => d.of === 'date') || (at.m !== month && day?.startsWith(month)) ? undefined : at.m
  }
  const mails = mailsOf(id, month).map((m) => {
    const at = m.papers?.map(settledIn)
    return at?.every((x) => x) ? { ...m, quiet: isIn(at[0]!, m.papers!.every((x) => lines.get(x)?.r.facts?.receipt)) } : m
  })
  return endsOf(mails.filter((m) => !none.has(m.id.slice(8))), rows, here, settled)
}
/** The mails before this month in which its month's look found a paper of this one. */
export const mailsBefore = (id: string, month: string): Set<string> => new Set(mailsOf(id, monthAfter(month, -1)).filter((m) => m.quiet && m.id.endsWith(month)).map((m) => m.id.slice(8, -7)))
/** What the last look through the mails left open, instead of what the one before did. */
export function saveMails(id: string, month: string, mails: OpenMail[]): void {
  const gone = mailsOf(id, month).filter((m) => !mails.some((x) => x.id === m.id))
  kvSet(`invoices.mails:${id}:${month}`, JSON.stringify(mails))
  tellMails(id, month, gone)
}
/** The page shows those that are open. Said again whenever a paper came in: it may be the answer to one. */
export function tellMails(id: string, month: string, gone: OpenMail[] = []): void {
  const all = mailsOf(id, month)
  if (!all.length && !gone.length) return
  const ends = mailEnds(id, month)
  const open = new Set(ends.open.map((m) => m.id))
  handIn(paths(id), { say: '', mine: true, put: { months: [{ id: month, quiet: quietWords(ends.quiet) }], mails: [...all.filter((m) => !m.quiet), ...gone].map((m) => ({ id: m.id, month, name: m.name, day: m.day, subject: m.subject, why: m.why, open: open.has(m.id) })) } })
}
/** For the accountant: without mails of the month after that may be of that one. */
export const mailsToSay = (id: string, month: string): OpenMail[] => openMails(id, month).filter((m) => !m.after)
/** All that is still open of a month, in words. Nobody ever says that a month is whole: only that nothing is open. */
export const leftOf = (id: string, month: string, mails = openMails(id, month), cut = cutOf(id, month)): string => [cut, mailWords(mails), ...resting(id, month).filter((r) => !r.sure).map((r) => `${r.name}: one more paper is not counted. ${r.why}`)].filter(Boolean).join(' ')
/** The other months that ask whether a paper there is one of these: no month says that nothing is open. The page has the same. */
export function askedIn(id: string, month: string): string[] {
  const page = onPage(id)
  const told = new Set([...page.values()].flatMap((p) => p.two ?? []))
  const here = known(id, month).filter((k) => k.state === 'found').map((k) => k.rec.mark!)
  const asks = (m: string): boolean => rowsOf(id, m).some((r) => r.state === 'found' && r.twins?.some((t) => here.includes(t) && !told.has(pairOf(r.mark!, t))) && !isOut(page.get(r.id), r.mark) && !restsOn(id, r, page))
  return here.length ? monthsOf(id, month).filter((m) => m !== month && asks(m)).sort().map((m) => `Still open in ${monthWords(m)}: whether a paper there is the same as one here.`) : []
}
export const words = (id: string, month: string): string => {
  const m = keptIn(paths(id)).lists('months').find((x) => x.id === month) as { aside?: unknown[] } | undefined
  return tallyWords(tallyOf(known(id, month)), month, [leftOf(id, month), ...askedIn(id, month), m?.aside?.length ? 'A file the person saved is not counted: the page says why.' : ''].filter(Boolean).join(' '))
}
/** Companies the person left out because there is nothing to expect: not asked about next month. */
export const leftOut = (id: string, month: string): Rec[] => {
  const page = onPage(id)
  return rowsOf(id, month).filter((r) => isOut(page.get(r.id), r.mark))
}

/** `picture`: null, the paper has none; left out, the one on the page stays. */
export function putRow(id: string, month: string, r: Rec, picture?: Buffer | null): void {
  const all = rowsOf(id, month)
  const at = all.findIndex((x) => x.id === r.id)
  const was = all[at]
  if (at < 0) all.push(r)
  else all[at] = r
  saveRows(id, month, all)
  // Its paper has gone, is back, or is another one: a table of another month that leaned on it is old.
  if (was && (was.state !== r.state || was.mark !== r.mark))
    for (const m of monthsOf(id, month)) if (m !== month && rowsOf(id, m).some((x) => x.beside?.id === r.id)) tellChanged(id, m)
  const f = r.facts
  const mine = new Set(saidOf(onPage(id).get(r.id), r)?.mine ?? [])
  const row: Record<string, unknown> = {
    id: r.id,
    month,
    name: r.name,
    state: r.state,
    // What is the person's to get has no "Get it" that could not help.
    settled: r.state !== 'missing' && r.state !== 'needs',
    paper: r.mark,
    // Empty is said too: nothing of an earlier paper stays on the line.
    date: f?.date ?? '',
    amount: money(f?.amount) ?? '',
    // Money back or money spent: the page asks, and this is the sum it puts a sign on.
    either: money(f?.either?.amount) ?? '',
    eitherTax: money(f?.either?.tax) ?? '',
    cur: f?.cur ?? '',
    tax: money(f?.tax) ?? '',
    number: f?.number ?? '',
    // One that does not count is no invoice of this month: the panel counts by `file`.
    file: r.state === 'found' && !r.beside ? (r.file ?? '') : '',
    kept: r.beside ? (r.file ?? '') : '',
    beside: r.beside?.id ?? '',
    besidePaper: r.beside?.mark ?? '',
    sure: !!r.beside?.sure,
    after: !!r.facts && aboutOne(paperOf(r)),
    // What the line it rests beside says of it, where both are of this month.
    tell: r.beside && r.facts && !r.beside.sure ? all.filter((x) => x.id === r.beside!.id && x.facts).map((x) => second(paperOf(x), paperOf(r), r.beside!.unread)).join('') : '',
    // Many to a line, so that none falls to what a page takes of a list.
    twins: Array.from({ length: Math.ceil((r.twins?.length ?? 0) / 15) }, (_, i) => r.twins!.slice(i * 15, i * 15 + 15).join(' ')),
    which: r.facts ? [paperOf(r).number, paperOf(r).date && dayWords(paperOf(r).date!)].filter(Boolean).join(', ') : '',
    where: r.state === 'found' && r.file ? tilde(join(placeOf(id, month), r.file)) : (r.site ? siteUrl(r.site) : undefined),
    from: r.from,
    note: r.note ?? (r.why ? WHY[r.why] : ''),
    doubts: f?.doubts.map((d) => d.say) ?? [],
    about: f?.doubts.map((d) => d.of) ?? [],
    near: f?.doubts.map((d) => d.by ?? '-') ?? [],
    remark: f?.remark ? REMARK[f.remark] : '',
    // That it is a reminder stays true, whatever the person checked.
    remarkStays: f?.remark === 'reminder',
    // The page offers "This address is theirs" with it.
    address: (r.strange || r.note?.includes(NOT_OPENED)) && ownable(r.via ?? r.site) ? (r.via ?? r.site) : ''
  }
  for (const k of mine) delete row[k]
  const put = (o: object): boolean => handIn(paths(id), { say: '', mine: true, put: { invoices: [{ ...row, ...o }] } }).ok
  // A page that is closed takes only so much in at once: the row matters, its picture does not.
  if (!(picture && put({ picture: small(picture) }))) put(picture === undefined ? {} : { picture: '' })
}
function small(jpg: Buffer): string | undefined {
  const i = nativeImage.createFromBuffer(jpg)
  return i.isEmpty() ? undefined : `data:image/jpeg;base64,${(i.getSize().width > 640 ? i.resize({ width: 640, quality: 'good' }) : i).toJPEG(62).toString('base64')}`
}
export const siteUrl = (site: string): string => `${/^(localhost|127\.0\.0\.1)(:|$)/.test(site) ? 'http' : 'https'}://${site}`

const placeOf = (id: string, month: string): string => join(jobOf(id)?.folder ?? '', month)
/** Filed once, and now gone or another file: said, and not counted. */
export function lostFile(id: string, j: Job, rowId: string): void {
  const r = rowsOf(id, j.month).find((x) => x.id === rowId)
  if (!r) return
  putRow(id, j.month, { ...r, state: stateOf('gone'), why: 'gone', note: undefined, file: undefined })
  // Its other lines rested beside it, and would all count now.
  countOnce(id, j)
}
export function setWhy(id: string, j: Job, rowId: string, why: Why | 'fetching', note?: string): boolean {
  const r = rowsOf(id, j.month).find((x) => x.id === rowId)
  if (!r || r.state === 'found') return false
  putRow(id, j.month, why === 'fetching' ? { ...r, state: 'fetching', note: 'Looking on their site' } : { ...r, state: stateOf(why), why, note })
  return true
}
/** A company with nothing here yet. */
export function addMissing(id: string, j: Job, c: { key: string; name: string; site: string; why: Why; note?: string; mail?: string }): string {
  const all = rowsOf(id, j.month)
  const page = onPage(id)
  // A paper that counts in another month is nothing of this one.
  const have = all.find((r) => r.key === c.key && !restsOn(id, r, page))
  if (have) return have.id
  let row = `${j.month}:${c.key}`
  while (all.some((r) => r.id === row)) row += ':due'
  const why = c.site && keepsOut(c.site) ? 'no_automation' : c.why
  putRow(id, j.month, { id: row, key: c.key, name: c.name, site: c.site, state: stateOf(why), why, note: why === c.why ? c.note : undefined, ...(c.mail ? { mail: c.mail } : {}) })
  return row
}
/**
 * Each company with an open mail gets its line under "Missing", and that line stands for this one mail. One that waits
 * already takes the mail up; one that is here, or that the person left out, does not: then the mail is named by itself.
 */
export function standFor(id: string, j: Job): void {
  const page = onPage(id)
  for (const m of openMails(id, j.month)) {
    // One of the days before, or of the month after, is named by itself: its company may owe nothing for this month.
    if (m.day < `${j.month}-01` || m.after || m.papers) continue
    const why = m.site ? 'site' : 'nowhere'
    const theirs = rowsOf(id, j.month).filter((r) => r.key === m.key && !restsOn(id, r, page))
    if (!theirs.length) addMissing(id, j, { key: m.key, name: m.name, site: m.site, why, note: m.note, mail: m.id })
    const waits = theirs.find((r) => r.state !== 'found' && !r.mark && !r.mail && !isOut(page.get(r.id), r.mark))
    if (waits) putRow(id, j.month, { ...waits, mail: m.id, ...(waits.why === 'none' ? { why, state: stateOf(why), note: m.note } : {}) })
  }
}

/** Who is known by which site, and whether that was so before this month, or the person said it. */
const knownSites = (s: Senders, month: string): Sited[] => Object.values(s).map((k) => ({ name: k.name, site: k.site, before: !!k.added || k.months.some((m) => m < month), ...(k.theirs ? { theirs: k.theirs } : {}) }))
/** "This address is theirs", as the page has it now: taken back there, it is gone here too. */
export function learnTheirs(id: string): void {
  const s = sendersOf(id)
  for (const k of Object.values(s)) delete k.theirs
  for (const p of onPage(id).values()) {
    const r = p.theirs && rowsOf(id, p.id.slice(0, 7)).find((x) => x.id === p.id)
    const site = r && (r.via ?? r.site)
    if (!r || !site || site !== p.theirs || !ownable(site)) continue
    const had = (s[site] ??= { name: r.name, site, months: [] })
    had.theirs = [...new Set([...(had.theirs ?? []), r.name])]
  }
  saveSenders(id, s)
}
const NOT_OPENED = 'So their site is not opened, unless you say that this address is theirs.'
/** A line whose site only a mail gave, under a name that is known from another: the app does not open that one. */
export const strangeSite = (id: string, j: Job, r: Rec): string | undefined => {
  const doubt = r.site ? addressDoubt(r.site, [r.name], [...knownSites(sendersOf(id), j.month), ...rowsOf(id, j.month).map((o) => ({ name: o.name, site: o.site, before: false }))]) : undefined
  return doubt && `${doubt.say} ${NOT_OPENED}`
}

/** What the paper itself says, whatever the person made of it: that is what two papers are compared by. */
const paperOf = (r: Rec): Facts => r.own ?? r.facts!
const homeOf = (r: Rec): string => paperOf(r).date?.slice(0, 7) ?? r.home ?? r.id.slice(0, 7)
const ownOf = (r: Rec): Own => ({ facts: paperOf(r), home: homeOf(r) })
/**
 * One file counts in one month, whatever became of its lines: the one it was dated into last speaks for it, and the others rest
 * beside that one, never beside another paper, or "Count it too" there would count it twice. And lines that point at each other in a ring are parted for good where `restsOn` parts them.
 */
function countOnce(id: string, j: Job): void {
  const page = onPage(id)
  const rows = monthsOf(id, j.month).flatMap((month) => rowsOf(id, month).filter((r) => r.state === 'found' && r.facts && r.mark).map((r) => ({ r, month })))
  const last = new Map<string, Rec>()
  const put = (month: string, r: Rec): void => {
    putRow(id, month, r)
    if (month !== j.month) tellChanged(id, month)
  }
  for (const x of rows) {
    const rests = !!restsOn(id, x.r, page)
    if (!rests && pointsAt(id, x.r, page)) {
      const { beside: _, ...own } = x.r
      put(x.month, (x.r = { ...own, note: '' }))
    }
    const had = last.get(x.r.mark!)
    if (!had || (x.r.turn ?? 0) > (had.turn ?? 0) || ((x.r.turn ?? 0) === (had.turn ?? 0) && !rests && restsOn(id, had, page))) last.set(x.r.mark!, x.r)
  }
  for (const { r, month } of rows) {
    const o = last.get(r.mark!)
    if (o && o.id !== r.id && (r.beside?.id !== o.id || r.beside.mark !== o.mark)) put(month, { ...r, beside: { id: o.id, mark: o.mark!, sure: true }, note: besideWords(paperOf(r), paperOf(o), true, o.id.startsWith(month) ? undefined : o.id.slice(0, 7)) })
  }
}
/** What it was called: by its mail, by itself, and by the person. */
const calledBy = (r: Rec, page: Map<string, Page>): { names: string[]; site: string } => {
  const p = saidOf(page.get(r.id), r)
  return { names: [...new Set([r.name, paperOf(r).company, p?.mine?.includes('name') ? cleanCompany(p.name) : ''].filter((n): n is string => !!n))], site: r.via ?? r.site }
}
/** Which papers may be the same invoice as this one, also of that company under another address: that is only asked, and moves nothing; worked out again each time it is looked at. The question stands on the one that came later. */
function askAbout(id: string, j: Job, mark: string): void {
  const read = monthsOf(id, j.month).flatMap((month) => rowsOf(id, month).filter((r) => r.facts && r.mark).map((r) => ({ r, month })))
  const rows = read.filter(({ r }) => r.state === 'found')
  const page = onPage(id)
  const numberOf = (r: Rec): string => plainNumber(paperOf(r).number)
  const like = (a: Rec, b: Rec): boolean => mayBeOne(ownOf(a), ownOf(b)) && (a.key === b.key || mayBeCompany(calledBy(a, page), calledBy(b, page)))
  // Every invoice that was read, by its number, also one whose file has gone since.
  const bills = new Map<string, Rec[]>()
  for (const { r } of read) if (numberOf(r) && !aboutOne(paperOf(r))) bills.set(numberOf(r), [...(bills.get(numberOf(r)) ?? []), r])
  // A receipt or a reminder that names an invoice which came is about that one, and about none with another number.
  const ofAnother = (a: Rec, b: Rec): boolean => aboutOne(paperOf(a)) && !!numberOf(a) && !!numberOf(b) && numberOf(a) !== numberOf(b) && !!bills.get(numberOf(a))?.some((x) => like(a, x))
  // With its invoice, what was asked about such a receipt before is answered.
  const about = new Set([mark, ...rows.filter(({ r }) => aboutOne(paperOf(r)) && bills.get(numberOf(r))?.some((x) => x.mark === mark)).map(({ r }) => r.mark!)])
  for (const mark of about) askOne(id, j, mark, rows, page, (a, b) => like(a, b) && !ofAnother(a, b) && !ofAnother(b, a))
}
function askOne(id: string, j: Job, mark: string, all: { r: Rec; month: string }[], page: Map<string, Page>, asks: (a: Rec, b: Rec) => boolean): void {
  // As they are now: the paper before this one may have changed them.
  const now = new Map([...new Set(all.map((x) => x.month))].map((m) => [m, new Map(rowsOf(id, m).map((r) => [r.id, r]))]))
  const rows = all.map(({ r, month }) => ({ r: now.get(month)!.get(r.id)!, month }))
  for (const { r: me, month } of rows.filter((x) => x.r.mark === mark)) {
    const others = rows.filter(({ r }) => r.mark !== mark)
    const may = others.filter(({ r }) => asks(me, r))
    const put = (r: Rec, m: string, twins: string[]): void => {
      if (twins.join() === (r.twins ?? []).join()) return
      const { twins: _, ...rest } = r
      putRow(id, m, { ...rest, ...(twins.length ? { twins } : {}) })
      if (restsOn(id, r, page)) return
      if (m !== j.month) tellChanged(id, m)
      // The month of the other one says that this is open, or says it no more (`askedIn`).
      for (const x of rows) if (x.month !== m && x.month !== j.month && twins.includes(x.r.mark!) !== !!r.twins?.includes(x.r.mark!) && !restsOn(id, x.r, page)) tellChanged(id, x.month)
    }
    put(me, month, [...new Set(may.map(({ r }) => r.mark!))].filter((m) => may.some(({ r }) => r.mark === m && !r.twins?.includes(mark))))
    for (const { r, month: m } of others) if (r.twins?.includes(mark) && !may.some((x) => x.r === r)) put(r, m, r.twins.filter((x) => x !== mark))
  }
}
const hasWord = (r: Rec, page: Map<string, Page>): boolean => !!r.own || page.get(r.id)?.both === r.mark || !!saidOf(page.get(r.id), r)?.mine?.length
const lineOf = (id: string, r: Rec, page: Map<string, Page>, here: boolean): Line => ({ ...r, ...(r.own ? { facts: r.own } : {}), ...(r.mark && hasWord(r, page) ? { word: true } : {}), out: isOut(page.get(r.id), r.mark), ...(saidOf(page.get(r.id), r)?.seen?.includes('name') ? { strange: undefined } : {}), rests: !!restsOn(id, r, page), here })
const linesAround = (id: string, month: string, page: Map<string, Page>): Line[] => monthsOf(id, month).filter((m) => m !== month).flatMap((m) => rowsOf(id, m).map((r) => ({ ...lineOf(id, r, page, r.state === 'found'), month: m, moved: r.state === 'found' && movedTo(r, page) === month })).filter((r) => r.moved || AROUND.some((n) => monthAfter(month, n) === m)))
/** The month the person's own word on the day puts a paper into, when that is another one than its line's. */
const movedTo = (r: Rec, page: Map<string, Page>): string | undefined => { const p = saidOf(page.get(r.id), r); const to = p?.mine?.includes('date') ? String(p.date ?? '').slice(0, 7) : ''; return to && to !== r.id.slice(0, 7) ? to : undefined }
/** That very paper from the month's folder where it was filed; undefined when it is not there as it was. */
function fromFolder(at: string, name: string, mark: string | undefined): Buffer | undefined {
  try {
    const data = existsSync(at) ? inPlace(takePlace(dirname(at), basename(at)), (dir) => readIn(dir, name, MAX_FILE)) : undefined
    return data && markOf(data) === mark ? data : undefined
  } catch {
    return undefined
  }
}
/**
 * Papers of the months around whose day the person corrected into this one: filed here from that month's folder, with what
 * they corrected. Their old line stays, says where they are, and counts no more (`stepBack`).
 */
export async function fetchMoved(g: Grip, j: Job, open: (data: Buffer, kind: Kind) => Promise<{ text: string; picture?: Buffer } | 'failed' | null>): Promise<void> {
  const { id } = g.run
  const page = onPage(id)
  // One that was fetched before and whose file has gone since is fetched again, in this same look.
  for (const r of rowsOf(id, j.month)) if (r.state === 'found' && r.own && (!r.file || !inPlace(j.place, plainFiles).includes(r.file))) lostFile(id, j, r.id)
  for (const m of monthsOf(id, j.month).filter((m) => m !== j.month))
    // Left out there is not counted there: its day says that it is of this month.
    for (const k of known(id, m, true)) {
      const r = k.rec
      // Dated away and back again, its old line here does not count: then it gets a new one, with their last word.
      if (r.state !== 'found' || movedTo(r, page) !== j.month || !r.file || rowsOf(id, j.month).some((x) => x.mark === r.mark && x.state === 'found' && !restsOn(id, x, page))) continue
      const data = fromFolder(placeOf(id, m), r.file, r.mark)
      const kind = data && kindOf(data)
      if (!data || !kind) continue
      const paper = await g.wait(open(data, kind))
      if (!paper || paper === 'failed') continue
      // Whose it is was answered on the old line, or is asked again from the paper.
      const whose = k.doubts.some((d) => d.of === 'name')
      const cent = (n: number | undefined): number | undefined => (n === undefined ? undefined : Math.round(n * 100))
      const { maybe: _, either: _e, unasked: _u, ...rest } = r.facts!
      const facts: Facts = { ...rest, ...(whose ? {} : { company: k.name }), date: k.date, dated: true, number: k.number, ...movedSum(r.facts!, cent(k.amount)), cur: k.cur, tax: cent(k.tax), doubts: k.doubts.filter((d) => !['date', 'month', 'name'].includes(d.of) && (d.of !== 'second' || d.by)) }
      fileInvoice(g, j, { key: r.key, company: k.name, site: r.site, facts, own: paperOf(r), home: homeOf(r), dayAt: page.get(r.id)?.dayAt, text: whose ? paper.text : k.name, kind, data, picture: paper.picture, from: r.from ?? 'before', ...(r.via === undefined ? {} : { via: r.via }) })
    }
}
/** The month in which a paper whose own month is not clear is here already, for certain. */
export function monthOf(id: string, j: Job, x: { key: string; company: string; site: string; facts: Facts; text: string; mark: string; via: string }): string | undefined {
  const page = onPage(id)
  const own = rowsOf(id, j.month).map((r) => ({ ...lineOf(id, r, page, r.state === 'found'), month: j.month }))
  const to = place({ ...x, name: x.company, from: 'mail' }, [], knownSites(sendersOf(id), j.month), [...own, ...linesAround(id, j.month, page)])
  return to.end !== 'filed' ? undefined : (to.beside?.sure ? to.beside.line : to.over[0])?.month
}
/** A receipt that counted until its invoice came, or one from an address nobody knows until the company's own did: it stays, says where that one is, and counts no more. */
function stepBack(id: string, j: Job, line: Line, by: { id: string; mark: string; facts: Facts }, s: Senders): void {
  const month = line.month ?? j.month
  const mine = rowsOf(id, month).find((r) => r.id === line.id)
  if (!mine) return
  const same = (r: Rec): boolean => r.mark === by.mark
  const note = (r: Rec): string => besideWords(paperOf(r), by.facts, r.beside!.sure, r.id.startsWith(j.month) ? undefined : j.month, r.beside!.unread)
  const put = (m: string, r: Rec): void => putRow(id, m, { ...r, note: note(r) })
  put(month, { ...mine, beside: { id: by.id, mark: by.mark, sure: same(mine) || !line.strange } })
  // What did not count because of that one does not because of the new one.
  const page = onPage(id)
  for (const m of monthsOf(id, j.month)) for (const r of rowsOf(id, m)) if (r.beside?.id === line.id) put(m, { ...r, beside: { ...r.beside, id: by.id, mark: by.mark, sure: r.beside.sure || same(r) || saidSame(r, page) } })
  if (month === j.month) return
  // That month is another one now: its table is old, and the company may owe it an invoice.
  stillOwed(id, j, line, month, s)
  tellMails(id, month)
  tellChanged(id, month)
}

const COUNTED_IN = 'It was counted in '
/**
 * All papers of one expense worked out again, each time one of them came or was read, where nobody could read one of them or the
 * person has said something of one. The rules for that are `groupOf` and `arrange` (shared/invoice-mails.ts); this only
 * fetches the papers and writes down what comes out. Nothing happens where every paper was read at once: `place` did it.
 */
function workOut(id: string, j: Job, rowId: string): void {
  const page = onPage(id)
  const rows = monthsOf(id, j.month).flatMap((month) => rowsOf(id, month).filter((r) => r.state === 'found' && r.facts && r.mark).map((r) => ({ r, month })))
  const me = rows.find((x) => x.r.id === rowId)?.r
  if (!me) return
  const said = (r: Rec): Page | undefined => saidOf(page.get(r.id), r)
  const two = [...page.values()].flatMap((p) => p.two ?? []).map((x) => x.split(' '))
  const papers = rows.filter(({ r }) => r.key === me.key || r.id === me.beside?.id || r.beside?.id === me.id || r.mark === me.mark || sameCompany(r, me)).map(({ r, month }) => {
    const apart = two.filter((x) => x.includes(r.mark!)).map(([a, b]) => (a === r.mark ? b : a))
    // They answered something about this very line.
    const asked = !!apart.length || !!said(r)?.seen?.some((x) => x.startsWith('second')) || rows.some((x) => x.r.beside?.id === r.id && saidSame(x.r, page))
    const on = restsOn(id, r, page)
    const { strange, out, word } = lineOf(id, r, page, true)
    // What they left out, moved or called the same while it rests is settled too: by them.
    const settled = !!on && (r.beside!.sure || !!out || !!movedTo(r, page) || saidSame(r, page))
    return { r, id: r.id, month, mark: r.mark!, ...ownOf(r), ...(on ? { on: on.id } : {}), settled, ...(!on && (out || word || asked) ? { word: true } : {}), ...(out ? { out } : {}), ...(apart.length ? { apart } : {}), ...(strange ? { strange } : {}) }
  })
  const group = groupOf(papers, rowId) as typeof papers
  const free = group.filter((x) => !x.settled && !x.strange)
  if (!free.some(({ r, on }) => (on ? r.beside!.unread : lineOf(id, r, page, true).word))) return
  const stands = arrange(free)
  const ours = new Set(free.map((x) => x.id))
  const rec = new Map(free.map((x) => [x.id, x]))
  const line = new Map(stands.map((s) => [s.p.id, s.beside?.line ?? s.p]))
  const away = (a: string, b: string): string | undefined => (a === b ? undefined : b)
  const s = sendersOf(id)
  const changed = new Set<string>()
  const put = (month: string, r: Rec, was: Rec): void => {
    if (JSON.stringify(r) === JSON.stringify(was)) return
    putRow(id, month, r)
    changed.add(month)
  }
  // The others that rest beside one of these go with it.
  const others = group.filter((x) => x.on && !ours.has(x.id) && ours.has(x.on))
  for (const { r, month } of others) {
    const to = line.get(r.beside!.id)!
    if (to.id !== r.beside!.id) put(month, { ...r, beside: { ...r.beside!, id: to.id, mark: to.mark, sure: r.beside!.sure || saidSame(r, page) }, note: besideWords(paperOf(r), to.facts, r.beside!.sure, away(month, to.month), r.beside!.unread) }, r)
  }
  for (const { p, beside } of stands) {
    const { r, month, on } = rec.get(p.id)!
    const { beside: was, ...own } = r
    // Those that rest beside it now. Of another month, and counted there before: that month may have been sent already.
    const here = stands.filter((x) => x.beside?.line === p)
    const from = here.find((x) => x.p.month !== month && !rec.get(x.p.id)!.on && !x.p.out && x.p.facts.amount !== undefined)
    const ask = from && !beside ? [{ of: 'second' as const, say: countedIn(from.p.month, from.p.facts), by: from.p.id }] : []
    // That another month was changed stays said as long as it is so. The questions about two papers are not kept here: `askAbout`.
    const keep = r.facts!.doubts.filter((d) => d.of !== 'second' || (!beside && !from && (here.some((x) => x.p.month !== month) || others.some((x) => x.month !== month && line.get(x.on!) === p))))
    // Beside which line they said that it counts: that one may rest beside another now.
    const both = page.get(r.id)?.both === r.mark ? was : undefined
    const told = both && line.get(both.id)
    const link = beside ? { id: beside.line.id, mark: beside.line.mark, sure: beside.sure, ...(beside.unread ? { unread: true as const } : {}) } : told && told.id !== p.id ? { ...both!, id: told.id, mark: told.mark } : both
    put(month, { ...own, ...(link ? { beside: link } : {}), facts: { ...r.facts!, doubts: [...ask, ...keep].filter((d, i, a) => a.findIndex((x) => x.say === d.say) === i) }, note: beside ? besideWords(p.facts, beside.line.facts, beside.sure, away(month, beside.line.month), beside.unread) : on ? '' : r.note }, r)
    if (!beside && on) {
      remember(s, r.key, { name: r.name, site: r.site }, month)
      delete s[r.key].quiet
    }
  }
  for (const { p, beside } of stands) if (beside?.sure && p.month !== j.month && p.month !== beside.line.month && !(rec.get(p.id)!.on && rec.get(p.id)!.r.beside!.sure)) stillOwed(id, j, rec.get(p.id)!.r, p.month, s)
  saveSenders(id, s)
  for (const month of changed) {
    tellMails(id, month)
    tellChanged(id, month)
  }
}
/** What counted in that month does no more: the company may owe it an invoice. */
function stillOwed(id: string, j: Job, r: { key: string; name: string; site: string }, month: string, s: Senders): void {
  const page = onPage(id)
  if (!s[r.key] || rowsOf(id, month).some((x) => x.key === r.key && x.state === 'found' && !restsOn(id, x, page))) return
  s[r.key].months = s[r.key].months.filter((x) => x !== month)
  if (expected(s, month).includes(r.key)) addMissing(id, { ...j, month }, { key: r.key, name: r.name, site: r.site, why: 'none' })
}
const countedIn = (month: string, by: Facts | undefined): string => `${COUNTED_IN}${monthWords(month)} by ${by?.remark === 'reminder' ? 'a reminder of it' : by?.receipt ? 'its receipt' : 'another file of it'}, and is not any more. If you sent that month already, send it again.`

/**
 * One invoice into the folder and onto the page, and the only way there. What becomes of it, and with which doubts, says
 * `place` (shared/invoice-mails.ts), also when it was here before and comes back.
 */
export function fileInvoice(g: Grip, j: Job, x: { key: string; company: string; site: string; facts: Facts; /** What the paper says, where the person dated it here and `facts` is their word. */ own?: Facts; home?: string; /** When they said that day. */ dayAt?: number; text: string; kind: Kind; data: Buffer; picture?: Buffer; from: 'mail' | 'site' | 'before'; via?: string }): 'filed' | 'had' | 'second' | 'else' {
  g.check()
  const { id } = g.run
  const names = inPlace(j.place, plainFiles)
  const all = rowsOf(id, j.month)
  const mark = markOf(x.data)
  const s = sendersOf(id)
  const page = onPage(id)
  // It counts in another month, or may be a stranger's: then the company still owes one for this month.
  const ending = (r: Rec, o: Rec): 'second' | 'else' => (!o.id.startsWith(j.month) && (r.strange || settledBeside(r, o, page)) ? 'else' : 'second')
  const says = x.own ?? x.facts
  const to = place({ ...x, facts: says, ...(x.own ? { word: true } : {}), name: x.company, mark }, all.filter((r) => !x.own || r.mark !== mark).map((r) => lineOf(id, r, page, r.state === 'found' && !!r.file && names.includes(r.file))), knownSites(s, j.month), linesAround(id, j.month, page))
  if (to.end === 'had') {
    const it = all.find((r) => r.id === to.by.id)
    // The same paper where the person dated it is read there too, and keeps their day and sum.
    for (const m of monthsOf(id, j.month)) for (const r of rowsOf(id, m)) {
      if (r.mark !== mark || r.state !== 'found' || !r.facts || (r !== it && r.id !== it?.id && !r.own)) continue
      const [facts, own] = [nowRead(r.facts, x.facts), r.own && nowRead(r.own, x.facts)]
      if (!facts && !own) continue
      putRow(id, m, { ...r, facts: facts ?? r.facts, ...(own ? { own } : {}) })
      tellChanged(id, m)
    }
    if (it) workOut(id, j, it.id)
    countOnce(id, j)
    askAbout(id, j, mark)
    const now = rowsOf(id, j.month).find((r) => r.id === it?.id)
    const other = now && restsOn(id, now, page)
    return other ? ending(now, other) : 'had'
  }
  // Fetched again after its file went: the line it had here, with what they said on it, unless they have dated it anew since.
  const newer = (r: Rec): boolean => { const p = saidOf(page.get(r.id), r); return !!p?.mine?.includes('date') && (p.dayAt ?? 0) < (x.dayAt ?? 0) }
  const again = x.own && all.find((r) => r.mark === mark && r.state !== 'found' && r.own && (x.dayAt !== undefined || r.facts?.date === x.facts.date) && !newer(r))
  const old = all.find((r) => r.id === to.old?.id) ?? (again || undefined)
  const key = again ? again.key : to.key
  const name = old?.name ?? x.company
  // Where the app goes for them stays: no mail changes it.
  const site = to.site
  const wasIn = to.over.filter((r) => r.month)
  const facts = {
    ...x.facts,
    doubts: [
      ...to.doubts,
      // That month may have gone to the accountant already.
      ...wasIn.filter((r) => !r.moved && !r.out).slice(0, 1).map((r) => ({ of: 'second' as const, say: countedIn(r.month!, r.facts), by: r.id })),
      ...x.facts.doubts
    ]
  }
  const file = inPlace(j.place, (dir) => {
    const same = sameIn(dir, x.data)
    if (same) return same
    const made = putFile(dir, nameFor({ date: facts.date, month: j.month, company: name, number: facts.number }, x.kind), x.data)
    void markFromWeb(join(dir, made))
    return made
  })
  const free = !all.some((r) => r.id === `${j.month}:${key}`)
  // The mail a line waited with is answered by a paper only when that is the paper it speaks of.
  const mail = old?.mark === mark ? old.mail : x.from === 'mail' || to.beside ? undefined : mailFor(mailsOf(id, j.month), all.filter((r) => r !== old), key, facts.number)
  const by = to.beside && { id: to.beside.line.id, mark: to.beside.line.mark!, sure: to.beside.sure, ...(to.beside.unread ? { unread: true as const } : {}) }
  let row = old?.id ?? `${j.month}:${key}${free && !by ? '' : `:${mark.slice(0, 6)}`}`
  while (!old && all.some((r) => r.id === row)) row += ':again'
  const turn = 1 + Math.max(0, ...monthsOf(id, j.month).flatMap((m) => rowsOf(id, m).filter((r) => r.mark === mark).map((r) => r.turn ?? 0)))
  putRow(
    id,
    j.month,
    { id: row, key, name, site, state: 'found', note: to.beside ? besideWords(says, to.beside.line.facts!, to.beside.sure, to.beside.line.month, to.beside.unread) : '', ...(by ? { beside: by } : {}), facts, ...(x.own ? { own: x.own, home: x.home, turn } : {}), file, mark, from: x.from, ...(mail ? { mail } : {}), ...(to.via === undefined ? {} : { via: to.via }), ...(to.strange ? { strange: true as const } : {}) },
    x.picture ?? null
  )
  if (x.from !== 'mail') tellMails(id, j.month)
  if (to.beside) {
    workOut(id, j, row)
    countOnce(id, j)
    askAbout(id, j, mark)
    const now = rowsOf(id, j.month).find((r) => r.id === row)!
    const other = restsOn(id, now, page)
    return other ? ending(now, other) : 'filed'
  }
  for (const r of to.over) stepBack(id, j, r, { id: row, mark, facts: says }, s)
  // One from an address nobody knows says nothing about when that company bills.
  if (!to.strange || site) remember(s, key, { name, site }, j.month)
  // Something came after all.
  if (s[key]) delete s[key].quiet
  saveSenders(id, s)
  workOut(id, j, row)
  countOnce(id, j)
  askAbout(id, j, mark)
  const now = rowsOf(id, j.month).find((r) => r.id === row)!
  const other = restsOn(id, now, page)
  return other ? ending(now, other) : 'filed'
}
