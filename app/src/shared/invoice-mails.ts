import { DATED_NOT, hasAmount, NAMED, unknownTongue, type Doubt, type Facts } from './invoice-facts'
import { addressDoubt, isGoBetween, nameDoubt, sameCompany, type Sited, type RowState } from './invoices'
import { monthWords } from './months'

/**
 * How every mail that was looked at and every paper ends. This is the one place that says so; the mail step
 * (main/invoice-mail.ts), the filing (main/invoices-job.ts) and the page only ask it.
 *
 * One rule: the app settles something by itself only when it is certain. Anything else stays visible, keeps the month
 * open and asks.
 *
 * - Two papers are one expense for certain (`certain`) when they are one file, one invoice sent again (number, sum and
 *   its own invoice date), or an invoice and its receipt (number and sum), and no address on them is in doubt. Then one
 *   counts, the invoice before its receipt, also over the months around and whichever was run first.
 * - Two that only look like one: the line that is here stays as it is, whatever comes, and the other is not counted but
 *   asked about (`beside`, not `sure`). In one month, the one with a doubt about its address is always the other.
 * - Only a paper's own invoice date is proof of its month (`Facts.dated`). Any other day is doubted.
 * - A mail is open from the start (`endsOf`). It ends when its papers were filed, when a line stands for that very mail,
 *   or when the person settles it. Else it is named, and while one is, no month is called whole.
 * - What is of another month by its own invoice date, speaks of an invoice that is here, or is an advert, keeps nothing
 *   open and is still said, in a quiet line. No mail ends without a word: words can be misread.
 *
 * Settling by itself needs proof; where there is a doubt, it is named. Pure.
 */
export interface OpenMail {
  /** Of that very mail, on every look. */
  id: string
  key: string
  name: string
  site: string
  day: string
  subject: string
  /** "a PDF in it is damaged" */
  why: string
  /** The same for the line of a company that has nothing here. */
  note?: string
  /** What it says beside "invoice no.", and everything else in it that could be a number. */
  numbers: string[]
  others: string[]
  /** The numbers in its subject: what it is about. */
  about: string[]
  /** A file in it was not read: no number settles that. */
  unread?: true
  /** It speaks of an invoice that is new or ready, or in words nobody here knows. */
  fresh?: true
  /** It speaks of one before: a number in it may be that one's. */
  past?: true
  /** It came in the month after and does not say for which month. */
  late?: string
  /** It came in the month after and does not say that it is of this one: named on the page, not for the accountant. */
  after?: true
  /** The marks of papers in it that could be of this month, by a day that may be another invoice's. */
  papers?: string[]
  /** It keeps nothing open: "Belongs to November 2026". */
  quiet?: string
}
/** A line of the page, as far as this needs it. `mail`: the one mail it stands for. */
export interface Held { key: string; state: string; mail?: string; facts?: { number?: string } }

