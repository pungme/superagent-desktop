/**
 * The mail half of "Get my invoices": which mails, which files in them, whose. No Electron and no Apple Mail:
 * both are handed in, so the tests run it on made-up mailboxes. What it finds goes out one by one (`found`).
 */
import { isCreditNote, looksLikeInvoice, type Facts } from '../shared/invoice-facts'
import { isGoBetween, keyOf, mayBill, monthAfter, remember, senderOf, type Senders } from '../shared/invoices'
import { kindOf, markOf, type Kind } from './invoice-files'
import { openMail, type MailPart } from './invoice-mime'
import type { Paper } from './invoice-read'
import { endsWork } from './invoice-run'

export interface Head { subject: string; sender: string; date: string; rfc: string }
export interface Found {
  key: string
  company: string
  site: string
  facts: Facts
  kind: Kind
  data: Buffer
  mark: string
  picture?: Buffer
}
export interface MailDeps<H extends Head> {
  between: (from: string, to: string) => Promise<{ messages: H[]; cut: boolean }>
  source: (h: H) => Promise<{ source: string; files: number; tooBig?: boolean }>
  open: (data: Buffer, kind: Kind) => Promise<Paper | null>
  read: (p: Paper, mailed: string) => Promise<Facts>
  found: (f: Found) => void
  /** "Mail 4 of 23: Northwind" */
  doing: (text: string) => void
  now: () => number
  stopped: () => boolean
}
/** A company that wrote about an invoice without one we could keep. `lost`: the mail is there, its file is not. */
export interface Pending { company: string; site: string; why: 'site' | 'nowhere'; lost?: string }

/** A mail that nobody read whole, and what was the matter with it. */
export interface Unread { name: string; day: string; why: string }

