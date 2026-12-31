import { REMARK } from '../shared/invoice-facts'
import { dayWords } from '../shared/invoice-mails'
import { monthWords } from '../shared/invoices'
import { askedIn, cutForThem, cutOf, known, leftOf, mailsToSay, resting, tallyOf, type Known } from './invoices-job'

/** What the accountant gets to read: the table and the letter. Both say every sum and every open point that the page says. */
const cash = (n: number | undefined): string => (n === undefined ? '' : n.toFixed(2))
const byDay = (a: Known, b: Known): number => Number(b.state === 'found') - Number(a.state === 'found') || (a.date ?? '').localeCompare(b.date ?? '') || a.name.localeCompare(b.name)
/** `p`: which files are in the zip, and what each is called there. */
export function tableOf(id: string, month: string, p: { have: string[]; names: Record<string, string> }): { rows: Known[]; lines: string[][] } {
  const rows = known(id, month).filter((k) => k.state !== 'found' || p.have.includes(k.rec.id)).sort(byDay)
  const cut = cutOf(id, month)
  return { rows, lines: [
    ['Date', 'Company', 'Invoice number', 'Amount', 'Tax', 'Currency', 'File', 'Note'],
    ...rows.map((k) => (k.state === 'found' ? [k.date ?? '', k.name, k.number ?? '', cash(k.amount), cash(k.tax), k.cur ?? '', p.names[k.rec.id] ?? '', [k.remark, ...k.doubts.map((d) => d.say), ...(p.names[k.rec.id] === k.rec.file ? [] : ['In the folder this file has another name.'])].filter(Boolean).join(' ')] : ['', k.name, '', '', '', '', '', 'Missing'])),
    ...resting(id, month).map((r) => [r.facts.date ?? '', r.name, r.facts.number ?? '', '', '', '', p.names[r.rec.id] ?? '', `Not counted${r.facts.amount === undefined ? '' : ` (${[r.facts.cur, cash(r.facts.amount / 100)].filter(Boolean).join(' ')})`}: ${r.why}`]),
    ...mailsToSay(id, month).map((m) => ['', m.name, '', '', '', '', '', `Mail of ${dayWords(m.day)}: ${m.why}`]),
    ...askedIn(id, month).map((w) => ['', '', '', '', '', '', '', w]),
    ...(cut ? [['', '', '', '', '', '', '', `Not everything was looked at: ${cut}`]] : [])
  ] }
}
/** The letter with the zip. Counted and added up from what is in it (`rows`); `more`: files in it that do not count. */
export function letterOf(id: string, month: string, rows: Known[], more: number): string {
  const t = tallyOf(rows)
  const left = leftOf(id, month, mailsToSay(id, month), cutForThem(cutOf(id, month)))
  const there = askedIn(id, month).join(' ')
  const sum = t.sums.map(([c, n]) => `${c} ${n.toFixed(2)}`).join(' and ')
  const dun = rows.filter((k) => k.remark === REMARK.reminder).map((k) => k.name)
  return `Hello,\n\nattached are my invoices for ${monthWords(month)}: ${t.have} ${t.have === 1 ? 'file' : 'files'}${sum ? `, together ${sum}` : ''}, with a table.${t.missing.length ? `\n\nStill missing: ${t.missing.join(', ')}. I will send ${t.missing.length === 1 ? 'it' : 'them'} later.` : ''}${t.doubts ? `\n\nI still have to check ${t.doubts === 1 ? 'one of them' : `${t.doubts} of them`}: the table says which, and why.` : ''}${more ? `\n\nThe zip also has ${more === 1 ? 'one file that is' : `${more} files that are`} not counted: the table says why.` : ''}${dun.length ? `\n\n${dun.length === 1 ? 'One file is a reminder, not the invoice itself' : `${dun.length} files are reminders, not the invoices themselves`}: ${dun.join(', ')}.` : ''}${left ? `\n\nStill open: ${left}` : ''}${there ? `\n\n${there}` : ''}\n\nBest regards`
}