export const NOTHING = 'no invoice found in it'
export const plainNumber = (n = ''): string => n.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const SAYS = /(?:invoice|receipt|bill|rechnung|quittung|beleg|facture|factura|fattura|factuur|faktur\p{L}*|számla|lasku|number|nummer|numéro|número|numero|no|nr|n°|№|#)[\s.:#°№-]*(?=[\p{L}\p{N}._/-]*\p{N})([\p{L}\p{N}][\p{L}\p{N}._/-]{0,30})/giu
const TOO_MANY = 300
/** The numbers in a mail's own words. Too many to look at: one that never fits, so that nothing is settled by halves. */
export function numbersIn(text: string): Pick<OpenMail, 'numbers' | 'others'> {
  const numbers = [...new Set([...text.matchAll(SAYS)].map((m) => plainNumber(m[1])))]
  const others = [...new Set((text.match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu) ?? []).filter((w) => /\p{N}/u.test(w)).map(plainNumber))].filter((w) => !numbers.includes(w))
  return numbers.length + others.length > TOO_MANY ? { numbers: ['?'], others: [] } : { numbers, others }
}
const isYear = (n: string): boolean => /^20\d\d$/.test(n)
/** "nw2291" and "nw2300" are of one kind; bare digits only when they are as many. */
const kind = (n: string): string => (/^\d+$/.test(n) ? n.replace(/\d/g, '0') : n.replace(/\d+/g, '0'))
const FRESH = /(?<!\p{L})(new|ready|available|attached|enclosed|latest|next|view your|online|neue[nrs]?|bereit|verfügbar|anbei|angehängt|anhang|nächste\p{L}*|nouvel(?:le)?|disponible|ci-joint|prochaine?|nuev[ao]|adjunt[ao]|próxim[ao]|lista|nuov[ao]|allegat[ao]|pronta|disponibile|nieuwe?|klaar|beschikbaar|bijgevoegd|volgende|nov[aáoý]|dostępn\p{L}*|gotow\p{L}*|załącz\p{L}*|now[ay]|új|elkészült|elérhető|mellékel\p{L}*|következő|ny|nya|nytt|tillgänglig|bifogad|klar|vedhæftet|vedlagt|uusi|valmis|liit\p{L}*|přilož\p{L}*|připraven\p{L}*|noua|atașat|dostupan|spreman|prilog\p{L}*|yeni|hazır|ekte)(?!\p{L})/iu
const PAST = /(?<!\p{L})(thank\p{L}*|paid|paying|payments?|received|last|previous|dank\p{L}*|bezahl\p{L}*|\p{L}*zahlung\p{L}*|letzte\p{L}*|merci|paiement|dernière|gracias|pago|grazie|pagament\p{L}*|betal\p{L}*|betaal\p{L}*|köszön\p{L}*|fizet\p{L}*|dzięk\p{L}*|płat\p{L}*|tack|kiitos|maks\p{L}*|hvala|plać\p{L}*|teşekkür\p{L}*|ödeme\p{L}*)(?!\p{L})/iu
/** What a mail's own words say about which invoice it means. */
export function spokenOf(subject: string, text: string): Pick<OpenMail, 'numbers' | 'others' | 'about' | 'fresh' | 'past'> {
  const all = `${subject}\n${text}`
  const top = numbersIn(subject)
  const strange = unknownTongue(text)
  return { ...numbersIn(all), about: [...top.numbers, ...top.others], ...(strange || FRESH.test(all) ? { fresh: true as const } : {}), ...(strange || PAST.test(all) ? { past: true as const } : {}) }
}
/**
 * Proof that a mail speaks only of an invoice that is here: every file in it was read, its subject has the number, no
 * other number in it looks like an invoice's, and it does not speak of a new one. "Thank you for paying NW-1" beside a
 * damaged file, or beside "your new invoice is ready", is no proof.
 */
export function isHere(m: Pick<OpenMail, 'numbers' | 'others' | 'about' | 'unread' | 'fresh'>, here: ReadonlySet<string>): boolean {
  if (m.unread || m.fresh) return false
  const known = (n: string): boolean => n.length >= 3 && here.has(n)
  const kinds = new Set([...here].map(kind))
  return m.about.some(known) && m.numbers.every((n) => known(n) || isYear(n)) && m.others.every((n) => known(n) || isYear(n) || !kinds.has(kind(n)))
}

/** The number as the mail writes it. */
const hereIn = (m: OpenMail, here: ReadonlySet<string>): string => (m.subject.match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu) ?? []).find((w) => here.has(plainNumber(w))) ?? 'an invoice'

/**
 * How the mails stand now. `here`: the numbers of the invoices that are filed, per company, also of the months around.
 * `settled`: those the person said something about. A line stands for the one mail it was made for (`mail`), whether it
 * waits or was left out by the person, and never for one that comes later.
 */
