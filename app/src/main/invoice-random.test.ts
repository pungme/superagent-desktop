import { describe, expect, it, vi } from 'vitest'

/**
 * Made-up mailboxes by chance: subscriptions of one price over 12 to 16 months, months looked at in any order, papers nobody
 * could read at first, and what the person says in between. invoice-orders.test.ts goes through every order of a few papers;
 * this one finds what lies between many of them. The filing, the sums and the words are the real ones; the store, the folder,
 * the page and the model are not. SEED and MAILBOXES run others: SEED=7 MAILBOXES=3000 npx vitest run src/main/invoice-random.test.ts
 */
const at = vi.hoisted(() => ({ kv: new Map<string, string>(), page: { invoices: [], months: [], mails: [] } as Record<string, Record<string, unknown>[]>, files: new Map<string, Buffer>() }))
vi.mock('node:fs', async (real) => { const fs = await real<typeof import('node:fs')>(); return { ...fs, existsSync: (p: string) => String(p).startsWith('/made-up') || fs.existsSync(p) } })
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
vi.mock('./invoice-place', () => ({ inPlace: (p: string, f: (dir: string) => unknown) => f(p), reach: () => {}, readIn: (dir: string, n: string) => at.files.get(`${dir}/${n}`), takePlace: (_: string, m: string) => m }))
vi.mock('./invoice-files', async (real) => ({
  ...(await real<typeof import('./invoice-files')>()),
  plainFiles: (dir: string) => [...at.files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
  sameIn: (dir: string, data: Buffer) => [...at.files].find(([f, d]) => f.startsWith(`${dir}/`) && d.equals(data))?.[0].slice(dir.length + 1),
  putFile: (dir: string, name: string, data: Buffer) => { let n = name; for (let i = 2; at.files.has(`${dir}/${n}`); i++) n = name.replace(/\.pdf$/, ` (${i}).pdf`); at.files.set(`${dir}/${n}`, data); return n },
  markFromWeb: async () => {}
}))

import { mail, pdf } from './__fixtures__/invoices/make'
import { pageOf, type Row } from './__fixtures__/invoices/page'
import { letterOf, tableOf } from './invoice-sheet'
import { askedIn, fetchMoved, fileInvoice, forZip, known, learnTheirs, lostFile, noteJob, putRow, resting, rowsOf, saveMails, saveSenders, sendersOf, words, type Job } from './invoices-job'
import { markOf } from './invoice-files'
import { beginMail, goOnMail, type Head, type MailDeps } from './invoice-mail'
import { readPaper, type Paper as Read } from './invoice-read'
import type { Facts } from '../shared/invoice-facts'
import { monthAfter, monthWords } from '../shared/invoices'
import type { Grip } from './invoice-run'

const ID = '0123456789ab'
/** I and J: one invoice in two files. R: its receipt. X: a refund letter in words no rule knows. N, Q, M: another file of the invoice, a receipt and a reminder, none with a number. `no`: which invoice. `co`: whose, when not Fir Energy's. */
interface P { tag: string; k: 'I' | 'J' | 'R' | 'X' | 'N' | 'Q' | 'M'; no: number; day: string; co?: string; /** Mailed from the company's other address. */ pay?: true }
const SUM = 10
const monthOf = (p: P): string => p.day.slice(0, 7)
const long = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const isReceipt = (p: P): boolean => p.k === 'R' || p.k === 'Q'
const fileOf = (p: P): Buffer => pdf([p.co ?? 'Fir Energy', isReceipt(p) ? 'Receipt' : p.k === 'M' ? 'Payment reminder' : 'Invoice', ...('NQM'.includes(p.k) ? [] : [`Invoice number: F-${p.no}`]), `${isReceipt(p) ? 'Receipt date' : p.k === 'M' ? 'Date of issue' : 'Invoice date'}: ${long(p.day)}`, `Paper ${p.tag} of ours.`, `Total amount ${SUM}.00 EUR`])
const tagIn = (text: string): string => /Paper (\S+) of ours/.exec(text)?.[1] ?? ''
const kindOf = (tag: string): P['k'] => tag[0] as P['k']
const noOf = (tag: string): number => Number(tag.slice(1))

const siteOf = (p: P): string => `${p.co!.split(' ')[0].toLowerCase()}${p.pay ? '-pay' : ''}.example`
const heads = new Map<string, Head & { source: string }>()
const headOf = (p: P): Head & { source: string } => {
  const key = `${p.co ?? ''}${p.tag} ${p.day} ${p.pay}`, from = p.co ? `${p.co} <billing@${siteOf(p)}>` : 'Fir Energy <billing@fir.example>'
  if (!heads.has(key)) heads.set(key, { sender: from, subject: 'Your invoice', date: `${p.day}T0${'IJRXNQM'.indexOf(p.k) + 1}:00:00.000Z`, rfc: key, source: mail({ from, subject: 'Your invoice', text: 'Hello', files: [{ name: 'a.pdf', data: fileOf(p) }] }) } as Head & { source: string })
  return heads.get(key)!
}
const readings = new Map<string, string>()
async function reading(p: Read, yes: boolean, mailed: string): Promise<Facts> {
  const key = `${p.text}|${yes}|${mailed}`
  if (!readings.has(key)) readings.set(key, JSON.stringify(await readPaper(p, async () => (yes ? JSON.stringify({ company: p.text.split('\n')[0], gets: kindOf(tagIn(p.text)) === 'X' ? 'reader' : 'company' }) : null), mailed)))
  return JSON.parse(readings.get(key)!) as Facts
}
const textOf = (b: Buffer): string => [...b.toString('latin1').matchAll(/\((.*?)\) Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join('\n')
/** One look at a month; `yes`: the papers the model answers for. */
async function look(box: P[], month: string, yes: (tag: string) => boolean): Promise<void> {
  const j: Job = { month, folder: '/made-up', place: month as never, at: 1, phase: 'mail', powers: [], looked: (JSON.parse(at.kv.get(`invoices.job:${ID}`) ?? '{}') as Job).looked }
  at.kv.set(`invoices.job:${ID}`, JSON.stringify(j))
  const g = { run: { id: ID }, check: () => {}, wait: <T>(p: T) => p } as unknown as Grip
  let turn: Promise<unknown> = Promise.resolve()
  const d: MailDeps<Head & { source: string }> = {
    between: async (from, to) => ({ messages: box.map(headOf).filter((x) => x.date > from && x.date < to), cut: false }),
    source: async (h) => ({ source: h.source, files: 1 }),
    open: async (b) => ({ pages: 1, text: textOf(b) }),
    read: (p, mailed) => (turn = turn.then(() => reading(p, yes(tagIn(p.text)), mailed))) as Promise<Facts>,
    found: (f) => fileInvoice(g, j, { ...f, from: 'mail' }),
    here: (mark) => rowsOf(ID, month).some((r) => r.state === 'found' && r.mark === mark),
    doing: () => {}, now: () => Date.parse('2027-12-30T12:00:00Z'), stopped: () => false
  }
  // The start of a run learns whose address the person said it is (`begin`).
  learnTheirs(ID)
  // As invoices_from_mail does it: first what the person dated into this month.
  await fetchMoved(g, j, async (b) => ({ text: textOf(b) }))
  const senders = sendersOf(ID)
  const pass = await beginMail(month, senders, d)
  saveSenders(ID, senders)
  await goOnMail(pass, d, 1e9)
  noteJob(ID, { looked: { ...j.looked, [month]: '' } })
  saveMails(ID, month, pass.open)
  // As the zip finds them (`makeSheet`): a file that went from the folder is no paper any more.
  for (const f of forZip(ID, month).files) if (!at.files.has(`${month}/${f.file}`)) lostFile(ID, j, f.id)
}

// ---------- the page's own functions (catalog/invoices.html) ----------
const page = (): Row[] => at.page.invoices as unknown as Row[]
const ui = pageOf(at.page)
const { countToo, doubtful, sameOne } = ui
/** As "Correct it" does; a day also says when. */
let clock = 1
const correct = (x: Row, k: string, v: unknown): void => { ui.says(x); x[k] = v; x.mine = [...new Set([...x.mine!, k])]; if (k === 'date') x.dayAt = ++clock }

// ---------- what is true ----------
const tagOf = (month: string, file?: string): string => tagIn(at.files.get(`${month}/${file}`)?.toString('latin1') ?? '')
/** What the person said, by paper. `day`, `sum`: of the line that counts. `both`: it counts beside `of`. */
interface Word { tag: string; what: 'day' | 'sum' | 'spent' | 'both' | 'same' | 'out'; to?: string; sum?: number; of?: string }
interface Seen { month: string; tag: string; amount?: number; asks: boolean; sure?: boolean; why?: string; doubts: string[]; line?: string }
function standing(months: string[]): { lines: Seen[]; rest: Seen[] } {
  const lines = months.flatMap((month) => known(ID, month).filter((k) => k.state === 'found').map((k) => ({ month, tag: tagOf(month, k.rec.file), amount: k.amount, asks: k.doubts.some((d) => d.of === 'second' || d.of === 'amount'), doubts: k.doubts.map((d) => d.say) })))
  const rest = months.flatMap((month) => resting(ID, month).map((r) => { const o = r.rec.beside!.id.slice(0, 7); return { month, tag: tagOf(month, r.rec.file), asks: !r.sure, sure: r.sure, why: r.why, doubts: [], line: `${o} ${tagOf(o, rowsOf(ID, o).find((x) => x.id === r.rec.beside!.id)?.file)}` } }))
  return { lines, rest }
}
/** The rules of invoice-mails.ts, as one can see them from outside. */
function wrong(box: P[], months: string[], seen: Set<string>, said: Word[], settled: Map<string, string>): string[] {
  const { lines, rest } = standing(months)
  const bad: string[] = []
  const looked = (p: P): boolean => seen.has(monthOf(p))
  for (const no of new Set(box.filter((p) => p.k !== 'X' && looked(p)).map((p) => p.no))) {
    const mine = lines.filter((l) => noOf(l.tag) === no && kindOf(l.tag) !== 'X')
    const all = [...lines, ...rest].filter((l) => noOf(l.tag) === no)
    const own = said.filter((w) => noOf(w.tag) === no)
    const want = 1 + own.filter((w) => w.what === 'both' && kindOf(w.tag) !== 'X' && kindOf(w.of!) !== 'X').length
    const counts = mine.filter((l) => l.amount !== undefined)
    // One expense is one line, or something about it asks.
    // Two said to count beside each other are at least two. With one left out by them, it is one less, or a second paper of it stands in.
    const gone = own.filter((w) => w.what === 'out' && kindOf(w.tag) !== 'X').length
    // That the letter may be money back is no question about how often the invoice counts.
    const twice = counts.length > want && !all.some((l) => l.asks && kindOf(l.tag) !== 'X')
    if (twice) bad.push(`F-${no} counts ${counts.length} times instead of ${want}, and nothing but its letter asks`)
    if ((counts.length > want || counts.length < Math.min(want, 2) - gone) && !all.some((l) => l.asks)) bad.push(`F-${no} counts ${counts.length} times instead of ${want}, and nothing asks`)
    const words = own.filter((w) => w.sum !== undefined)
    const sum = counts.reduce((n, l) => n + l.amount!, 0)
    if (counts.length === want && !gone && sum !== want * SUM + words.reduce((n, w) => n + w.sum! - SUM, 0) && !all.some((l) => l.asks)) bad.push(`F-${no} is ${sum}`)
    for (const m of new Set(all.map((l) => l.month))) if (words_(m) && all.some((l) => l.month === m && l.asks)) bad.push(`${m} says nothing is open`)
  }
  for (const w of said) {
    const line = lines.find((l) => l.tag === w.tag && (w.what !== 'day' || !looked2.has(w.to!) || l.month === w.to))
    if (w.what === 'same' || w.what === 'out' ? line : !line) bad.push(`${w.tag}: their word "${w.what}" is gone`)
    if (w.sum !== undefined && line && line.amount !== w.sum) bad.push(`${w.tag}: their sum ${w.sum} is ${line.amount}`)
  }
  // Read and settled once: never two lines again.
  for (const [tag, month] of settled) if (!said.some((w) => w.tag === tag && w.what === 'both') && lines.some((l) => l.tag === tag && l.month === month)) bad.push(`${tag} was settled, and counts again in ${month}`)
  // Nothing untrue is said.
  for (const l of lines) for (const d of l.doubts) {
    const by = /^It was counted in (.+) by (.+), and is not any more/.exec(d)
    if (by) { const gone = rest.filter((r) => monthWords(r.month) === by[1] && r.line === `${l.month} ${l.tag}`); if (!gone.some((r) => (kindOf(r.tag) === 'R') === (by[2] === 'its receipt'))) bad.push(`${l.tag}: "${d}"`) }
    if (/It is not counted\.$/.test(d) && !rest.some((r) => r.line === `${l.month} ${l.tag}`)) bad.push(`${l.tag}: "${d}"`)
  }
  for (const r of rest) {
    const line = kindOf(r.line!.slice(8))
    if (/Its invoice is in/.test(r.why!) && (line === 'R' || kindOf(r.tag) !== 'R')) bad.push(`${r.tag} beside ${r.line}: "${r.why}"`)
    if (/Its receipt is in/.test(r.why!) && line !== 'R') bad.push(`${r.tag} beside ${r.line}: "${r.why}"`)
  }
  for (const m of months) { const zip = forZip(ID, m).files.map((r) => tagOf(m, r.file)); for (const l of lines) if (l.month === m && !zip.includes(l.tag)) bad.push(`${l.tag} is not in the zip of ${m}`) }
  return bad
}
const words_ = (m: string): boolean => words(ID, m).endsWith('Nothing is open.')
/** The months that were looked at since the person dated a paper into them. */
const looked2 = new Set<string>()

const EDGE = 16
async function mailbox(seed: number): Promise<{ bad: string[]; did: string[] }> {
  let s = seed * 7919 + 17
  const r = (n: number): number => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor(s / 65536) % n }
  at.kv.clear(); at.files.clear(); looked2.clear()
  for (const l of Object.keys(at.page)) at.page[l] = []
  // An invoice each month, or most months; some twice, some with a receipt up to two months later, some with a refund letter.
  const first = monthAfter('2026-12', -EDGE), n = 12 + r(4)
  const box: P[] = []
  for (let no = 1; no <= n; no++) {
    if (r(3) === 0) continue
    const add = (k: P['k'], later: number, day: number): void => void box.push({ tag: `${k}${no}`, k, no, day: `${monthAfter(first, no + later)}-${day}` })
    if (r(6)) add('I', 0, 20)
    if (r(2)) add('J', 0, 20)
    if (r(2)) add('R', r(3), 24)
    if (!r(4)) add('X', r(2), 20)
  }
  if (!box.length) return { bad: [], did: [] }
  const months = [...new Set(box.map(monthOf))].sort()
  const everywhere = Array.from({ length: EDGE + 5 }, (_, i) => monthAfter(first, i))
  const said: Word[] = [], did: string[] = [], seen = new Set<string>(), settled = new Map<string, string>()
  const bad: string[] = []
  const go = async (month: string, yes: (tag: string) => boolean, how: string): Promise<void> => {
    did.push(`${month.slice(2)}:${how}`)
    await look(box, month, yes)
    seen.add(month); looked2.add(month)
    for (const x of wrong(box, everywhere, seen, said, settled)) bad.push(`after look ${did.length}: ${x}`)
    const { lines, rest } = standing(everywhere)
    const asks = new Set([...lines, ...rest].filter((l) => l.asks).map((l) => l.tag))
    for (const x of rest) if (x.sure && !asks.has(x.line!.slice(8))) settled.set(x.tag, x.month)
  }
  const speak = (): void => {
    const { lines, rest } = standing([...seen])
    const free = (l: Seen): boolean => !said.some((w) => w.tag === l.tag)
    const on = (l: Seen): Row => page().find((x) => x.id === rowsOf(ID, l.month).find((y) => tagOf(l.month, y.file) === l.tag)!.id)!
    const what = r(6)
    const pick = (what === 5 ? lines.filter((l) => l.amount !== undefined || kindOf(l.tag) === 'X') : what < 2 ? lines.filter((l) => l.amount !== undefined) : what === 2 ? lines.filter((l) => l.amount === undefined && kindOf(l.tag) !== 'X') : rest).filter((l) => free(l) && (kindOf(l.tag) !== 'X' || what === 5))
    if (!pick.length) return
    const l = pick[r(pick.length)], x = on(l)
    if (what === 0) {
      // Another day, in a month up to nine months away; now and then another sum too.
      const to = months[r(months.length)]
      if (to === l.month) return
      correct(x, 'date', `${to}-03`)
      const sum = r(3) ? undefined : 7
      if (sum) correct(x, 'amount', sum)
      looked2.delete(to)
      said.push({ tag: l.tag, what: 'day', to, ...(sum ? { sum } : {}) })
    } else if (what === 1) { correct(x, 'amount', 7); said.push({ tag: l.tag, what: 'sum', sum: 7 }) }
    else if (what === 2) { correct(x, 'amount', SUM); said.push({ tag: l.tag, what: 'spent', sum: SUM }) }
    else if (what === 5) { Object.assign(x, { out: true, outFor: x.paper }); said.push({ tag: l.tag, what: 'out' }) }
    else if (what === 3) { countToo(x); said.push({ tag: l.tag, what: 'both', of: l.line!.slice(8) }); settled.delete(l.tag) }
    else { if (kindOf(l.line!.slice(8)) === 'X' || !doubtful(x)) return; sameOne(x); said.push({ tag: l.tag, what: 'same' }) }
    did.push(`${l.month.slice(2)} ${l.tag} ${said.at(-1)!.what}${said.at(-1)!.to ? ` ${said.at(-1)!.to}` : ''}${said.at(-1)!.sum ?? ''}${said.at(-1)!.of ? ` beside ${said.at(-1)!.of}` : ''}`)
  }
  for (let i = 0, k = months.length + r(8); i < k; i++) {
    const deaf = r(3), some = new Set(box.filter(() => r(2)).map((p) => p.tag))
    await go(months[r(months.length)], (t) => deaf === 0 || (deaf === 1 && some.has(t)), deaf === 0 ? 'read' : deaf === 1 ? 'some' : 'none')
    if (!r(4)) speak()
  }
  // Then everything is read, twice, in any order.
  for (const _ of [0, 1]) for (const m of [...months].map((m) => [r(1e4), m] as const).sort((a, b) => a[0] - b[0])) await go(m[1], () => true, 'read')
  return { bad, did: [`${box.map((p) => `${p.tag}@${p.day.slice(2)}`).join(' ')} |`, ...did] }
}

// ---------- the one rule for two papers ----------
/**
 * Said from the made-up papers, not from the code: they may be one invoice when both name the same number, or not both name one
 * and they are of one day; or when one is a receipt or a reminder of the other's sum, from the same day to two months later.
 */
function maybe(a: P, b: P): boolean {
  if (a.co !== b.co) return false
  const named = !'NQM'.includes(a.k) && !'NQM'.includes(b.k)
  if (named && a.no === b.no) return true
  if (!named && a.day === b.day) return true
  const about = (p: P): boolean => 'RQM'.includes(p.k)
  const [bill, later] = about(a) ? [b, a] : [a, b]
  const apart = (Number(later.day.slice(0, 4)) - Number(bill.day.slice(0, 4))) * 12 + Number(later.day.slice(5, 7)) - Number(bill.day.slice(5, 7))
  return about(a) !== about(b) && later.day >= bill.day && apart < 3
}
const marks = new Map<P, string>()
const markOfPaper = (p: P): string => { if (!marks.has(p)) marks.set(p, markOf(fileOf(p))); return marks.get(p)! }
const paperIn = (box: P[]) => (x: Row): P => box.find((p) => markOfPaper(p) === x.paper)!
const allRows = (): Row[] => page().filter((x) => x.state === 'found')
const standsThere = (x: Row): boolean => !ui.isOut(x) && !ui.restsOn(x)
const speaks = (say: string, from: Row, of: { x: Row; p: P }): boolean => say.startsWith('Another paper of theirs') && (from.month === of.x.month ? !say.includes(' theirs in ') : say.includes(` theirs in ${monthWords(of.x.month)}`)) && (!/ \(.*\) looks/.test(say) || say.includes(long(of.p.day).replace(/ \d{4}$/, '')))
/** After every step: two papers that may be one invoice never both count without a question about them, or the person's word on them. */
function oneRule(box: P[], two: Set<string>, seen = new Set<string>(), gone = new Set<P>(), just = ''): string[] {
  const bad: string[] = []
  const paper = paperIn(box)
  // A receipt that names an invoice which came is about that one, never about one with another number.
  const came = new Set(page().map((x) => x.paper))
  const ofAnother = (a: P, b: P): boolean => a.k === 'R' && !'NQM'.includes(b.k) && b.no !== a.no && box.some((x) => 'IJ'.includes(x.k) && x.co === a.co && x.no === a.no && came.has(markOfPaper(x)))
  const open = (a: P, b: P): boolean => maybe(a, b) && !ofAnother(a, b) && !ofAnother(b, a)
  const lines = allRows().filter(standsThere).map((x) => ({ x, p: paper(x), asks: ui.odds(x).map((d) => d.say) }))
  for (const [i, a] of lines.entries()) for (const b of lines.slice(i + 1)) {
    if (a.p === b.p) bad.push(`${a.p.co} ${a.p.tag} counts in ${a.x.month} and in ${b.x.month}`)
    else if (open(a.p, b.p) && !two.has(pair(a.p, b.p)) && !a.asks.some((s) => speaks(s, a.x, b)) && !b.asks.some((s) => speaks(s, b.x, a))) bad.push(`${a.p.co} ${a.p.tag} of ${a.x.month} and ${b.p.tag} of ${b.x.month} both count, and nothing asks`)
  }
  for (const a of lines) for (const b of lines) if (a !== b && ofAnother(a.p, b.p) && [a, b].some((x) => x.asks.some((s) => speaks(s, x.x, x === a ? b : a) && !lines.some((y) => y !== x && y.x.month === (x === a ? b : a).x.month && open(x.p, y.p))))) bad.push(`${a.p.co} ${a.p.tag} names its invoice, and is asked about ${b.p.tag}`)
  for (const x of allRows()) {
    const o = ui.isOut(x) ? undefined : ui.restsOn(x)
    if (o && /counts there/.test(ui.whyBeside(x, o)) && ui.isOut(o)) bad.push(`"${ui.whyBeside(x, o)}", and it is left out there`)
  }
  // No paper is lost: each that does not count rests, in the end, beside one that is a line, and each that came has its line, or that of a second copy, or its mail is named.
  for (const x of allRows().filter((y) => !ui.isOut(y))) {
    const way = [x]
    for (let o = ui.restsOn(x); o; o = ui.restsOn(o)) { if (way.includes(o)) { bad.push(`${way.map((y) => `${paper(y).co} ${paper(y).tag} of ${y.month}`).join(' and ')} each rest beside the other`); break } way.push(o) }
  }
  const named = (p: P): boolean => (at.page.mails as { name?: string; day?: string; open?: boolean }[]).some((m) => m.open && m.name === p.co && m.day === p.day)
  for (const p of box) if (seen.has(monthOf(p)) && !gone.has(p) && !named(p) && !allRows().some((x) => { const o = paper(x); return o === p || (o.co === p.co && o.no === p.no && o.day === p.day) })) bad.push(`${p.co} ${p.tag} is lost`)
  // What is said of a day is true: a month that was looked at has the papers dated into it.
  for (const l of lines) if (just && l.x.date!.slice(0, 7) === just && l.x.month !== just && ui.says(l.x) === undefined && l.x.mine!.includes('date') && at.files.has(`${l.x.month}/${rowsOf(ID, l.x.month).find((r) => r.id === l.x.id)!.file}`)) bad.push(`${l.p.co} ${l.p.tag} still counts in ${l.x.month}, dated ${l.x.date}, and ${just} was looked at`)
  // The page, the table, the zip and the letter: one sum, and the same open points.
  for (const m of new Set(allRows().map((x) => x.month))) {
    const mine = lines.filter((l) => l.x.month === m), files = forZip(ID, m)
    const t = tableOf(ID, m, { have: files.files.map((f) => f.id), names: Object.fromEntries(files.files.map((f) => [f.id, f.file ?? ''])) })
    const letter = letterOf(ID, m, t.rows, files.more.length), notes = t.lines.slice(1).map((l) => l[7]).join('\n')
    const adds = (a: (number | '' | undefined)[]): string => a.reduce<number>((n, v) => n + Number(v || 0), 0).toFixed(2)
    const sums = [adds(mine.map((l) => l.x.amount)), adds(t.lines.slice(1).map((l) => Number(l[3]))), /together EUR ([\d.]+)/.exec(letter)?.[1] ?? '0.00']
    if (new Set(sums).size > 1) bad.push(`page, table and letter of ${m} say ${sums.join(', ')}`)
    for (const l of mine) if (!files.files.some((f) => f.mark === l.x.paper)) bad.push(`${l.p.tag} is not in the zip of ${m}`)
    for (const q of mine.flatMap((l) => l.asks)) if (!notes.includes(q)) bad.push(`the table of ${m} does not say: ${q}`)
    const odd = mine.filter((l) => l.asks.length).length
    if (odd && !letter.includes(`I still have to check ${odd === 1 ? 'one' : odd} of them`)) bad.push(`the letter of ${m} does not say that ${odd} are to check`)
    for (const q of ui.askedIn(m)) { if (!notes.includes(q)) bad.push(`the table of ${m} does not say: ${q}`); if (!letter.includes(q)) bad.push(`the letter of ${m} does not say: ${q}`) }
    for (const x of allRows().filter((y) => y.month === m && !ui.isOut(y) && ui.restsOn(y) && ui.doubtful(y))) if (!letter.includes(ui.whyBeside(x, ui.restsOn(x)!))) bad.push(`the letter of ${m} does not say why ${paper(x).tag} is open`)
  }
  // The table and the draft say what the page says.
  for (const m of new Set(allRows().map((x) => x.month))) {
    const here = lines.filter((l) => l.x.month === m).map((l) => `${l.x.id} ${l.asks.sort().join('|')}`).sort().join('; ')
    const there = known(ID, m).filter((k) => k.state === 'found').map((k) => `${k.rec.id} ${k.doubts.map((d) => d.say).sort().join('|')}`).sort().join('; ')
    if (here !== there) bad.push(`page and table differ in ${m}: ${here} <> ${there}`)
    const beside = allRows().filter((x) => x.month === m && !ui.isOut(x) && ui.restsOn(x) && !(ui.restsOn(x)!.month === m && ui.restsOn(x)!.paper === x.paper)).map((x) => `${ui.whyBeside(x, ui.restsOn(x)!)} ${!ui.doubtful(x)}`).sort().join('; ')
    const rest = resting(ID, m).map((r) => `${r.why} ${r.sure}`).sort().join('; ')
    // No month says that nothing is open while one of its papers is asked about in another.
    const elsewhere = lines.some((a) => a.x.month !== m && lines.some((b) => b.x.month === m && a.asks.some((q) => speaks(q, a.x, b)) && open(a.p, b.p) && !two.has(pair(a.p, b.p))))
    if (elsewhere && (words_(m) || !ui.askedIn(m).length)) bad.push(`${m} says nothing of what another month asks`)
    if (!elsewhere && ui.askedIn(m).length) bad.push(`${m} speaks of a question that is not there`)
    if (JSON.stringify(ui.askedIn(m)) !== JSON.stringify(askedIn(ID, m))) bad.push(`the words about other months differ in ${m}`)
    if (beside !== rest) bad.push(`what rests differs in ${m}: ${beside} <> ${rest}`)
  }
  return bad
}
const pair = (a: P, b: P): string => [`${a.co} ${a.tag}`, `${b.co} ${b.tag}`].sort().join(' + ')
const COMPANIES = ['Gale Water', 'Holm Parking', 'Iris Phone']
/** A few months of three companies; between the looks the person does anything the page offers, and takes it back. */
async function handled(seed: number): Promise<{ bad: string[]; did: string[] }> {
  let s = seed * 7919 + 17
  const r = (n: number): number => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor(s / 65536) % n }
  at.kv.clear(); at.files.clear()
  for (const l of Object.keys(at.page)) at.page[l] = []
  const box: P[] = []
  for (const co of COMPANIES.slice(0, 1 + r(3))) for (let no = 1, n = 1 + r(3); no <= n; no++) {
    const add = (k: P['k'], later: number, day: number): void => void box.push({ tag: `${k}${no}`, k, no, co, day: `${monthAfter('2026-03', no + later)}-${day}` })
    if (r(8)) add('I', 0, 19)
    if (!r(3)) add('J', 0, 19 + r(2))
    if (!r(3)) add('N', 0, 19)
    if (!r(3)) add('R', r(3), 23)
    if (!r(2)) add('Q', r(3), 23)
    if (!r(5)) add('M', r(3), 27)
  }
  // Some write from two addresses. Nobody knows the second one, or both were known long before.
  for (const co of COMPANIES) if (r(2)) for (const p of box) if (p.co === co && !r(2)) p.pay = true
  if (!r(3)) saveSenders(ID, Object.fromEntries(box.map((p) => [siteOf(p), { name: p.co!, site: siteOf(p), months: ['2025-12'] }])))
  if (!box.length) return { bad: [], did: [] }
  const seen = new Set<string>(), gone = new Set<P>()
  const months = [...new Set([...box.map(monthOf), ...['2026-01', '2026-11'].filter(() => !r(3))])].sort()
  const bad: string[] = [], did: string[] = [], two = new Set<string>(), dated = new Map<string, string>()
  const paper = paperIn(box)
  const after = (what: string, just = ''): void => { did.push(what); for (const b of oneRule(box, two, seen, gone, just)) bad.push(`after step ${did.length}, ${what}: ${b}`) }
  const go = async (m: string, yes: (tag: string) => boolean): Promise<void> => { await look(box, m, yes); seen.add(m); for (const p of [...gone]) if (monthOf(p) === m) gone.delete(p); after(`look ${m}`, m) }
  const act = (): void => {
    const lines = allRows().filter(standsThere), rest = allRows().filter((x) => !ui.isOut(x) && ui.restsOn(x) && ui.restsOn(x)!.paper !== x.paper), out = allRows().filter(ui.isOut)
    const some = (a: Row[]): Row | undefined => a[r(a.length || 1)]
    const what = r(11)
    if (what === 8 || what === 9) {
      const x = some(allRows().filter((y) => y.address && y.theirs !== y.address))
      if (x) { ui.theirs(x); after(`${x.address} is theirs`); if (!r(4)) { ui.undo(); after('that taken back') } }
    } else if (what === 10) {
      // A file goes from the folder: found out at once, as the zip does, or at the next look.
      const x = some(allRows())
      if (!x) return
      const f = `${x.month}/${rowsOf(ID, x.month).find((y) => y.id === x.id)!.file}`, p = paper(x)
      if (!at.files.delete(f)) return
      for (const q of box) if (q.co === p.co && q.no === p.no && q.day === p.day) gone.add(q)
      if (r(2)) lostFile(ID, { month: x.month } as Job, x.id)
      after(`the file of ${p.co} ${p.tag} in ${x.month} deleted`)
    } else if (what < 2) {
      const x = some(lines)
      if (!x) return
      const p = paper(x), to = dated.has(pair(p, p)) && r(2) ? monthOf(p) : months[r(months.length)]
      correct(x, 'date', to === monthOf(p) ? p.day : `${to}-03`); dated.set(pair(p, p), to)
      after(`${p.co} ${p.tag} of ${x.month} dated ${x.date}`)
    } else if (what === 2) { const x = some(lines); if (x) { ui.leaveOut(x); after(`${paper(x).co} ${paper(x).tag} of ${x.month} left out`) } }
    else if (what === 3) { const x = some(out); if (x) { ui.leaveOut(x, false); after(`${paper(x).co} ${paper(x).tag} of ${x.month} taken back`) } }
    else if (what === 4 || what === 5) {
      const x = some(rest)
      if (!x) return
      const [a, b] = [paper(x), paper(ui.restsOn(x)!)]
      if (what === 5 && !ui.doubtful(x)) return
      const had = two.has(pair(a, b))
      if (what === 4) { countToo(x); two.add(pair(a, b)) } else sameOne(x)
      after(`${a.co} ${a.tag} of ${x.month} ${what === 4 ? 'counts too beside' : 'is the same as'} ${b.tag}`)
      if (!r(3)) { ui.undo(); if (what === 4 && !had) two.delete(pair(a, b)); after('that taken back') }
    } else {
      const x = some(lines.filter((y) => ui.odds(y).some((d) => d.of === 'second')))
      if (!x) return
      const all = ui.odds(x).filter((y) => y.of === 'second'), d = all[r(all.length)], p = paper(x)
      // One answer settles one pair, and that is one the question speaks of.
      const said = (): string[] => page().flatMap((y) => y.two ?? []), had = said(), before = ui.odds(x).filter((y) => y.of === 'second').length
      ui.yes(x, d)
      const now = said().filter((y) => !had.includes(y)), gone = before - ui.odds(x).filter((y) => y.of === 'second').length
      const other = now.length === 1 ? lines.find((y) => y.paper !== x.paper && now[0].split(' ').includes(x.paper!) && now[0].split(' ').includes(y.paper!)) : undefined
      if (gone !== 1) bad.push(`one answer took ${gone} questions`)
      if (d.say.startsWith('Another') !== !!other || now.length !== (other ? 1 : 0)) bad.push(`"${d.say}" settled ${now.length} pairs`)
      if (other) { if (!speaks(d.say, x, { x: other, p: paper(other) })) bad.push(`"${d.say}" was about another`); two.add(pair(p, paper(other))) }
      after(`${p.co} ${p.tag} of ${x.month}, "${d.say}": checked`)
      if (!r(3) && other) { ui.undo(); two.delete(pair(p, paper(other))); after('that taken back') }
    }
  }
  for (let i = 0, k = 5 + r(9); i < k; i++) {
    const deaf = r(5)
    await go(months[r(months.length)], (t) => deaf > 0 || t.length % 2 === r(2))
    for (let n = r(3); n > 0; n--) act()
  }
  // Three rounds: dated away and back, and the file deleted in between, it goes the same way once more.
  for (const _ of [0, 1, 2]) for (const m of months) await go(m, () => true)
  // Where they dated it last, there it stands.
  for (const [who, to] of dated) for (const x of allRows().filter((y) => !ui.isOut(y))) { const p = paper(x), o = ui.restsOn(x); if (pair(p, p) === who && !o && x.month !== to) bad.push(`${who} was dated into ${to} and stands in ${x.month}`) }
  return { bad, did: [`${box.map((p) => `${p.co![0]}:${p.tag}@${p.day.slice(5)}${p.pay ? ' (other address)' : ''}`).join(' ')} |`, ...did.map((d) => `${d};`)] }
}

const p = (co: string, k: P['k'], day: string, no = 1): P => ({ tag: `${k}${no}`, k, no, co, day })
const G = 'Gale Water', yes = (): boolean => true
const start = (): void => { at.kv.clear(); at.files.clear(); for (const l of Object.keys(at.page)) at.page[l] = [] }
const row = (month: string, k: string): Row => allRows().filter((x) => x.month === month).find((x) => kindOf(tagIn(at.files.get(`${month}/${rowsOf(ID, month).find((r) => r.id === x.id)!.file}`)!.toString('latin1'))) === k && !(ui.restsOn(x)?.paper === x.paper))!
const sum = (...m: string[]): number => m.flatMap((x) => known(ID, x)).filter((k) => k.state === 'found').reduce((n, k) => n + (k.amount ?? 0), 0)
const NOV = '2026-11', DEC = '2026-12', AUG = '2026-08'
const ASKS = 'Another paper of theirs in December 2026 looks like this one. Check that both count.', ASKED = ASKS.replace('December', 'November')
const open = (m: string): string[] => known(ID, m).flatMap((k) => k.doubts.map((d) => d.say))
describe('each two papers have their own question and answer', () => {
  const box = [p(G, 'I', '2026-11-19'), p(G, 'N', '2026-11-19'), p(G, 'Q', '2026-12-23')]
  it.each(['the same', 'count too'])('an answer about a copy says nothing of the receipt (BB1, %s)', async (word) => {
    start()
    await look(box, DEC, yes); await look(box, NOV, yes)
    expect(open(NOV)).toHaveLength(2)
    if (word === 'the same') sameOne(row(NOV, 'N')); else countToo(row(NOV, 'N'))
    for (const m of ['', DEC, NOV, DEC]) {
      if (m) await look(box, m, yes)
      expect(open(NOV)).toContain(ASKS)
      expect(words_(NOV)).toBe(false)
    }
    // The copy that counts too may be the receipt's invoice as well.
    if (word === 'count too') expect([...open(NOV), ...open(DEC)]).toHaveLength(2)
  })
  it.each(['I', 'Q'])('left out and taken back, it is asked again (BB2, %s)', async (k) => {
    start()
    const two = [box[0], box[2]], [first, then] = k === 'I' ? [NOV, DEC] : [DEC, NOV]
    await look(two, first, yes)
    ui.leaveOut(row(first, k))
    await look(two, then, yes)
    expect([sum(NOV, DEC), open(NOV), open(DEC)]).toEqual([SUM, [], []])
    ui.leaveOut(row(first, k), false)
    for (const m of ['', NOV, DEC]) { if (m) await look(two, m, yes); expect([sum(NOV, DEC), ...open(NOV), ...open(DEC)]).toEqual([2 * SUM, k === 'I' ? ASKED : ASKS]) }
  })
  it('dated far away, it is still the paper of its own day (BB3)', async () => {
    start()
    const two = [box[0], box[2]]
    await look(two, NOV, yes)
    correct(row(NOV, 'I'), 'date', '2026-08-03')
    await look(two, AUG, yes); await look(two, DEC, yes)
    for (const m of ['', NOV, AUG, DEC]) { if (m) await look(two, m, yes); expect([sum(AUG, NOV, DEC), [...open(AUG), ...open(DEC)].filter((x) => x.startsWith('Another'))]).toEqual([2 * SUM, [ASKED.replace('November', 'August')]]) }
  })
  it('counted too and dated away, one file counts in one month (bb1), and back again (bb2)', async () => {
    start()
    const two = [p(G, 'I', '2026-12-20'), p(G, 'J', '2026-12-21')]
    await look(two, DEC, yes)
    const x = allRows().find((y) => ui.restsOn(y))!, k = kindOf(tagIn(at.files.get(`${DEC}/${rowsOf(ID, DEC).find((r) => r.id === x.id)!.file}`)!.toString('latin1')))
    countToo(x)
    correct(x, 'date', '2026-11-03')
    for (const m of [NOV, DEC, NOV]) await look(two, m, yes)
    expect([sum(NOV), sum(DEC), open(NOV), open(DEC)]).toEqual([SUM, SUM, [], []])
    expect(resting(ID, DEC).map((y) => y.why)).toEqual(['You dated it 3 November. It counts there.'])
    // bb3: left out there, it does not count there.
    ui.leaveOut(row(NOV, k))
    expect(resting(ID, DEC).map((y) => y.why)).toEqual(['You dated it 3 November. You left it out there.'])
    ui.leaveOut(row(NOV, k), false)
    correct(row(NOV, k), 'date', '2026-12-04')
    for (const m of [DEC, NOV, DEC]) await look(two, m, yes)
    expect([sum(NOV), sum(DEC), open(NOV), open(DEC)]).toEqual([0, 2 * SUM, [], []])
    expect(resting(ID, NOV).map((y) => y.why)).toEqual(['You dated it 4 December. It counts there.'])
    expect(resting(ID, DEC)).toEqual([])
  })
})
const F = 'Fir Energy', PAY = (k: P['k'], day: string): P => ({ ...p(F, k, day), pay: true })
const five = (): string => '2026-05'
const everything = (months: string[]): string => months.map((m) => {
  const z = forZip(ID, m), t = tableOf(ID, m, { have: z.files.map((f) => f.id), names: Object.fromEntries(z.files.map((f) => [f.id, f.file ?? ''])) })
  return `${t.lines.map((l) => l[7]).join('\n')}\n${letterOf(ID, m, t.rows, z.more.length)}`
}).join('\n')
describe('one company, two addresses; and one paper, one month', () => {
  // CC1: first only its address was asked about, and once that was said to be theirs, nothing was.
  it.each([
    ['one month', [p(F, 'I', '2026-12-19'), PAY('J', '2026-12-20')], [DEC], false],
    ['two months', [p(F, 'I', '2026-11-19'), PAY('J', '2026-12-20')], [NOV, DEC], false],
    ['two months, the later one first', [p(F, 'I', '2026-11-19'), PAY('J', '2026-12-20')], [DEC, NOV], false],
    ['both addresses known before', [p(F, 'I', '2026-12-19'), PAY('J', '2026-12-20')], [DEC], true]
  ] as const)('one invoice from both is asked about, and moves nothing (CC1, %s)', async (_, papers, looks, before) => {
    start()
    const box = [...papers], months = [...looks]
    if (before) saveSenders(ID, Object.fromEntries(box.map((x) => [siteOf(x), { name: F, site: siteOf(x), months: ['2026-01'] }])))
    for (const m of months) await look(box, m, yes)
    for (const x of allRows().filter((y) => y.address)) ui.theirs(x)
    const twins = (): string[] => months.flatMap(open).filter((s) => s.startsWith('Another paper of theirs'))
    for (const m of ['', ...months, ...months]) {
      if (m) await look(box, m, yes)
      expect([sum(...months), twins().length, months.some(words_)]).toEqual([2 * SUM, 1, false])
      expect(everything(months)).toContain(twins()[0])
    }
    const x = allRows().find((y) => ui.odds(y).some((d) => d.say === twins()[0]))!
    ui.yes(x, ui.odds(x).find((d) => d.say === twins()[0])!)
    for (const m of ['', ...months]) { if (m) await look(box, m, yes); expect([sum(...months), twins()]).toEqual([2 * SUM, []]) }
  })
  it('the table and the letter say what is still open in another month (cc1)', async () => {
    start()
    const two = [p(G, 'I', '2026-11-19'), p(G, 'Q', '2026-12-23')]
    await look(two, DEC, yes); await look(two, NOV, yes)
    const silent = [NOV, DEC].find((m) => ui.askedIn(m).length)!
    expect(everything([silent]).split(ui.askedIn(silent)[0])).toHaveLength(3)
  })
  it('dated twice, and its last file deleted, it counts in one month and what is said of it is true (cc2)', async () => {
    start()
    const OCT = '2026-10', one = [p(G, 'I', '2026-10-19')]
    await look(one, OCT, yes); correct(row(OCT, 'I'), 'date', '2026-11-03')
    await look(one, NOV, yes); correct(row(NOV, 'I'), 'date', '2026-12-03')
    await look(one, DEC, yes)
    for (const f of [...at.files.keys()].filter((f) => f.startsWith(DEC))) at.files.delete(f)
    lostFile(ID, { month: DEC } as Job, rowsOf(ID, DEC)[0].id)
    expect([sum(OCT), sum(NOV), sum(DEC)]).toEqual([0, SUM, 0])
    for (const m of [OCT, NOV, DEC, OCT, NOV, DEC]) { await look(one, m, yes); expect(sum(OCT, NOV, DEC)).toBe(SUM) }
    expect([sum(DEC), open(OCT), open(NOV), open(DEC)]).toEqual([SUM, [], [], []])
  })
  it('an invoice and its receipt never both step aside, however their lines point (cc3)', async () => {
    start()
    const two = [p(G, 'I', '2026-11-19'), p(G, 'R', '2026-12-23')]
    await look(two, NOV, yes); await look(two, DEC, yes)
    expect(sum(NOV, DEC)).toBe(SUM)
    // The ring itself, as #830's mailbox 23000307 made it.
    const [i, r] = [rowsOf(ID, NOV)[0], rowsOf(ID, DEC)[0]]
    putRow(ID, NOV, { ...i, beside: { id: r.id, mark: r.mark!, sure: true } }); putRow(ID, DEC, { ...r, beside: { id: i.id, mark: i.mark!, sure: true } })
    for (const m of ['', DEC, NOV]) { if (m) await look(two, m, yes); expect([sum(NOV), sum(DEC), ui.restsOn(row(NOV, 'I')), !!ui.restsOn(row(DEC, 'R'))]).toEqual([SUM, 0, undefined, true]) }
  })
})
describe('questions nobody needs, and the last word on a day', () => {
  const six = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']
  it.each([['in order', six], ['the last month first', [...six].reverse()], ['mixed', [five(), ...six.filter((m) => m !== five())]]])('each month an invoice, and its receipt from another address: one question a month (dd1, %s)', async (_, looks) => {
    start()
    const box = six.flatMap((m, i) => [p(F, 'I', `${m}-19`, i + 1), { ...p(F, 'R', `${m}-23`, i + 1), pay: true as const }])
    for (const m of [...looks, ...looks]) await look(box, m, yes)
    const asked = six.flatMap(open).filter((x) => x.startsWith('Another paper'))
    expect(asked).toHaveLength(6)
    expect(asked.filter((x) => x.includes(' theirs in '))).toEqual([])
    expect(six.some(words_)).toBe(false)
  })
  it('a receipt whose invoice has not come is asked about the one that is here, until its own comes', async () => {
    start()
    const box = [p(F, 'I', '2026-01-19', 1), { ...p(F, 'R', '2026-02-23', 2), pay: true as const }]
    await look(box, '2026-01', yes); await look(box, '2026-02', yes)
    expect(open('2026-02').filter((x) => x.startsWith('Another'))).toEqual(['Another paper of theirs in January 2026 looks like this one. Check that both count.'])
    box.push(p(F, 'I', '2026-02-19', 2))
    await look(box, '2026-02', yes)
    expect([...open('2026-01'), ...open('2026-02')].filter((x) => x.startsWith('Another'))).toEqual(['Another paper of theirs looks like this one. Check that both count.'])
  })
  it('the day they said last wins, also when it is one they said before (dd2)', async () => {
    start()
    const SEP = '2026-09', OCT = '2026-10', one = [p(G, 'I', '2026-09-19')]
    await look(one, SEP, yes); correct(row(SEP, 'I'), 'date', '2026-10-03')
    await look(one, OCT, yes); correct(row(OCT, 'I'), 'date', '2026-11-03')
    for (const f of [...at.files.keys()].filter((f) => f.startsWith(OCT))) at.files.delete(f)
    lostFile(ID, { month: OCT } as Job, rowsOf(ID, OCT)[0].id)
    correct(row(SEP, 'I'), 'date', '2026-10-03')
    for (const m of [OCT, NOV, SEP, OCT, NOV]) await look(one, m, yes)
    expect([sum(SEP), sum(OCT), sum(NOV)]).toEqual([0, SUM, 0])
  })
})
describe('mailboxes by chance', () => {
  const from = Number(process.env.SEED ?? 1), many = Number(process.env.MAILBOXES ?? 120)
  // In parts, so that a slow Mac does not run into the time limit.
  it.each([0, 1, 2, 3])('no sum is wrong without a question, nothing settled comes apart, their word stays, no note is untrue (%i)', async (part) => {
    const bad: string[] = []
    for (let i = part; i < many; i += 4) {
      const m = await mailbox(from * 100_000 + i)
      if (m.bad.length) bad.push(`${from * 100_000 + i}: ${m.bad[0]} (${m.bad.length}) | ${m.did.join(' ')}`)
    }
    if (process.env.OUT) (await import('node:fs')).appendFileSync(process.env.OUT, bad.map((b) => `${b}\n`).join(''))
    expect([bad.length, bad.slice(0, 3)]).toEqual([0, []])
  }, 600_000)
  it.each([0, 1, 2, 3])('two papers that may be one invoice never both count without a question or their word, whatever they do (%i)', async (part) => {
    const bad: string[] = []
    for (let i = part; i < many * 2; i += 4) {
      const m = await handled(from * 100_000 + i)
      if (m.bad.length) bad.push(`${from * 100_000 + i}: ${m.bad[0]} (${m.bad.length}) | ${m.did.join(' ')}`)
    }
    if (process.env.OUT) (await import('node:fs')).appendFileSync(process.env.OUT, bad.map((b) => `${b}\n`).join(''))
    expect([bad.length, bad.slice(0, 3)]).toEqual([0, []])
  }, 600_000)
})
