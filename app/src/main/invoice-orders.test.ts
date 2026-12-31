import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Every order in which the papers of one expense can be read. The mail pass, the filing (`fileInvoice`), the sums, the words
 * and the choice of files for the zip are the real ones; the store, the folder and the page are kept in memory, and the
 * model is a stand-in that answers rightly, or not at all.
 */
const at = vi.hoisted(() => ({ kv: new Map<string, string>(), page: { invoices: [], months: [], mails: [] } as Record<string, Record<string, unknown>[]>, files: new Map<string, Buffer>() }))
vi.mock('electron', () => ({ app: { getPath: () => '/made-up' }, nativeImage: {} }))
vi.mock('./store', () => ({ kvGet: (k: string) => at.kv.get(k), kvSet: (k: string, v: string) => void at.kv.set(k, v), getDb: () => ({}), getChatProvider: () => 'claude' }))
vi.mock('./mail', () => ({ mailConnected: () => true }))
vi.mock('./user-app-hand', () => ({
  handIn: (_: unknown, o: { put: Record<string, Record<string, unknown>[]> }) => {
    for (const [list, rows] of Object.entries(o.put)) for (const r of rows) {
      const had = at.page[list].find((x) => x.id === r.id)
      if (had) Object.assign(had, r)
      else at.page[list].push({ ...r })
    }
    return { ok: true, id: 'x' }
  }
}))
vi.mock('./user-app-start', () => ({ keptIn: () => ({ lists: (l: string) => at.page[l] ?? [] }) }))
vi.mock('./invoice-place', () => ({ inPlace: (p: string, f: (dir: string) => unknown) => f(p), reach: () => {}, readIn: () => undefined, takePlace: (_: string, m: string) => m }))
vi.mock('./invoice-files', async (real) => ({
  ...(await real<typeof import('./invoice-files')>()),
  plainFiles: (dir: string) => [...at.files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
  sameIn: (dir: string, data: Buffer) => [...at.files].find(([f, d]) => f.startsWith(`${dir}/`) && d.equals(data))?.[0].slice(dir.length + 1),
  putFile: (dir: string, name: string, data: Buffer) => { let n = name; for (let i = 2; at.files.has(`${dir}/${n}`); i++) n = name.replace(/\.pdf$/, ` (${i}).pdf`); at.files.set(`${dir}/${n}`, data); return n },
  markFromWeb: async () => {}
}))

import { mail, pdf } from './__fixtures__/invoices/make'
import { fileInvoice, forZip, known, noteJob, resting, rowsOf, saveMails, saveSenders, sendersOf, words, type Job } from './invoices-job'
import { beginMail, goOnMail, type Head, type MailDeps } from './invoice-mail'
import { readPaper, type Paper } from './invoice-read'
import type { Facts } from '../shared/invoice-facts'
import type { Grip } from './invoice-run'

const ID = '0123456789ab'
const [NOV, DEC] = ['2026-11', '2026-12']
type Kind = 'I' | 'J' | 'R' | 'X'
/** An invoice, the same one in a second file with other words, its receipt, and a refund letter in words no rule knows. */
const SAYS: Record<Kind, string> = { I: 'This paper is for you.', J: 'Second print of it.', R: 'Thanks for paying.', X: 'This goes the other way.' }
interface M extends Head { source: string }
interface Case { kinds: Kind[]; /** The month of each. */ month: Record<string, string>; order: Kind[]; now: Kind[] }
const long = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const made = new Map<string, M>()
function letter(k: Kind, month: string, place: number): M {
  const key = `${k}${month}${place}`
  if (!made.has(key)) {
    // A receipt is of the day it was paid; the rest has the invoice's own day, in its own month.
    const day = `${month}-${k === 'R' ? '26' : '25'}`
    const from = 'Fir Energy <billing@fir.example>'
    const file = pdf(['Fir Energy', k === 'R' ? 'Receipt' : 'Invoice', 'Invoice number: F-1', `${k === 'R' ? 'Date paid' : 'Invoice date'}: ${long(day)}`, SAYS[k], 'Total amount 10.00 EUR'])
    made.set(key, { sender: from, subject: 'Your invoice', date: `${month}-26T0${place}:00:00.000Z`, rfc: key, source: mail({ from, subject: 'Your invoice', text: 'Hello', files: [{ name: `${k}.pdf`, data: file }] }) })
  }
  return made.get(key)!
}
const kindIn = (text: string): Kind => (Object.keys(SAYS) as Kind[]).find((k) => text.includes(SAYS[k]))!
const kindOfFile = (month: string, file?: string): Kind => kindIn(at.files.get(`${month}/${file}`)!.toString('latin1'))

const readings = new Map<string, string>()
/** The same paper with the same answer reads the same: read once, and handed out as a copy. */
async function reading(p: Paper, answered: boolean, mailed: string): Promise<Facts> {
  const key = `${p.text}|${answered}|${mailed}`
  if (!readings.has(key)) readings.set(key, JSON.stringify(await readPaper(p, async () => (answered ? JSON.stringify({ company: 'Fir Energy', gets: kindIn(p.text) === 'X' ? 'reader' : 'company' }) : null), mailed)))
  return JSON.parse(readings.get(key)!) as Facts
}
/** One look at a month; `answers`: the papers the model answers for. */
async function look(c: Case, month: string, answers: Kind[]): Promise<void> {
  const j: Job = { month, folder: '/made-up', place: month as never, at: 1, phase: 'mail', powers: [], looked: (JSON.parse(at.kv.get(`invoices.job:${ID}`) ?? '{}') as Job).looked }
  at.kv.set(`invoices.job:${ID}`, JSON.stringify(j))
  const g = { run: { id: ID }, check: () => {} } as unknown as Grip
  const box = c.order.map((k, i) => letter(k, c.month[k], i + 1))
  // One after the other, in the order the mails came.
  let turn: Promise<unknown> = Promise.resolve()
  const d: MailDeps<M> = {
    between: async (from, to) => ({ messages: box.filter((x) => x.date > from && x.date < to), cut: false }),
    source: async (h) => ({ source: h.source, files: 1 }),
    open: async (b) => ({ pages: 1, text: [...b.toString('latin1').matchAll(/\((.*?)\) Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join('\n') }),
    read: (p, mailed) => (turn = turn.then(() => reading(p, answers.includes(kindIn(p.text)), mailed))) as Promise<Facts>,
    found: (f) => fileInvoice(g, j, { ...f, from: 'mail' }),
    here: (mark) => rowsOf(ID, month).some((r) => r.state === 'found' && r.mark === mark),
    doing: () => {}, now: () => Date.parse('2026-12-30T12:00:00Z'), stopped: () => false
  }
  const senders = sendersOf(ID)
  const pass = await beginMail(month, senders, d)
  saveSenders(ID, senders)
  await goOnMail(pass, d, 1e9)
  noteJob(ID, { looked: { ...j.looked, [month]: '' } })
  saveMails(ID, month, pass.open)
}

const sumIn = (month: string): number => known(ID, month).reduce((n, k) => n + (k.amount ?? 0), 0)
const asks = (month: string): boolean => !words(ID, month).endsWith('Nothing is open.') && known(ID, month).length + resting(ID, month).length > 0
const countsOf = (month: string): Kind[] => known(ID, month).filter((k) => k.amount !== undefined).map((k) => kindOfFile(month, k.rec.file))
const kindsOfZip = (month: string): Kind[] => forZip(ID, month).files.map((r) => kindOfFile(month, r.file))
const all = (seen: string[]): string => JSON.stringify(seen.map((m) => [m, sumIn(m), words(ID, m), known(ID, m).map((k) => [kindOfFile(m, k.rec.file), k.amount, k.doubts.map((d) => d.say)]), resting(ID, m).map((r) => [kindOfFile(m, r.rec.file), r.sure, r.why])]))
/** What must hold after every look: the sum is right, or something asks; and the invoice that counts is in its month's zip. `gone`: what the person left out. */
function holds(c: Case, seen: string[], gone?: Kind): string {
  const here = c.kinds.filter((k) => seen.includes(c.month[k]))
  const paid = here.filter((k) => k !== 'X')
  const sum = seen.reduce((n, m) => n + sumIn(m), 0)
  const open = seen.some(asks)
  const wrong: string[] = []
  const right = paid.length ? [10] : [0]
  // With the invoice left out, nothing or the question is right, and never the sum of its copy behind their back.
  if (gone && gone !== 'X') right.splice(0, 1, 0, ...(gone === 'R' && paid.length > 1 ? [10] : []))
  if (!open && !right.includes(sum)) wrong.push(`sum ${sum}, nothing asks`)
  if (sum > 10) wrong.push(`sum ${sum}`)
  // A refund that reads like one is never silent, unless they left it out.
  if (here.includes('X') && gone !== 'X' && !open) wrong.push('the refund is silent')
  for (const m of seen) {
    // By month too: the invoice's own month has its sum, or asks.
    const bill = paid.filter((k) => k !== 'R' && c.month[k] === m)
    if (bill.length && !gone && !asks(m) && sumIn(m) !== 10) wrong.push(`${m}: ${sumIn(m)}, nothing asks`)
    if (bill.length && !gone && sum === 10 && !kindsOfZip(m).some((k) => (bill as Kind[]).includes(k))) wrong.push(`${m}: no invoice in the zip`)
    for (const k of countsOf(m)) if (!kindsOfZip(m).includes(k)) wrong.push(`${m}: ${k} counts and is not in the zip`)
    for (const r of resting(ID, m)) if (/Its invoice is in/.test(r.why) && kindOfFile(m, r.rec.file) !== 'R') wrong.push(`${m}: false note on the invoice`)
  }
  return wrong.length ? `${wrong.join('; ')} ${all(seen)}` : ''
}

const perms = <T>(a: T[]): T[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])))
const subsets = <T>(a: T[]): T[][] => a.reduce<T[][]>((o, x) => [...o, ...o.map((s) => [...s, x])], [[]])
const SETS = subsets<Kind>(['I', 'J', 'R', 'X']).filter((s) => s.length === 2 || s.length === 3)
/** All in one month, or the receipt, the letter, or both a month after the invoice. */
const monthsFor = (kinds: Kind[]): Record<string, string>[] => {
  const later = subsets(kinds.filter((k) => k === 'R' || k === 'X')).filter((s) => s.length && s.length < kinds.length)
  return [Object.fromEntries(kinds.map((k) => [k, DEC])), ...later.map((s) => Object.fromEntries(kinds.map((k) => [k, (s as Kind[]).includes(k) ? DEC : NOV])))]
}
const CASES: Case[] = SETS.flatMap((kinds) => monthsFor(kinds).flatMap((month) => perms(kinds).flatMap((order) => subsets(kinds).map((now) => ({ kinds, month, order, now })))))
const rounds = (c: Case): [string[], string[]][] => (new Set(Object.values(c.month)).size === 1 ? [[[DEC], [DEC]]] : [[NOV, DEC], [DEC, NOV]].flatMap((a) => [[NOV, DEC], [DEC, NOV]].map((b): [string[], string[]] => [a, b])))
const clear = (): void => { at.kv.clear(); at.files.clear(); for (const l of Object.keys(at.page)) at.page[l] = [] }
const nameOf = (c: Case, a: string[], b: string[]): string => `${c.order.join('')} answered at once: ${c.now.join('') || 'none'}, ${c.kinds.map((k) => k + c.month[k].slice(5)).join(' ')}, looked ${[...a, ...b].map((m) => m.slice(5)).join(' ')}`
type Row = Record<string, unknown> & { id: string; mark?: string }
const rowOf = (k: Kind, seen: string[]): { m: string; r: Row } | undefined => { for (const m of seen) for (const r of rowsOf(ID, m)) if (r.state === 'found' && kindOfFile(m, r.file) === k) return { m, r: at.page.invoices.find((x) => x.id === r.id) as Row }; return undefined }
const say = (r: Row, o: object): void => void Object.assign(r, { said: r.paper }, o)