export function endsOf(mails: OpenMail[], rows: Held[], here: ReadonlyMap<string, ReadonlySet<string>>, settled: ReadonlySet<string>): { open: OpenMail[]; quiet: OpenMail[] } {
  const taken = new Set(rows.flatMap((r) => r.mail ?? []))
  const out: { open: OpenMail[]; quiet: OpenMail[] } = { open: [], quiet: [] }
  for (const m of mails) {
    if (settled.has(m.id) || taken.has(m.id)) continue
    if (m.quiet) out.quiet.push(m)
    else if (isHere(m, here.get(m.key) ?? new Set())) out.quiet.push({ ...m, quiet: `Speaks of ${hereIn(m, here.get(m.key)!)}, which is here` })
    // The next month's bill of a company that has this month's here, most likely: said, and nothing waits for it.
    else if (m.late && !m.unread && rows.some((r) => r.key === m.key && r.state === 'found')) out.quiet.push({ ...m, quiet: m.late })
    else out.open.push(m)
  }
  return out
}
export const leftOver = (...a: Parameters<typeof endsOf>): OpenMail[] => endsOf(...a).open
/** Of a mail whose paper is in another month. A receipt is never called the invoice: that one may be here (#830's Z2). */
export const isIn = (month: string, receipt?: boolean): string => `Its ${receipt ? 'receipt' : 'invoice'} is in ${monthWords(month)}`
/** "Belongs to November 2026: Late Ltd, Duo Studio": one line for each reason. */
export function quietWords(quiet: OpenMail[]): string[] {
  return [...new Set(quiet.map((m) => m.quiet!))].flatMap((q) => {
    const names = [...new Set(quiet.filter((m) => m.quiet === q).map((m) => m.name))]
    // Every name, on as many lines as that takes: the page cuts a long one.
    const lines = [`${q}: `]
    for (const [i, n] of names.entries()) {
      if (lines.at(-1)!.length + n.length > 340) lines.push(`${q}: `)
      lines[lines.length - 1] += `${n}${i < names.length - 1 ? ', ' : ''}`
    }
    return lines.map((l) => l.replace(/, $/, ''))
  })
}
/**
 * Which open mail a paper that came another way is the invoice of: the one with its number in the subject; else the
 * first that names no other. A number beside "thank you for your payment" may be the last one's, so that mail stays.
 */
export function mailFor(mails: OpenMail[], rows: Held[], key: string, number?: string): string | undefined {
  const taken = new Set(rows.flatMap((r) => r.mail ?? []))
  const open = mails.filter((m) => m.key === key && !m.quiet && !taken.has(m.id))
  const n = plainNumber(number)
  const named = (m: OpenMail): string[] => m.numbers.filter((x) => x.length >= 3 && !isYear(x))
  return (open.find((m) => n && m.about.includes(n)) ?? open.find((m) => n && !m.past && named(m).includes(n) && named(m).every((x) => x === n)) ?? open.find((m) => !named(m).length))?.id
}

// ---------- papers ----------
export interface Line { id: string; key: string; name: string; site: string; state: RowState; mark?: string; facts?: Facts; mail?: string; via?: string; /** Its file is in the folder. */ here: boolean; /** The person left it out. */ out?: boolean; /** Its paper came from an address that is not known for that name. */ strange?: boolean; /** It does not count, because of another line. */ rests?: boolean; /** For one of another month. */ month?: string; /** The person corrected its day into the month that is looked at. */ moved?: boolean; /** The person has said something of it: it stays a line (`arrange`). */ word?: boolean }
export interface Coming { key: string; name: string; site: string; facts: Facts; text: string; mark: string; from: 'mail' | 'site' | 'before'; /** Their word, for one they dated into this month. */ word?: boolean; /** The site of the address it was mailed from; '' when there is none. */ via?: string }
export type Placed =
  | { end: 'had'; by: Line }
  | { end: 'filed'; /** It does not count, because of that line. `sure`: they are one expense for certain; else the person is asked. */ beside?: { line: Line; sure: boolean; /** Only because nobody could read one of them: decided again once somebody has (`arrange`). */ unread?: true }; /** Those that do not count any more, because of this one. */ over: Line[]; old?: Line; /** Its own line, when it may not take the company's. */ key: string; site: string; doubts: Doubt[]; via?: string; strange?: true }
