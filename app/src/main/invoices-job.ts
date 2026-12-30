import { app, nativeImage } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { cleanCompany, type Facts } from '../shared/invoice-facts'
import {
  INVOICES_ID,
  isMonth,
  keepsOut,
  likelyMonth,
  remember,
  stateOf,
  tally,
  tallyWords,
  WHY,
  type Row,
  type RowState,
  type Senders,
  type Why
} from '../shared/invoices'
import type { AppGiven } from '../shared/user-apps'
import { markFromWeb, markOf, monthFolder, nameFor, putFile, realFolder, sameIn, type Kind } from './invoice-files'
import { mailConnected } from './mail'
import { getChatProvider, kvGet, kvSet } from './store'
import { appPaths, type AppPaths } from './user-app-files'
import { handIn } from './user-app-hand'
import { keptIn, type Kept } from './user-app-start'

/**
 * The month "Get my invoices" is on, and what is known of it. The rows are main's own (kv), told to the page as
 * they change; the agent never writes one. What the person changed in the page is theirs and is read back from it.
 */
export interface Job { month: string; folder: string; at: number; phase: 'mail' | 'sites' | 'done' | 'stopped' }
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
  /** The file's path, once it is in the folder, and its mark. */
  file?: string
  mark?: string
  from?: Row['from']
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

export function invoicesOffer(a: { id: string; origin: string; catalogId: string | null }): { offer?: { month: string; folder: string } } {
  return a.origin === 'ours' && a.catalogId === INVOICES_ID ? { offer: { month: likelyMonth(new Date()), folder: lastFolder(a.id) } } : {}
}