beforeEach(clear)
describe('every order of two and three papers of one expense', () => {
  it('there are as many as there should be', () => expect([SETS.length, CASES.length, CASES.reduce((n, c) => n + rounds(c).length, 0)]).toMatchInlineSnapshot(`
    [
      10,
      672,
      1968,
    ]
  `))
  it('after every look the sum is right or something asks, and once all are read it is the same whatever came first', async () => {
    const bad: string[] = []
    for (const c of CASES) for (const [a, b] of rounds(c)) {
      clear()
      const seen: string[] = []
      for (const [n, m] of [...a, ...b, ...b].entries()) {
        await look(c, m, n < a.length ? c.now : c.kinds)
        if (!seen.includes(m)) seen.push(m)
        const no = holds(c, seen)
        if (no) bad.push(`${nameOf(c, a, b)}, after look ${n + 1}: ${no}`)
      }
      // All were read: the sum stands in the invoice's month, the refund asks, and else nothing does but that a month was changed.
      const bill = c.kinds.find((k) => k === 'I' || k === 'J')
      const last = seen.flatMap((m) => known(ID, m).flatMap((k) => k.doubts.filter((d) => !d.say.startsWith('It was counted in')).map(() => kindOfFile(m, k.rec.file))))
      const [want, got] = [bill ? c.month[bill] : c.month.R, seen.filter((m) => sumIn(m) === 10)]
      if (got.join() !== want || last.length > 0 !== c.kinds.includes('X') || seen.some((m) => resting(ID, m).some((r) => !r.sure))) bad.push(`${nameOf(c, a, b)}, at the end: ${all(seen)}`)
    }
    expect([bad.length, bad.slice(0, 6)]).toEqual([0, []])
  }, 120_000)
  it('also when the person leaves one out, before the rest is read or after', async () => {
    const bad: string[] = []
    let n = 0
    for (const c of CASES) for (const [a, b] of rounds(c)) for (const gone of c.kinds) for (const late of [false, true]) {
      clear()
      const out = (): boolean => { const x = rowOf(gone, a); if (!x || known(ID, x.m).every((k) => k.rec.id !== x.r.id)) return false; Object.assign(x.r, { out: true, outFor: x.r.paper }); return true }
      for (const m of a) await look(c, m, c.now)
      if (!late && !out()) continue
      for (const m of b) await look(c, m, c.kinds)
      if (late && !out()) continue
      n++
      const check = (when: string): void => { const no = holds(c, a, gone); if (no) bad.push(`${nameOf(c, a, b)}, ${gone} left out ${late ? 'after' : 'before'}${when}: ${no}`) }
      check('')
      for (const m of b) await look(c, m, c.kinds)
      check(', one look more')
      if (known(ID, rowOf(gone, a)!.m).some((k) => k.rec.id === rowOf(gone, a)!.r.id)) bad.push(`${nameOf(c, a, b)}: ${gone} is back`)
    }
    expect(n).toBeGreaterThan(1000)
    expect([bad.length, bad.slice(0, 6)]).toEqual([0, []])
  }, 120_000)
  it('and what the person said stays: money spent, money back, the same, count it too', async () => {
    const bad: string[] = []
    const n: Record<string, number> = {}
    for (const c of CASES) for (const [a, b] of rounds(c)) for (const k of c.kinds) for (const word of ['spent', 'back', 'same', 'both']) {
      clear()
      for (const m of a) await look(c, m, c.now)
      const x = rowOf(k, a)
      if (!x) continue
      const line = known(ID, x.m).some((r) => r.rec.id === x.r.id)
      const waits = typeof x.r.either === 'number' && x.r.amount === ''
      if (word === 'spent' || word === 'back' ? !line || !waits : line) continue
      const sign = word === 'back' ? -1 : 1
      // As the buttons of the page do it (catalog/invoices.html).
      if (word === 'spent' || word === 'back') say(x.r, { mine: ['amount'], amount: 10 * sign })
      else if (word === 'both') Object.assign(x.r, { both: x.r.paper })
      else say(x.r, { seen: ['beside'] })
      if (word === 'same' || word === 'both') { const o = at.page.invoices.find((r) => r.id === x.r.beside) as Row; if (o.month === x.r.month) say(o, { seen: ['second'] }) }
      n[word] = (n[word] ?? 0) + 1
      for (const m of [...b, ...b]) await look(c, m, c.kinds)
      const now = known(ID, x.m).find((r) => r.rec.id === x.r.id)
      const rests = resting(ID, x.m).find((r) => r.rec.id === x.r.id)
      const kept = word === 'same' ? !!rests?.sure : word === 'both' ? !!now : now?.amount === 10 * sign
      if (!kept) bad.push(`${nameOf(c, a, b)}, ${k} ${word}: ${all(a)}`)
      // z3: their receipt counts, and the invoice goes along.
      if (word === 'spent' && k === 'R') for (const i of c.kinds.filter((y) => y === 'I')) if (!c.kinds.includes('J') && !kindsOfZip(c.month[i]).includes(i)) bad.push(`${nameOf(c, a, b)}: the invoice is not in the zip ${all(a)}`)
      if (word === 'spent' && k !== 'X' && !a.some(asks) && a.reduce((s, m) => s + sumIn(m), 0) !== 10) bad.push(`${nameOf(c, a, b)}, ${k} spent, silent: ${all(a)}`)
    }
    expect(Object.values(n).every((x) => x > 100), JSON.stringify(n)).toBe(true)
    expect([bad.length, bad.slice(0, 6)]).toEqual([0, []])
  }, 120_000)
})
