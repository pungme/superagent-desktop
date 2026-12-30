/**
 * The mail half of "Get my invoices": which mails, which files in them, whose. No Electron and no Apple Mail:
 * both are handed in, so the tests run it on made-up mailboxes. What it finds goes out one by one (`found`).
 */
import { isCreditNote, looksLikeInvoice, type Facts } from '../shared/invoice-facts'
import { isGoBetween, keyOf, mayBill, monthAfter, remember, senderOf, type Senders } from '../shared/invoices'
import { kindOf, markOf, type Kind } from './invoice-files'
import { openMail } from './invoice-mime'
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

export interface MailPass<H extends Head = Head> {
  month: string
  queue: H[]
  all: number
  at: number
  /** The list of mails is not whole. */
  cut: boolean
  /** Mails of this month of which something was left out. */
  partly: number
  done: boolean
  marks: Set<string>
  numbers: Set<string>
  found: Set<string>
  pending: Map<string, Pending>
}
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
  return { month, queue, all: queue.length, at: 0, cut: cut || due.length > queue.length, partly: 0, done: queue.length === 0, marks: new Set(), numbers: new Set(), found: new Set(), pending: new Map() }
}

async function one<H extends Head>(m: H, p: MailPass<H>, d: MailDeps<H>): Promise<void> {
  const who = senderOf(m.sender)!
  const key = keyOf(who.site, who.name)
  const site = isGoBetween(who.site) ? '' : who.site
  const mailed = m.date.slice(0, 10)
  let kept = false
  let elsewhere = false
  let lost: string | undefined
  try {
    const raw = await d.source(m)
    const mail = openMail(raw.source)
    if (raw.tooBig || (raw.files > 0 && !mail.files.length)) lost = 'Its file is not on this Mac yet. Open the mail once in Mail, then look again.'
    const all = mail.files
      .map((f) => ({ data: f.data, kind: kindOf(f.data) }))
      .filter((f): f is { data: Buffer; kind: Kind } => !!f.kind)
      .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    const papers = all.slice(0, 12)
    // Said also when the company has another invoice here: this one may hold one more.
    if (mail.partly || all.length > papers.length || lost) p.partly++
    if (mail.files.length && !papers.length) lost ??= 'The file in their mail is not a PDF, a picture or an XML, so it was left there.'
    for (const { data, kind } of papers) {
      if (d.stopped()) return
      const mark = markOf(data)
      if (p.marks.has(mark)) { kept = true; continue }
      const paper = await d.open(data, kind)
      if (d.stopped()) return
      if (!paper) continue
      // A logo in the mail is a picture too, and says nothing about an invoice; one nobody can read, alone in the mail, is kept and marked.
      const unread = paper.locked || (kind === 'pdf' && paper.text.trim().length < 20)
      if (!looksLikeInvoice(paper.text) && !(unread && papers.length === 1)) continue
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
    p.partly++
    lost ??= 'That mail could not be read. Look again later.'
  }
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

/** What was not looked at, in the person's words; empty: everything was. */
export const leftOutOf = (p: Pick<MailPass, 'cut' | 'partly'>): string =>
  [p.cut && 'your mailbox is very large, so some mails were left out.', p.partly > 0 && `${p.partly === 1 ? 'one mail' : `${p.partly} mails`} could not be read whole.`].filter(Boolean).join(' Also, ').replace(/^./, (c) => c.toUpperCase())