/** Nobody answered for one of the two, and their words differ: what was said of one says nothing of the other. */
export const unread = (a: Facts, b: Facts): boolean => !!(a.unasked || b.unasked) && !(a.words && a.words === b.words)
/** How two papers of one company stand. 'same': one invoice, sent again; 'like': the same number and sum, or the same day and sum without two numbers to tell by; 'maybe': an invoice, and a later receipt or reminder of that sum which does not say its number. */
export function samePaper(a: Facts, b: Facts): 'same' | 'twin' | 'like' | 'maybe' | null {
  const [m, n] = [plainNumber(a.number), plainNumber(b.number)]
  // One whose sum waits for the person's word is still the same paper as the like.
  const of = (f: Facts): number | undefined => f.amount ?? f.either?.amount
  const sum = of(a) !== undefined && of(a) === of(b) && a.cur === b.cur
  const day = !!a.date && a.date === b.date
  // One of them may be money back, the other is money spent: neither takes the other's place, and the person is told.
  // One that waits only because no model answered is taken for what the rules make of it.
  const asks = (f: Facts): boolean => f.amount === undefined && !((a.unasked || b.unasked) && f.either?.spent)
  if (sum && asks(a) !== asks(b)) return 'twin'
  const is = (f: Facts): number => (f.remark === 'reminder' ? 2 : f.receipt ? 1 : 0)
  const [bill, later] = is(a) < is(b) ? [a, b] : [b, a]
  const maybe = sum && is(a) !== is(b) && (is(bill) > 0 || (later.date ?? '9') >= (bill.date ?? '')) ? 'maybe' : null
  if (m && n) return m !== n ? maybe : !sum ? 'twin' : day && a.dated && b.dated && !unread(a, b) && a.remark !== 'reminder' === (b.remark !== 'reminder') ? 'same' : 'like'
  return sum && day ? 'like' : maybe
}
const worth = (f: Facts): number => f.amount ?? (f.unasked ? f.either?.amount : undefined) ?? 0
/** A receipt or a reminder: it is about an invoice. */
export const aboutOne = (f: Facts): boolean => !!f.receipt || f.remark === 'reminder'
/** The invoice counts, not its receipt or a reminder. Between any others the one that is here stays. */
export const goesFirst = (a: Facts, b: Facts): boolean => !aboutOne(a) && aboutOne(b)
/** An invoice and its receipt or reminder: exactly one of them is one, with the number and sum of the other, and not from before it. */
function isReceiptOf(a: Facts, b: Facts): boolean {
  const [paid, bill] = aboutOne(a) ? [a, b] : [b, a]
  return aboutOne(paid) && !aboutOne(bill) && !!plainNumber(a.number) && samePaper(a, b) !== 'twin' && plainNumber(a.number) === plainNumber(b.number) && !(paid.date && bill.date && paid.date < bill.date)
}
/** On the line of a paper that does not count, about the one that does. `month`: when that is another one. */
export function besideWords(is: Facts, o: Facts, sure: boolean, month?: string, notRead?: boolean): string {
  if (sure && month) return goesFirst(is, o) ? `Its ${o.receipt ? 'receipt' : 'reminder'} is in ${monthWords(month)}, and counts there.` : aboutOne(is) && !aboutOne(o) ? `Its invoice is in ${monthWords(month)}.` : `The same one is in ${monthWords(month)}, and counts there.`
  const like = is.number && plainNumber(is.number) === plainNumber(o.number) ? 'number' : 'day'
  return `It has the ${like} and sum of ${month ? `one in ${monthWords(month)}` : `the one${o.date ? ` of ${dayWords(o.date)}` : ' above'}`}${notRead ? `, and ${ONE_UNREAD}` : ''}.`
}
/** `which`: when more than one of that month is asked about. The page has the same words. */
export const twinIn = (month?: string, which?: string): string => `Another paper of theirs${month ? ` in ${monthWords(month)}` : ''}${which ? ` (${which})` : ''} looks like this one. Check that both count.`
const ONE_UNREAD = 'nobody could read one of the two'
/** What one paper says of itself, and the month it is of by its own day: never what the person made of it. */
export interface Own { facts: Facts; home: string }
/** A credit note names the invoice it takes back: that is no second one. */
const takesBack = (a: Facts, b: Facts, is: ReturnType<typeof samePaper>): boolean => is === 'twin' && worth(a) * worth(b) < 0
/**
 * Whether two papers may be one invoice. This is the one rule for the question "check that both count": it is asked while both
 * count, for each pair by itself, until the person has answered for that very pair. Leaving one out, taking it back or dating
 * it only hides or shows the question.
 */
