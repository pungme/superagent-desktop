/**
 * The mail half of "Get my invoices": which mails, which files in them, whose. No Electron and no Apple Mail:
 * both are handed in, so the tests run it on made-up mailboxes. What it finds goes out one by one (`found`).
 */
import { isCreditNote, looksLikeInvoice, mayBeInvoice, type Facts } from '../shared/invoice-facts'
import { NOTHING, numbersIn, plainNumber, speaksOf, type OpenMail } from '../shared/invoice-mails'
import { fitOf, isGoBetween, issuerIn, keyOf, maybeAd, mayBill, monthAfter, monthWords, passesOn, remember, sameCompany, senderOf, type Senders } from '../shared/invoices'
import { kindOf, markOf, type Kind } from './invoice-files'
import { openMail, PAPER, type MailPart } from './invoice-mime'
import type { Paper } from './invoice-read'
import { endsWork } from './invoice-run'

export interface Head { subject: string; sender: string; date: string; rfc: string }
export interface Found {
  key: string
  company: string
  site: string
  facts: Facts
  /** The paper's words: who issued it is asked where it is filed. */
  text: string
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
export interface MailPass<H extends Head = Head> {
  month: string
  queue: H[]
  all: number
  at: number
  /** The list of mails is not whole. */
  cut: boolean
  /** Every mail of the month that is not fully accounted for (shared/invoice-mails.ts). */
  open: OpenMail[]
  done: boolean
  marks: Set<string>
  numbers: Set<string>
  /** Who sent a paper that was filed, whoever it is booked under. */
  sent: Set<string>
  senders: Senders
}
/** Also a mail that does not say who it is from is somebody's. */
const whoOf = (sender: string): { name: string; host: string; site: string } => senderOf(sender) ?? { name: 'Unknown sender', host: '', site: '' }
/** What a mail brings along that is no paper: a drawing in its words, a signature, a date, a card. By what it calls itself, unless its name says it is a paper. */
const aside = (f: MailPart): boolean =>
  !PAPER.test(f.name) &&
  !/^image\/(hei[cf]|tiff?)/.test(f.type) &&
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
    if (seen.has(id) || !(mayBill(m.subject, m.sender) || (m.date >= start && maybeAd(m.subject, m.sender)))) return false
    seen.add(id)
    return true
  })
  for (const m of bills)
    if (m.date < start) {
      const s = whoOf(m.sender)
      remember(senders, keyOf(s.site, s.name), { name: s.name, site: isGoBetween(s.site) ? '' : s.site }, m.date.slice(0, 7))
    }
  const due = bills.filter((m) => m.date >= start).sort((a, b) => a.date.localeCompare(b.date))
  const queue = due.slice(0, 400)
  return { month, queue, all: queue.length, at: 0, cut: cut || due.length > queue.length, open: [], done: queue.length === 0, marks: new Set(), numbers: new Set(), sent: new Set(), senders }
}

const DAMAGED = 'The file in their mail is damaged. Ask them for it again, or get it on their site.'
const NOT_HERE = 'Its file is not on this Mac yet. Open the mail once in Mail, then look again.'

/**
 * One mail, one end. It is open ("no invoice found in it") until a paper of it was filed, and it stays open when anything
 * else in it was not read. What settles an open one later is said in shared/invoice-mails.ts; nothing is dropped here.
 */
