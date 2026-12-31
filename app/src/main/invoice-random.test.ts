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
import { fetchMoved, fileInvoice, forZip, known, noteJob, resting, rowsOf, saveMails, saveSenders, sendersOf, words, type Job } from './invoices-job'
import { beginMail, goOnMail, type Head, type MailDeps } from './invoice-mail'
import { readPaper, type Paper as Read } from './invoice-read'
import type { Facts } from '../shared/invoice-facts'
import { monthAfter, monthWords } from '../shared/invoices'
import type { Grip } from './invoice-run'

const ID = '0123456789ab'
/** I and J: one invoice in two files. R: its receipt. X: a refund letter in words no rule knows. `no`: which invoice. */
interface P { tag: string; k: 'I' | 'J' | 'R' | 'X'; no: number; day: string }
interface Row { id: string; month: string; paper?: string; said?: string; mine?: string[]; seen?: string[]; beside?: string; besidePaper?: string; sure?: boolean; both?: string; out?: boolean; outFor?: string; state?: string; either?: number; amount?: number | ''; [k: string]: unknown }
const SUM = 10
const monthOf = (p: P): string => p.day.slice(0, 7)
const long = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const fileOf = (p: P): Buffer => pdf(['Fir Energy', p.k === 'R' ? 'Receipt' : 'Invoice', `Invoice number: F-${p.no}`, `${p.k === 'R' ? 'Receipt date' : 'Invoice date'}: ${long(p.day)}`, `Paper ${p.tag} of ours.`, `Total amount ${SUM}.00 EUR`])
const tagIn = (text: string): string => /Paper (\S+) of ours/.exec(text)?.[1] ?? ''
const kindOf = (tag: string): P['k'] => tag[0] as P['k']
const noOf = (tag: string): number => Number(tag.slice(1))

const heads = new Map<string, Head & { source: string }>()
const headOf = (p: P): Head & { source: string } => {
  const key = `${p.tag} ${p.day}`
  if (!heads.has(key)) heads.set(key, { sender: 'Fir Energy <billing@fir.example>', subject: 'Your invoice', date: `${p.day}T0${'IJRX'.indexOf(p.k) + 1}:00:00.000Z`, rfc: key, source: mail({ from: 'Fir Energy <billing@fir.example>', subject: 'Your invoice', text: 'Hello', files: [{ name: 'a.pdf', data: fileOf(p) }] }) } as Head & { source: string })
  return heads.get(key)!
}
const readings = new Map<string, string>()
async function reading(p: Read, yes: boolean, mailed: string): Promise<Facts> {
  const key = `${p.text}|${yes}|${mailed}`
  if (!readings.has(key)) readings.set(key, JSON.stringify(await readPaper(p, async () => (yes ? JSON.stringify({ company: 'Fir Energy', gets: kindOf(tagIn(p.text)) === 'X' ? 'reader' : 'company' }) : null), mailed)))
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
  // As invoices_from_mail does it: first what the person dated into this month.
  await fetchMoved(g, j, async (b) => ({ text: textOf(b) }))
  const senders = sendersOf(ID)
  const pass = await beginMail(month, senders, d)
  saveSenders(ID, senders)
  await goOnMail(pass, d, 1e9)
  noteJob(ID, { looked: { ...j.looked, [month]: '' } })
  saveMails(ID, month, pass.open)
}

// ---------- the page's own buttons (catalog/invoices.html) ----------
const page = (): Row[] => at.page.invoices as unknown as Row[]
const isOut = (x?: Row): boolean => !!x?.out && (x.outFor === undefined || x.outFor === (x.paper || ''))
const restsOn = (x: Row): Row | undefined => (x.beside && x.state === 'found' && x.both !== x.paper ? page().find((y) => y.id === x.beside && y.state === 'found' && y.paper === x.besidePaper) : undefined)
const says = (x: Row): Row => { if (x.said !== x.paper) Object.assign(x, { said: x.paper, mine: [], seen: [] }); x.mine ??= []; x.seen ??= []; return x }
const checked = (x: Row, of: string): void => { says(x).seen = [...new Set([...x.seen!, of])] }
const doubtful = (x: Row): boolean => (!x.sure || isOut(restsOn(x))) && !(x.said === x.paper && x.seen?.includes('beside'))
const correct = (x: Row, k: string, v: unknown): void => { says(x)[k] = v; x.mine = [...new Set([...x.mine!, k])] }
const sameOne = (x: Row): void => { checked(x, 'beside'); const o = restsOn(x); if (o?.month === x.month && !page().some((y) => restsOn(y) === o && !isOut(y) && doubtful(y))) checked(o, 'second') }
const countToo = (x: Row): void => { const o = page().find((y) => y.id === x.beside); x.both = x.paper; if (o?.month === x.month) checked(o, 'second') }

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

describe('mailboxes by chance', () => {
  const from = Number(process.env.SEED ?? 1), many = Number(process.env.MAILBOXES ?? 240)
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
})