export const mayBeOne = (a: Own, b: Own): boolean => {
  const apart = Math.abs(monthsTo(a.home, b.home))
  const is = apart < 7 ? samePaper(a.facts, b.facts) : null
  return !!is && !takesBack(a.facts, b.facts, is) && (is !== 'maybe' || apart < 3)
}
/** Two papers, whichever is named first: what the person said of them is kept under it. The page has the same rule. */
export const pairOf = (a: string, b: string): string => [a, b].sort().join(' ')
/**
 * The papers of one expense after the first look: five rules, and `groupOf`, `arrange` and `mayBeOne` are the one place that
 * holds them. main/invoices-job.ts only fetches the papers and writes down what comes out.
 *
 * 1. A pair that was read and settled (`Stood.settled`) is never taken apart: the resting one is not worked out again, it only
 *    follows its line when that one comes to rest too.
 * 2. A group is made from the papers' own links and from what the papers say (`groupOf`), never from the month looked at, and
 *    never from what the person made of them: `facts` and `home` are always what the paper itself says.
 * 3. What the person said stays: that paper is a line with their word (`word`), and the others are compared with it like with
 *    any other. Two they said both count (`apart`) are not compared with each other.
 * 4. What is not certain asks. Nothing outside the group is touched.
 * 5. Two that may be one invoice (`mayBeOne`) never both count without a question about that pair, or the person's answer to it.
 */
export interface Stood extends Own { id: string; month: string; mark: string; /** It counts or is left out, and the person has said something of it: it stays a line. */ word?: boolean; out?: boolean; /** The line it does not count beside now. */ on?: string; settled?: boolean; /** The papers they said it counts beside. */ apart?: string[]; /** From an address nobody knows: it proves nothing about another. */ strange?: boolean }
const sumOf = (f: Facts): string => `${f.amount ?? f.either?.amount} ${f.cur}`
const told = (a: Stood, b: Stood): boolean => !!a.apart?.includes(b.mark) || !!b.apart?.includes(a.mark)
/** All that hang together with that one: by a link, by being the same file, or by reading like one expense at most six months apart. A later receipt that names no invoice (`maybe`) is no link: with one price a month that would be the whole year. */
export function groupOf(papers: Stood[], id: string): Stood[] {
  const like = (a: Stood, b: Stood): boolean => !a.strange && !b.strange && Math.abs(monthsTo(a.home, b.home)) <= 6 && sumOf(a.facts) === sumOf(b.facts) && !['maybe', null].includes(samePaper(a.facts, b.facts))
  const linked = (a: Stood, b: Stood): boolean => a.mark === b.mark || a.on === b.id || b.on === a.id || told(a, b)
  const group = papers.filter((p) => p.id === id)
  for (const p of group) group.push(...papers.filter((o) => !group.includes(o) && (linked(p, o) || like(p, o))))
  return group
}
/** Where it stands: a line of its own, or beside the line it does not count because of. */
export interface Stands { p: Stood; beside?: { line: Stood; sure: boolean; unread?: true } }
/**
 * All papers of one company with one sum, worked out again as a whole: the same papers and answers give the same result, in
 * whatever order they were read and the months were looked at. First comes what the person has spoken of, then an invoice before
 * its receipt or reminder, one that counts before one nobody could read, and that before one that asks. The rules for two
 * papers are those of `place`.
 */