export interface MailPass<H extends Head = Head> {
  month: string
  queue: H[]
  all: number
  at: number
  /** The list of mails is not whole. */
  cut: boolean
  /** Every mail of which something was left out, whether or not its company has another invoice here. */
  partly: Unread[]
  done: boolean
  marks: Set<string>
  numbers: Set<string>
  found: Set<string>
  pending: Map<string, Pending>
}
/** What a mail brings along that is no paper: a drawing in its words, a signature, a date, a card. By what it calls itself, unless its name says it is a paper. */
const aside = (f: MailPart): boolean =>
  !/\.(pdf|xml|csv)$/i.test(f.name) &&
  ((!!f.inline && /^image\//.test(f.type)) || /^(image\/(gif|svg)|text\/(calendar|x-vcard|vcard)|application\/(ics|(x-)?pkcs7-signature|pgp-)|message\/)/.test(f.type) || /\.(p7s|asc|sig|ics|vcf)$/i.test(f.name))
/** Why a file that is not one we keep was left in the mail. */
const refused = (f: MailPart): string =>
  f.data.subarray(0, 5).toString('latin1') === '%PDF-' ? 'a PDF in it is damaged' : /\.csv$|csv/i.test(f.name + f.type) ? 'a table in it is damaged or could run something' : 'a file in it is of a kind that is not kept'
const ORDER: Kind[] = ['pdf', 'jpg', 'png', 'xml', 'csv']

/** The mails to open: of this month and a little after it, since December's invoice often comes in January. The three months before only say who bills. */
export async function beginMail<H extends Head>(month: string, senders: Senders, d: MailDeps<H>): Promise<MailPass<H>> {
  const start = `${month}-01`
  const end = new Date(Math.min(d.now() + 864e5, Date.parse(`${monthAfter(month, 1)}-26T00:00:00Z`))).toISOString()
  d.doing('Looking through your mail')
  const { messages, cut } = await d.between(`${monthAfter(month, -3)}-01T00:00:00.000Z`, end)
  const seen = new Set<string>()
  const bills = messages.filter((m) => {
    // The same mail in two mailboxes (Gmail's All Mail) is one mail.
    const id = m.rfc || `${m.sender}|${m.subject}|${m.date}`
    if (seen.has(id) || !mayBill(m.subject, m.sender) || !senderOf(m.sender)) return false
    seen.add(id)
    return true
  })
  for (const m of bills)
    if (m.date < start) {
      const s = senderOf(m.sender)!
      remember(senders, keyOf(s.site, s.name), { name: s.name, site: isGoBetween(s.site) ? '' : s.site }, m.date.slice(0, 7))
    }
  const due = bills.filter((m) => m.date >= start).sort((a, b) => a.date.localeCompare(b.date))
  const queue = due.slice(0, 400)
  return { month, queue, all: queue.length, at: 0, cut: cut || due.length > queue.length, partly: [], done: queue.length === 0, marks: new Set(), numbers: new Set(), found: new Set(), pending: new Map() }
}

const DAMAGED = 'The file in their mail is damaged. Ask them for it again, or get it on their site.'

async function one<H extends Head>(m: H, p: MailPass<H>, d: MailDeps<H>): Promise<void> {
  const who = senderOf(m.sender)!
  const key = keyOf(who.site, who.name)
  const site = isGoBetween(who.site) ? '' : who.site
  const mailed = m.date.slice(0, 10)
  let kept = false
  let elsewhere = false
  let lost: string | undefined
  // Said also when the company has another invoice here: this mail may hold one more. The first reason is enough.
  let unread: string | undefined
  try {
    const raw = await d.source(m)
    const mail = openMail(raw.source)
    if (raw.tooBig || (raw.files > 0 && !mail.files.length)) {
      lost = 'Its file is not on this Mac yet. Open the mail once in Mail, then look again.'
      unread = 'its file is not on this Mac yet'
    }
    const all = mail.files
      .map((f) => ({ data: f.data, kind: kindOf(f.data), logo: aside(f) }))
      .filter((f): f is { data: Buffer; kind: Kind; logo: boolean } => !!f.kind)
      .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    const papers = all.slice(0, 12)
    const left = mail.files.find((f) => !kindOf(f.data) && !aside(f))
    if (mail.partly) unread ??= 'a part of it is missing, too large or cut off'
    if (all.length > papers.length) unread ??= 'it has more files than are looked at'
    if (left) unread ??= refused(left)
    const alone = papers.filter((f) => !f.logo).length === 1
    if (left?.data.subarray(0, 5).toString('latin1') === '%PDF-') lost ??= DAMAGED
    if (mail.files.length && !papers.length) lost ??= 'The file in their mail is not a PDF, a picture or an XML, so it was left there.'
    for (const { data, kind, logo } of papers) {
      if (d.stopped()) return
      const mark = markOf(data)
      if (p.marks.has(mark)) { kept = true; continue }
      const paper = await d.open(data, kind)
      if (d.stopped()) return
      if (!paper) {
        if (logo) continue
        unread ??= `a ${kind === 'pdf' ? 'PDF' : 'file'} in it is damaged`
        lost ??= DAMAGED
        continue
      }
      // A logo in the mail is a picture too, and says nothing about an invoice; a PDF nobody can read, alone in the mail, is kept and marked.
      const blind = paper.locked || paper.text.trim().length < 20
      if (!looksLikeInvoice(paper.text) && !(blind && kind === 'pdf' && alone)) {
        // A large picture without words may be a photo of an invoice, unless the mail brought its invoice already.
        if (blind && !logo && (kind === 'pdf' || (!kept && data.length > 40_000))) {
          unread ??= paper.locked ? 'a PDF in it is locked' : `a ${kind === 'pdf' ? 'PDF' : 'picture'} in it has no words to read`
          lost ??= paper.locked ? 'A file in their mail is locked. Open it yourself with its password.' : 'Nobody could read the file in their mail. Look at it yourself.'
        }
        continue
      }
      const facts = await d.read(paper, mailed)
      if (d.stopped()) return
      const of = (facts.date ?? mailed).slice(0, 7)
      if (of !== p.month) { elsewhere = true; continue }
      // Looked at again after the wait: two mails with the same paper are read at the same time.
      const number = facts.number && `${key}|${facts.number.toLowerCase()}`
      if (p.marks.has(mark) || (number && p.numbers.has(number))) { kept = true; continue }
      p.marks.add(mark)
      if (number) p.numbers.add(number)
      if (facts.amount !== undefined && isCreditNote(paper.text)) {
        facts.amount = -facts.amount
        if (facts.tax !== undefined) facts.tax = -facts.tax
      }
      if (mail.partly) facts.doubts.push({ of: 'part', say: 'Part of its mail could not be read.' })
      kept = true
      p.found.add(key)
      d.found({ key, company: facts.company && isGoBetween(who.site) ? facts.company : who.name, site, facts, kind, data, mark, ...(paper.picture ? { picture: paper.picture } : {}) })
    }
  } catch (e) {
    // Stopped, or the folder is not the chosen one any more: that is no unread mail.
    if (endsWork(e)) throw e
    if (d.stopped()) return
    unread ??= 'it did not open'
    lost ??= 'That mail could not be read. Look again later.'
  }
  if (unread) p.partly.push({ name: who.name, day: mailed, why: unread })
  if (!kept && !elsewhere && mailed.startsWith(p.month) && !p.pending.has(key)) p.pending.set(key, { company: who.name, site, why: site ? 'site' : 'nowhere', ...(lost ? { lost } : {}) })
}

/** Goes on for at most `ms`, three mails at a time. True: every mail was looked at. */
export async function goOnMail<H extends Head>(p: MailPass<H>, d: MailDeps<H>, ms: number): Promise<boolean> {
  const until = d.now() + ms
  const lane = async (): Promise<void> => {
    while (p.queue.length && d.now() < until && !d.stopped()) {
      const m = p.queue.shift()!
      p.at++
      d.doing(`Mail ${p.at} of ${p.all}: ${senderOf(m.sender)!.name}`)
      await one(m, p, d)
    }
  }
  await Promise.all([lane(), lane(), lane()])
  p.done = !p.queue.length && !d.stopped()
  return p.done
}

const dayWords = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
/** What was not looked at, in the person's words, with each mail by name; empty: everything was. */
export function leftOutOf(p: Pick<MailPass, 'cut' | 'partly'>): string {
  const n = p.partly.length
  const some = [...p.partly].sort((a, b) => a.day.localeCompare(b.day)).slice(0, 3).map((u) => `${u.name}, ${dayWords(u.day)} (${u.why})`)
  const mails = n > 0 && `${n === 1 ? 'one mail' : `${n} mails`} could not be read whole: ${some.join('; ')}${n > 3 ? `; and ${n - 3} more` : ''}.`
  return [p.cut && 'your mailbox is very large, so some mails were left out.', mails].filter(Boolean).join(' Also, ').replace(/^./, (c) => c.toUpperCase())
}
