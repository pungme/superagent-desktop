/**
 * What became of each mail about an invoice. Rule: a mail of the month is "no invoice found in it" from the start, and
 * only three things change that: a paper of it was filed, the invoice it speaks of is here by its number, or the person
 * settled it. What is left over is named to the person, and while anything is, no month is called whole. Pure.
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
  /** It brought an invoice of another month: no line of this month stands for it. */
  other?: true
}
/** A line of the page, as far as this needs it. `mail`: the mail its paper stands for, when the paper came another way. */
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
/** It speaks only of what is here: at least one number is, and no other in it looks like an invoice's. */
export function isHere(m: Pick<OpenMail, 'numbers' | 'others'>, here: ReadonlySet<string>): boolean {
  const known = (n: string): boolean => n.length >= 3 && here.has(n)
  const kinds = new Set([...here].map(kind))
  return [...m.numbers, ...m.others].some(known) && m.numbers.every((n) => known(n) || isYear(n)) && m.others.every((n) => known(n) || isYear(n) || !kinds.has(kind(n)))
}

/**
 * The mails nobody has an answer for. `here`: the numbers of the invoices that are filed, per company, also of the
 * months around. `settled`: those the person said something about. A company with nothing here has a line of its own
 * under "Missing", and that line stands for one mail of theirs, never for two.
 */
export function leftOver(mails: OpenMail[], rows: Held[], here: ReadonlyMap<string, ReadonlySet<string>>, settled: ReadonlySet<string>): OpenMail[] {
  const taken = new Set(rows.flatMap((r) => r.mail ?? []))
  const left = mails.filter((m) => !settled.has(m.id) && !taken.has(m.id) && !isHere(m, here.get(m.key) ?? new Set()))
  for (const r of rows) {
    if (r.state === 'found' || r.mail) continue
    const at = left.findIndex((m) => m.key === r.key && !m.other)
    if (at >= 0) left.splice(at, 1)
  }
  return left
}
/** Which open mail a paper that came another way is the invoice of: the one with its number, else the first that names no other. */
export function mailFor(mails: OpenMail[], rows: Held[], key: string, number?: string): string | undefined {
  const taken = new Set(rows.flatMap((r) => r.mail ?? []))
  const open = mails.filter((m) => m.key === key && !m.other && !taken.has(m.id))
  const n = plainNumber(number)
  return (open.find((m) => n && [...m.numbers, ...m.others].includes(n)) ?? open.find((m) => !m.numbers.some((x) => x.length >= 3 && !isYear(x))))?.id
}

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