export function arrange(papers: Stood[]): Stands[] {
  const rank = ({ word, facts: f, month, mark }: Stood): string => [word ? 0 : 1, aboutOne(f) ? 1 : 0, f.amount !== undefined ? 0 : f.unasked ? 1 : 2, month, mark].join()
  const lines: Stood[] = []
  return [...papers].sort((a, b) => (rank(a) < rank(b) ? -1 : 1)).map((p) => {
    const alike = lines.filter((r) => !told(r, p)).map((r) => {
      const is = r.mark === p.mark ? 'same' : samePaper(r.facts, p.facts)
      return { r, is, certain: is === 'same' || (is === 'like' && !unread(r.facts, p.facts) && isReceiptOf(r.facts, p.facts)) }
    }).filter((h) => h.is === 'same' || h.is === 'like')
    if (alike.length && !p.word) {
      const first = alike.find((h) => h.certain) ?? alike[0]
      const sure = first.is === 'same' || alike.every((h) => h.certain)
      return { p, beside: { line: first.r, sure, ...(!sure && unread(first.r.facts, p.facts) ? { unread: true as const } : {}) } }
    }
    lines.push(p)
    return { p }
  })
}
/** On the line a second paper is like. */
export const second = (a: Facts, b: Facts, notRead?: boolean): string => (notRead ? `A second paper with the same ${a.number && plainNumber(a.number) === plainNumber(b.number) ? 'number' : 'day'} and sum came too, and ${ONE_UNREAD}. It is not counted.` : a.date === b.date ? 'A second paper with the same day and sum came too. It is not counted.' : 'A second paper with the same number and sum came too, with another day. It is not counted.')
/** Where one paper goes. `known`: the companies known by their site, and whether they were before this month. `around`: the lines of the months around. */
export function place(x: Coming, lines: Line[], known: Sited[], around: Line[] = []): Placed {
  // Its line that counts, where the same paper also has one that does not.
  const it = lines.find((r) => r.mark === x.mark && r.here && !r.rests) ?? lines.find((r) => r.mark === x.mark && r.here)
  if (it) return { end: 'had', by: it }
  const own = lines.filter((r) => r.key === x.key || sameCompany(r, x)).sort((a, b) => Number(b.key === x.key) - Number(a.key === x.key))
  // Where it was mailed from is asked again when the same paper comes back from the folder.
  const back = own.find((r) => r.mark === x.mark)
  const via = x.via ?? back?.via
  const sites = [...known, ...lines.map((r) => ({ name: r.name, site: r.site, before: false }))]
  const address = via === undefined ? undefined : addressDoubt(via, [back?.name ?? x.name, x.name, ...(x.facts.company ? [x.facts.company] : [])], sites)
  // A paper from an address nobody knows proves nothing about one that comes from another, unless it is that very file.
  const compare = (all: Line[]): { r: Line; is: ReturnType<typeof samePaper>; certain: boolean }[] =>
    all
      .filter((r) => r.here && r.facts && !r.rests && (r.mark === x.mark || !(r.strange && r.via !== via)))
      .map((r) => {
        const is = r.mark === x.mark ? 'same' : samePaper(r.facts!, x.facts)
        return { r, is, certain: r.mark === x.mark || (!(address && r.via !== via) && (is === 'same' || (is === 'like' && !unread(r.facts!, x.facts) && isReceiptOf(r.facts!, x.facts)))) }
      })
  // Which of the two was read first says nothing: one of this month from such an address makes room for this one, and is asked about.
  const shaky = (all: Line[]): Line[] => (address ? [] : all.filter((r) => r.here && r.facts && !r.rests && r.strange && r.via !== via && r.mark !== x.mark && /^(same|like)$/.test(samePaper(r.facts, x.facts) ?? '')))
  const near = compare(own)
  // One with the person's word is never taken for another that is here: that one makes room (`arrange`).
  const same = x.word ? undefined : near.find((h) => h.is === 'same' && h.certain)
  if (same) return { end: 'had', by: same.r }
  // That very file is one paper, whoever sent it.
  const theirs = around.filter((r) => r.key === x.key || r.mark === x.mark || sameCompany(r, x))
  // One the person dated into this month makes room for it here.
  const moved = theirs.filter((r) => r.mark === x.mark && r.moved)
  const far = compare(theirs.filter((r) => !moved.includes(r)))
  const alike = [...near, ...far].filter((h) => h.is === 'same' || h.is === 'like')
  const goes = x.word || alike.every((h) => h.certain && !h.r.word && goesFirst(x.facts, h.r.facts!))
  const over = goes ? [...moved, ...alike.filter((h) => h.certain && !h.r.word).map((h) => h.r), ...shaky(own)] : []
  const first = goes ? undefined : (alike.find((h) => h.certain) ?? alike[0])
  const sure = alike.every((h) => h.certain)
  const beside = first && { line: first.r, sure, ...(!sure && !(address && first.r.via !== via) && unread(first.r.facts!, x.facts) ? { unread: true as const } : {}) }
  // The line it had, or one that waits for a paper. A line whose own paper has gone waits for that one, not for another,
  // and one of a company that is known by its address does not take a paper from elsewhere: it is still missing.
  const waits = own.filter((r) => r.state !== 'found' && !(address && r.site !== via))
  const old = back ?? (beside ? undefined : waits.find((r) => r.mark && r.facts && /^(same|like)$/.test(samePaper(r.facts, x.facts) ?? '')) ?? waits.find((r) => !r.mark))
  const apart = !!address && !old && x.site !== via
  const name = old?.name ?? x.name
  const site = old ? old.site || x.site : apart ? '' : x.site
  const doubts = [
    address,
    // Nobody could read it at all: that doubt says it already.
    x.facts.doubts.some((d) => d.of === 'unread') ? undefined : nameDoubt(x.text, x.facts.company, { name, site: site || x.site }, x.from)
  ].filter((d) => !!d)
  return { end: 'filed', over, ...(beside ? { beside } : {}), ...(old ? { old } : {}), key: old?.key ?? (apart ? `${x.key}@${via || 'unknown'}` : x.key), site, doubts, ...(via === undefined ? {} : { via }), ...(address ? { strange: true as const } : {}) }
}
const monthsTo = (month: string, date = month): number => (Number(date.slice(0, 4)) - Number(month.slice(0, 4))) * 12 + Number(date.slice(5, 7)) - Number(month.slice(5, 7))
/** Whether the person can say "This address is theirs": not of one that anybody can have. */
export const ownable = (via: string | undefined): boolean => !!via && !isGoBetween(via)
/** Left out by the person: that line as it was. A paper that came since ends it. Said by an older version, without the paper: it stays. */
export const isOut = (p: { out?: boolean; outFor?: string } | undefined, mark: string | undefined): boolean => !!p?.out && (p.outFor === undefined || p.outFor === (mark ?? ''))
const MINE = new RegExp(`(?<!\\p{L})(your|ihre?|votre|su|tu|uw|je|vostra|tua)\\s+(?:\\p{L}+\\s+)?(?:${NAMED.source})`, 'iu')
/** "Invoice template", and nothing in it: a leaflet, unless it has a number or a sum, or speaks of the person's own invoice. */
export const isAd = (subject: string, text = ''): boolean => {
  const none = (s: string): boolean => !MINE.test(s.replace(/your invoices? to|invoices? you sent/gi, ''))
  return !numbersIn(subject).numbers.length && none(subject) && none(text) && !hasAmount(text)
}
/** A mail with a paper of another month that also speaks of this month's: "Your December invoice is in your account". */
export const alsoSpeaksOf = (month: string, others: string[], text: string): boolean =>
  text.split(/[\n!?]|\.\s/).some((s) => NAMED.test(s) && !DATED_NOT.test(s) && speaksOf(month, s) && !others.some((o) => speaksOf(o, s)))

