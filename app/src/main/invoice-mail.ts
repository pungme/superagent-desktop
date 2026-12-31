/**
 * The mail half of "Get my invoices": which mails, which files in them, whose. No Electron and no Apple Mail:
 * both are handed in, so the tests run it on made-up mailboxes. What it finds goes out one by one (`found`).
 */
import { looksLikeInvoice, mayBeInvoice, type Facts } from '../shared/invoice-facts'
import { alsoSpeaksOf, isAd, NOTHING, samePaper, speaksOf, spokenOf, type OpenMail } from '../shared/invoice-mails'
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
  /** The site of the address it came from, whoever it is of. */
  via: string
}
export interface MailDeps<H extends Head> {
  between: (from: string, to: string) => Promise<{ messages: H[]; cut: boolean }>
  source: (h: H) => Promise<{ source: string; files: number; tooBig?: boolean }>
  open: (data: Buffer, kind: Kind) => Promise<Paper | 'failed' | null>
  read: (p: Paper, mailed: string) => Promise<Facts>
  /** 'else': it counts in another month, so this one still waits for its own. */
  found: (f: Found) => 'filed' | 'had' | 'second' | 'else' | void
  /** The month in which a paper whose own month is not clear is here already. */
  where?: (f: Omit<Found, 'picture'>) => string | undefined
  /** The same paper is here in another file, which waits for a model: that file is read first. */
  later?: (f: Omit<Found, 'picture'>) => boolean
  /** A mail that the look at the month before found a paper of this month in, however early it came. */
  also?: (id: string) => boolean
  /** "Mail 4 of 23: Northwind" */
  doing: (text: string) => void
  now: () => number
  stopped: () => boolean
}
export interface MailPass<H extends Head = Head> {
  month: string
  queue: H[]
  /** With a paper whose month is not clear: looked at once more when all others are filed, since its invoice may be among them. */
  again: H[]
  last: boolean
  all: number
  at: number
  /** The list of mails is not whole. */
  cut: boolean
  /** Every mail of the month that is not fully accounted for (shared/invoice-mails.ts). */
  open: OpenMail[]
  done: boolean
  marks: Set<string>
  /** What was filed in this pass: the same invoice again, in a reminder, is no second one. */
  papers: { key: string; via: string; facts: Facts }[]
  /** Who sent a paper that was filed, whoever it is booked under. */
  sent: Set<string>
  /** The companies with a paper that counts in another month. */
  away: Set<string>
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
/** All of it: a stranger can write another mail's id into theirs. */
const idOf = (m: Head): string => [m.rfc, m.sender, m.subject, m.date].join('|')
const shortId = (m: Head): string => markOf(Buffer.from(idOf(m))).slice(0, 16)
const ORDER: Kind[] = ['pdf', 'jpg', 'png', 'xml', 'csv']

/** The mails to open: of this month and a little after it, since December's invoice often comes in January. The three months before only say who bills. */
export async function beginMail<H extends Head>(month: string, senders: Senders, d: MailDeps<H>): Promise<MailPass<H>> {
  const start = `${month}-01`
  const ahead = new Date(Date.parse(`${start}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10)
  const end = new Date(Math.min(d.now() + 864e5, Date.parse(`${monthAfter(month, 1)}-26T00:00:00Z`))).toISOString()
  d.doing('Looking through your mail')
  const { messages, cut } = await d.between(`${monthAfter(month, -3)}-01T00:00:00.000Z`, end)
  const seen = new Set<string>()
  const bills = messages.filter((m) => {
    // The same mail in two mailboxes (Gmail's All Mail) is one mail.
    const id = idOf(m)
    if (seen.has(id) || !(mayBill(m.subject, m.sender) || (m.date >= start && maybeAd(m.subject, m.sender)))) return false
    seen.add(id)
    return true
  })
  // Also who writes in this month, without the month: a name is known by its address before the first paper is filed.
  for (const m of [...bills].sort((a, b) => a.date.localeCompare(b.date))) {
    const s = whoOf(m.sender)
    if (m.date < start || (s.site && !isGoBetween(s.site))) remember(senders, keyOf(s.site, s.name), { name: s.name, site: isGoBetween(s.site) ? '' : s.site }, m.date < start ? m.date.slice(0, 7) : undefined)
  }
  // Also the last days before: an invoice of the 1st is often mailed ahead.
  const due = bills.filter((m) => m.date >= ahead || d.also?.(shortId(m))).sort((a, b) => a.date.localeCompare(b.date))
  const queue = due.slice(0, 400)
  return { month, queue, again: [], last: false, all: queue.length, at: 0, cut: cut || due.length > queue.length, open: [], done: queue.length === 0, marks: new Set(), papers: [], sent: new Set(), away: new Set(), senders }
}

const DAMAGED = 'The file in their mail is damaged. Ask them for it again, or get it on their site.'
const LATER = 'The file in their mail could not be read on this Mac just now. Press Look again.'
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
  /** The months of the invoices in it that are surely of another one. */
  const elsewhere = new Set<string>()
  /** The months in which a paper of it is here already. */
  const there = new Set<string>()
  const early = m.date.slice(0, 10) < `${p.month}-01`
  /** Papers that could be of this month and are asked about, wherever they are filed. */
  const asked: string[] = []
  let again = false
  let gaveUp = 0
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
      .sort((a, b) => Number(a.logo) - Number(b.logo) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    const papers = all.slice(0, 12)
    const left = mail.files.find((f) => !kindOf(f.data) && !aside(f))
    if (mail.partly) not('a part of it is too large or cut off')
    if (all.length > papers.length) not('it has more files than are looked at')
    if (left) not(refused(left), refused(left) === 'a PDF in it is damaged' ? DAMAGED : papers.length ? undefined : 'The file in their mail is not a PDF, a picture or an XML, so it was left there.')
    const alone = papers.filter((f) => !f.logo).length === 1
    for (const [at, { data, kind, logo }] of papers.entries()) {
      if (d.stopped()) return
      const mark = markOf(data)
      if (p.marks.has(mark)) { kept = true; continue }
      const paper = await d.open(data, kind)
      if (d.stopped()) return
      if (paper === 'failed') {
        // The reader gave up, which says nothing about the paper. A mail made to wear it out does so twice, not twelve times.
        if (!logo || data.length > 40_000) not('a file in it could not be read on this Mac just now', LATER)
        if (++gaveUp < 2) continue
        if (at < papers.length - 1) not('not every file in it could be read on this Mac just now', LATER)
        break
      }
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
      const own = !!facts.date && !!facts.dated && !facts.doubts.some((x) => x.of === 'date')
      // Passed on by somebody, or sent for many: it is of who issued it. Else of who sent it, and filing it asks whether that is so.
      const issuer = issuerIn(paper.text, facts.company)
      const fit = fitOf(paper.text, facts.company, { name: who.name, site })
      const moved = !!issuer && fit !== 'theirs' && fit !== 'like' && (isGoBetween(who.site) || passesOn(m.subject, m.sender))
      const known = moved ? Object.entries(p.senders).sort((a, b) => b[1].months.length - a[1].months.length).find(([, s]) => sameCompany(s, { name: issuer, site: '' })) : undefined
      const to = moved ? { key: known?.[0] ?? keyOf('', issuer), company: known?.[1].name ?? issuer, site: known?.[1].site ?? '' } : { key, company: isGoBetween(who.site) && issuer ? issuer : who.name, site }
      // Only its own invoice date puts a paper into another month, or one that was mailed in another month into this one;
      // a day it is due, was ordered or paid does neither.
      if (of !== p.month || (!mailed.startsWith(p.month) && !own)) {
        const at = own ? undefined : d.where?.({ ...to, facts, text: paper.text, kind, data, mark, via: who.site })
        if (own) elsewhere.add(of)
        else if (at === p.month) kept = true
        else if (facts.maybe?.includes(p.month) && !own) {
          asked.push(mark)
          unread = `the day on its invoice is not clear: ${facts.doubts.find((x) => x.of === 'date')!.say.replace(/\.? Check the day\.$/, '')}`
        } else if (at) there.add(at)
        // The other papers of this mail are filed first: its invoice may be one of them.
        else if (!p.last) again = true
        else not('the day on its invoice is not clear, so it may be of another month', 'The day on the invoice in their mail is not clear. Look at it yourself.')
        continue
      }
      // Looked at again after the wait: two mails with the same paper are read at the same time.
      if (p.marks.has(mark)) { kept = true; continue }
      if (!p.last && d.later?.({ ...to, facts, text: paper.text, kind, data, mark, via: who.site })) { again = true; continue }
      // One that nobody answered for is settled by this one.
      if (p.papers.some((x) => x.key === to.key && x.via === who.site && samePaper(x.facts, facts) === 'same' && (facts.unasked || !x.facts.unasked))) { kept = true; if (!p.away.has(to.key)) p.sent.add(key); continue }
      p.marks.add(mark)
      p.papers.push({ key: to.key, via: who.site, facts })
      if (mail.partly) facts.doubts.push({ of: 'part', say: 'Part of its mail could not be read.' })
      kept = true
      const end = d.found({ ...to, facts, text: paper.text, kind, data, mark, via: who.site, ...(paper.picture ? { picture: paper.picture } : {}) })
      if (end === 'else') p.away.add(to.key)
      else p.sent.add(key)
    }
  } catch (e) {
    // Stopped, or the folder is not the chosen one any more: that is no unread mail.
    if (endsWork(e)) throw e
    if (d.stopped()) return
    not('it did not open', 'That mail could not be read. Look again later.')
  }
  if (again) return void p.again.push(m)
  if (elsewhere.size && !kept && alsoSpeaksOf(p.month, [...elsewhere], text)) not('it also speaks of an invoice of this month')
  const open: OpenMail = {
    // Of this month's look: the same mail may be open in the month around too.
    id: `${p.month}:${shortId(m)}`,
    key, name: who.name, site, day: mailed, subject: m.subject.slice(0, 160),
    why: unread ?? NOTHING,
    ...(note ? { note } : {}),
    ...(unread ? { unread: true as const } : {}),
    ...(asked.length ? { papers: asked } : {}),
    ...spokenOf(m.subject, text)
  }
  const quiet = (id: string, words: string): void => void p.open.push({ ...open, id: `${open.id}${id}`, quiet: words })
  for (const of of there) quiet(`in${of}`, `Its invoice is in ${monthWords(of)}`)
  // Of the days before: it had its look with its own month. Here it is named when it may be of this one.
  if (early) {
    const came = monthWords(mailed.slice(0, 7))
    for (const of of elsewhere) quiet(of, kept || unread ? `Belongs to ${monthWords(of)}` : `Came in ${came}, with nothing for this month`)
    if (unread) p.open.push(open)
    else if (kept || elsewhere.size || there.size) return
    else if (speaksOf(p.month, `${m.subject}\n${text}`) && (speaksOf(p.month, m.subject) || !speaksOf(mailed.slice(0, 7), m.subject))) p.open.push(open)
    else quiet('ahead', `Came in ${came} and names no month`)
    return
  }
  for (const of of elsewhere) quiet(of, `Belongs to ${monthWords(of)}`)
  if (!unread && (kept || elsewhere.size || there.size)) return
  if (!unread && !files && !mayBill(m.subject, m.sender) && isAd(m.subject, text)) return quiet('ad', 'Read as advertising')
  if (!asked.length && !mailed.startsWith(p.month) && !speaksOf(p.month, `${m.subject}\n${text}`)) open.after = true
  if (!unread && !mailed.startsWith(p.month) && !speaksOf(p.month, `${m.subject}\n${text}`)) {
    const of = [1, 0, -1, -2].map((n) => monthAfter(mailed.slice(0, 7), n)).find((x) => x !== p.month && speaksOf(x, m.subject))
    if (of) return quiet(of, `Belongs to ${monthWords(of)}`)
    open.late = `Came in ${monthWords(mailed.slice(0, 7))} and names no month`
  }
  p.open.push(open)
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
  if (!p.queue.length && !p.last && !d.stopped()) {
    p.last = true
    p.queue = p.again
    p.at -= p.again.length
    await Promise.all([lane(), lane(), lane()])
  }
  p.done = !p.queue.length && !d.stopped()
  return p.done
}