async function one<H extends Head>(m: H, p: MailPass<H>, d: MailDeps<H>): Promise<void> {
  const who = whoOf(m.sender)
  const key = keyOf(who.site, who.name)
  const site = isGoBetween(who.site) ? '' : who.site
  const mailed = m.date.slice(0, 10)
  let kept = false
  /** The month and number of an invoice in it that is of another month. */
  let elsewhere: { month: string; number?: string } | undefined
  // The first reason is enough. `note`: the same for a company that has nothing here.
  let unread: string | undefined
  let note: string | undefined
  const not = (why: string, say?: string): void => {
    unread ??= why
    note ??= say
  }
  let text = ''
  let files = 0
  try {
    const raw = await d.source(m)
    const mail = openMail(raw.source)
    text = mail.text
    files = Math.max(raw.files, mail.files.length + mail.missing)
    if (raw.tooBig) not('it is too large to look at', 'Their mail is too large to look at. Save its invoice into this month’s folder, then press Look again.')
    else if (mail.missing || raw.files > mail.files.length + mail.inside) not('its file is not on this Mac yet', NOT_HERE)
    const all = mail.files
      .map((f) => ({ data: f.data, kind: kindOf(f.data), logo: aside(f) }))
      .filter((f): f is { data: Buffer; kind: Kind; logo: boolean } => !!f.kind)
      .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    const papers = all.slice(0, 12)
    const left = mail.files.find((f) => !kindOf(f.data) && !aside(f))
    if (mail.partly) not('a part of it is too large or cut off')
    if (all.length > papers.length) not('it has more files than are looked at')
    if (left) not(refused(left), refused(left) === 'a PDF in it is damaged' ? DAMAGED : papers.length ? undefined : 'The file in their mail is not a PDF, a picture or an XML, so it was left there.')
    const alone = papers.filter((f) => !f.logo).length === 1
    for (const { data, kind, logo } of papers) {
      if (d.stopped()) return
      const mark = markOf(data)
      if (p.marks.has(mark)) { kept = true; continue }
      const paper = await d.open(data, kind)
      if (d.stopped()) return
      if (!paper) {
        if (!logo) not(`a ${kind === 'pdf' ? 'PDF' : 'file'} in it is damaged`, DAMAGED)
        continue
      }
      // A logo in the mail is a picture too, and says nothing about an invoice; a PDF nobody can read, alone in the mail, is kept and marked.
      const blind = paper.locked || paper.text.trim().length < 20
      if (!looksLikeInvoice(paper.text) && !(blind && kind === 'pdf' && alone)) {
        if (logo) continue
        if (paper.locked) not('a PDF in it is locked', 'A file in their mail is locked. Open it yourself with its password.')
        // A large picture without words may be a photo of an invoice, unless the mail brought its invoice already.
        else if (blind ? kind === 'pdf' || (!kept && data.length > 40_000) : mayBeInvoice(paper.text))
          not(blind ? `a ${kind === 'pdf' ? 'PDF' : 'picture'} in it has no words to read` : `a ${kind === 'pdf' ? 'PDF' : 'file'} in it may be an invoice, but nobody could tell`, 'Nobody could read the file in their mail. Look at it yourself.')
        continue
      }
      const facts = await d.read(paper, mailed)
      if (d.stopped()) return
      const of = (facts.date ?? mailed).slice(0, 7)
      if (of !== p.month) { elsewhere ??= { month: of, number: facts.number }; continue }
      // Passed on by somebody, or sent for many: it is of who issued it. Else of who sent it, and filing it asks whether that is so.
      const issuer = issuerIn(paper.text, facts.company)
      const fit = fitOf(paper.text, facts.company, { name: who.name, site })
      const moved = !!issuer && fit !== 'theirs' && fit !== 'like' && (isGoBetween(who.site) || passesOn(m.subject, m.sender))
      const known = moved ? Object.entries(p.senders).find(([, s]) => sameCompany(s, { name: issuer, site: '' })) : undefined
      const to = moved ? { key: known?.[0] ?? keyOf('', issuer), company: known?.[1].name ?? issuer, site: known?.[1].site ?? '' } : { key, company: isGoBetween(who.site) && issuer ? issuer : who.name, site }
      // Looked at again after the wait: two mails with the same paper are read at the same time.
      const number = facts.number && `${to.key}|${facts.number.toLowerCase()}`
      p.sent.add(key)
      if (p.marks.has(mark) || (number && p.numbers.has(number))) { kept = true; continue }
      p.marks.add(mark)
      if (number) p.numbers.add(number)
      if (facts.amount !== undefined && isCreditNote(paper.text)) {
        facts.amount = -facts.amount
        if (facts.tax !== undefined) facts.tax = -facts.tax
      }
      if (mail.partly) facts.doubts.push({ of: 'part', say: 'Part of its mail could not be read.' })
      kept = true
      d.found({ ...to, facts, text: paper.text, kind, data, mark, ...(paper.picture ? { picture: paper.picture } : {}) })
    }
  } catch (e) {
    // Stopped, or the folder is not the chosen one any more: that is no unread mail.
    if (endsWork(e)) throw e
    if (d.stopped()) return
    not('it did not open', 'That mail could not be read. Look again later.')
  }
  if (kept && !unread) return
  // Of the month after: only what may be of this one. The rest is looked at with its own month.
  if (!mailed.startsWith(p.month) && !unread && (elsewhere || !speaksOf(p.month, `${m.subject}\n${text}`))) return
  // "Invoice template", and nothing in it: a leaflet.
  if (!files && !mayBill(m.subject, m.sender)) return
  const other = !unread && !!elsewhere
  p.open.push({
    id: markOf(Buffer.from(m.rfc || `${m.sender}|${m.subject}|${m.date}`)).slice(0, 16),
    key, name: who.name, site, day: mailed, subject: m.subject.slice(0, 160),
    why: unread ?? (elsewhere ? `its invoice is of ${monthWords(elsewhere.month)}` : NOTHING),
    ...(note ? { note } : {}),
    ...(other ? { other: true as const, numbers: elsewhere!.number ? [plainNumber(elsewhere!.number)] : [], others: [] } : numbersIn(`${m.subject}\n${text}`))
  })
}

/** Goes on for at most `ms`, three mails at a time. True: every mail was looked at. */
export async function goOnMail<H extends Head>(p: MailPass<H>, d: MailDeps<H>, ms: number): Promise<boolean> {
  const until = d.now() + ms
  const lane = async (): Promise<void> => {
    while (p.queue.length && d.now() < until && !d.stopped()) {
      const m = p.queue.shift()!
      p.at++
      d.doing(`Mail ${p.at} of ${p.all}: ${whoOf(m.sender).name}`)
      await one(m, p, d)
    }
  }
  await Promise.all([lane(), lane(), lane()])
  p.done = !p.queue.length && !d.stopped()
  return p.done
}