export const dayWords = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
/** For the chat, the draft: the first three by name. The page and the table have them all. */
export function mailWords(left: OpenMail[]): string {
  const n = left.length
  if (!n) return ''
  const some = [...left].sort((a, b) => a.day.localeCompare(b.day)).slice(0, 3).map((m) => `${m.name}, ${dayWords(m.day)} (${m.why})`)
  return `${n === 1 ? 'One mail' : `${n} mails`} gave no invoice for this month: ${some.join('; ')}${n > 3 ? `; and ${n - 3} more` : ''}.`
}

const TONGUES = ['en', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'pl', 'cs', 'hu', 'sv', 'da', 'nb', 'fi', 'ro', 'hr', 'tr']
/** A mail of the month after that speaks of this one: "Your December invoice is ready", on 2 January. */
export function speaksOf(month: string, text: string): boolean {
  const [y, m] = month.split('-')
  if (new RegExp(`(?<!\\d)(${y}[-./]${m}|0?${Number(m)}[-./]${y})(?!\\d)`).test(text)) return true
  const day = new Date(Date.UTC(Number(y), Number(m) - 1, 15))
  return TONGUES.some((t) => {
    const name = day.toLocaleDateString(t, { month: 'long', timeZone: 'UTC' })
    // "may" and "mars" are words too: those only with a capital.
    return new RegExp(`(?<!\\p{L})${name.length < 5 ? name.charAt(0).toUpperCase() + name.slice(1) : name}(?!\\p{L})`, name.length < 5 ? 'u' : 'iu').test(text)
  })
}