/** Before its agent hears of it. Nothing but the person's own start comes here (user-app-start.ts). */
export async function readyInvoices(a: { id: string; catalogId: string | null; chatId: string }, g: AppGiven, kept: Kept): Promise<{ why: string; mail?: true } | undefined> {
  if (a.catalogId !== INVOICES_ID) return undefined
  if (process.platform !== 'darwin') return { why: 'This app reads Apple Mail, so it needs a Mac.' }
  // Codex has a shell nobody can hold back here (shared/invoices.ts invoicesToolRefusal).
  if (getChatProvider(a.chatId) === 'codex') return { why: 'This app reads what strangers wrote, so its agent has to be Claude. Choose Claude under its chat.' }
  if (!mailConnected()) return { why: 'Apple Mail is not connected yet.', mail: true }
  const was = jobOf(a.id)
  // "Get it", a button or a follow-up is about the month on the page.
  const about = [g.item?.slice(0, 7), kept.month, was?.month].find(isMonth)
  if (g.again && was) return begin(a.id, { ...was, at: Date.now(), phase: 'mail' })
  if (g.month === undefined) {
    if (!was || !about) return { why: 'Choose a month and a folder first.' }
    setJob(a.id, { ...was, month: about })
    return undefined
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
  kvSet(`invoices.folder:${a.id}`, folder)
  return begin(a.id, { month: g.month, folder, at: Date.now(), phase: 'mail' })
}
function begin(id: string, j: Job): undefined {
  setJob(id, j)
  tellMonth(id, 'mail')
}

/** Its chat is quiet and the job was not finished: the page says so, instead of looking busy. */
export function invoicesOver(id: string): void {
  const j = jobOf(id)
  if (!j || j.phase === 'done' || j.phase === 'stopped') return
  for (const r of rowsOf(id, j.month)) if (r.state === 'fetching') setWhy(id, j, r.id, 'later')
  tellMonth(id, 'stopped')
}

/** What the page shows of the month as a whole. */
export function tellMonth(id: string, phase: Job['phase'], more: Record<string, unknown> = {}): void {
  const j = jobOf(id)
  if (!j) return
  setJob(id, { ...j, phase })
  handIn(paths(id), { say: '', mine: true, put: { months: [{ id: j.month, folder: monthName(j), at: j.at, phase, ...more }] } })
}
/** "~/Documents/…": how the person knows it. */
const tilde = (path: string): string => path.replace(new RegExp(`^${homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/)`), '~')
const monthName = (j: Job): string => tilde(join(j.folder, j.month))

// ---------- the rows ----------
/** The entries as the page has them, with what the person changed: `mine` names those fields, `out` leaves one out. */
interface Page { id: string; mine?: string[]; out?: boolean; date?: string; amount?: number; cur?: string; tax?: number; number?: string; name?: string }
const onPage = (id: string): Map<string, Page> => new Map((keptIn(paths(id)).lists('invoices') as unknown as Page[]).map((r) => [r.id, r]))
const money = (c: number | undefined): number | undefined => (c === undefined ? undefined : c / 100)

/** What stands for this one now: the paper's word, and the person's over it. */
export interface Known { rec: Rec; name: string; date?: string; amount?: number; cur?: string; tax?: number; number?: string; doubts: string[]; state: RowState }
export function known(id: string, month: string): Known[] {
  const page = onPage(id)
  return rowsOf(id, month)
    .filter((r) => !page.get(r.id)?.out)
    .map((rec) => {
      const f = rec.facts
      const p = page.get(rec.id)
      const mine = new Set(p?.mine ?? [])
      const own = <T>(k: keyof Page, or: T): T => (mine.has(k) ? (p![k] as T) : or)
      return { rec, state: rec.state, name: cleanCompany(own('name', rec.name)) || rec.name, date: own('date', f?.date), amount: own('amount', money(f?.amount)), cur: own('cur', f?.cur), tax: own('tax', money(f?.tax)), number: own('number', f?.number), doubts: mine.size ? [] : (f?.doubts ?? []) }
    })
}
export const words = (id: string, month: string): string => tallyWords(tally(known(id, month)), month)
/** Companies the person left out because there is nothing to expect: not asked about next month. */
export const leftOut = (id: string, month: string): Rec[] => {
  const page = onPage(id)
  return rowsOf(id, month).filter((r) => page.get(r.id)?.out)
}

export function putRow(id: string, month: string, r: Rec, picture?: Buffer): void {
  const all = rowsOf(id, month)
  const at = all.findIndex((x) => x.id === r.id)
  if (at < 0) all.push(r)
  else all[at] = r
  saveRows(id, month, all)
  const f = r.facts
  const mine = new Set(onPage(id).get(r.id)?.mine ?? [])
  const row: Record<string, unknown> = {
    id: r.id,
    month,
    name: r.name,
    state: r.state,
    settled: r.state === 'found' || r.state === 'fetching',
    date: f?.date,
    amount: money(f?.amount),
    cur: f?.cur,
    tax: money(f?.tax),
    number: f?.number,
    file: r.file ? basename(r.file) : undefined,
    where: r.file ? tilde(r.file) : (r.site ? siteUrl(r.site) : undefined),
    from: r.from,
    note: r.note ?? (r.why ? WHY[r.why] : ''),
    doubts: f?.doubts ?? []
  }
  for (const k of mine) delete row[k]
  const put = (o: object): boolean => handIn(paths(id), { say: '', mine: true, put: { invoices: [{ ...row, ...o }] } }).ok
  // A page that is closed takes only so much in at once: the row matters, its picture does not.
  if (!(picture && put({ picture: small(picture) }))) put({})
}
function small(jpg: Buffer): string | undefined {
  const i = nativeImage.createFromBuffer(jpg)
  return i.isEmpty() ? undefined : `data:image/jpeg;base64,${(i.getSize().width > 640 ? i.resize({ width: 640, quality: 'good' }) : i).toJPEG(62).toString('base64')}`
}
export const siteUrl = (site: string): string => `${/^(localhost|127\.0\.0\.1)(:|$)/.test(site) ? 'http' : 'https'}://${site}`

export function setWhy(id: string, j: Job, rowId: string, why: Why | 'fetching', note?: string): boolean {
  const r = rowsOf(id, j.month).find((x) => x.id === rowId)
  if (!r || r.state === 'found') return false
  putRow(id, j.month, why === 'fetching' ? { ...r, state: 'fetching', note: 'Looking on their site' } : { ...r, state: stateOf(why), why, note })
  return true
}
/** A company with nothing here yet. */
export function addMissing(id: string, j: Job, c: { key: string; name: string; site: string; why: Why; note?: string }): string {
  const have = rowsOf(id, j.month).find((r) => r.key === c.key)
  if (have) return have.id
  const row = `${j.month}:${c.key}`
  const why = c.site && keepsOut(c.site) ? 'no_automation' : c.why
  putRow(id, j.month, { id: row, key: c.key, name: c.name, site: c.site, state: stateOf(why), why, note: why === c.why ? c.note : undefined })
  return row
}

/**
 * One invoice into the folder and onto the page. The same paper, or the same number, is never there twice; one
 * that says the same day and sum without a number of its own is not counted, and that is said.
 */
export function fileInvoice(id: string, j: Job, x: { key: string; company: string; site: string; facts: Facts; kind: Kind; data: Buffer; picture?: Buffer; from: 'mail' | 'site' }): 'filed' | 'had' {
  const all = rowsOf(id, j.month)
  const mark = markOf(x.data)
  const own = all.filter((r) => r.key === x.key)
  const here = (r: Rec): boolean => !!r.file && existsSync(r.file)
  const num = (n?: string): string => (n ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (all.some((r) => r.mark === mark && here(r))) return 'had'
  for (const r of own.filter((r) => r.facts && here(r))) {
    const [a, b] = [num(r.facts!.number), num(x.facts.number)]
    if (a && a === b) return 'had'
    if (!(a && b) && x.facts.amount !== undefined && r.facts!.amount === x.facts.amount && r.facts!.cur === x.facts.cur && r.facts!.date === x.facts.date) {
      const said = 'A second paper with the same day and sum came too. It is not counted.'
      if (!r.facts!.doubts.includes(said)) putRow(id, j.month, { ...r, facts: { ...r.facts!, doubts: [...r.facts!.doubts, said] } })
      return 'had'
    }
  }
  const dir = monthFolder(j.folder, j.month)
  const same = sameIn(dir, x.data)
  const file = same ?? putFile(dir, nameFor({ date: x.facts.date, month: j.month, company: x.company, number: x.facts.number }, x.kind), x.data)
  if (!same) void markFromWeb(file)
  // Its own row when there was none, or the one that waited for it, or whose file has gone.
  const old = own.find((r) => r.mark === mark) ?? own.find((r) => r.state !== 'found')
  const free = !all.some((r) => r.id === `${j.month}:${x.key}`)
  putRow(
    id,
    j.month,
    { id: old?.id ?? `${j.month}:${x.key}${free ? '' : `:${mark.slice(0, 6)}`}`, key: x.key, name: old?.name ?? x.company, site: x.site || old?.site || '', state: 'found', note: '', facts: x.facts, file, mark, from: x.from },
    x.picture
  )
  const s = sendersOf(id)
  remember(s, x.key, { name: old?.name ?? x.company, site: x.site || old?.site || '' }, j.month)
  saveSenders(id, s)
  return 'filed'
}
/** The month's own folder, as the row's path says it: a file that was put there by us. */
export const inMonth = (j: Job, file: string): boolean => dirname(file) === join(j.folder, j.month)
