import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The person's page of "Get my invoices" (catalog/invoices.html): its own functions, on lists a test holds. Nothing is drawn. */
export interface Row { id: string; month: string; name?: string; state?: string; paper?: string; date?: string; number?: string; amount?: number | ''; either?: number; said?: string; mine?: string[]; seen?: string[]; beside?: string; besidePaper?: string; both?: string; two?: string[]; out?: boolean; outFor?: string; note?: string; file?: string; [k: string]: unknown }
export interface Question { of: string; say: string; by?: string; yes?: () => void }
export interface Page {
  odds(x: Row): Question[]
  restsOn(x: Row): Row | undefined
  isOut(x?: Row): boolean
  doubtful(x: Row): boolean
  says(x: Row): void
  checked(x: Row, of: string): void
  sameOne(x: Row): void
  countToo(x: Row): void
  leaveOut(x: Row, on?: boolean): void
  whyBeside(x: Row, o: Row): string
  /** "This address is theirs". */
  theirs(x: Row, on?: boolean): void
  askedIn(month: string): string[]
  /** "I checked it", beside a question. */
  yes(x: Row, d: Question): void
  /** What the last message offers to take back. */
  undo(): void
}
const between = (s: string, from: string, to: string): string => s.slice(s.indexOf(from), s.indexOf(to))
export function pageOf(lists: Record<string, unknown[]>, html = 'invoices.html'): Page {
  const read = (n: string): string => readFileSync(join(__dirname, '../../catalog', n), 'utf8')
  const text = read(html)
  const lines = (s: string, names: string[]): string => names.map((n) => s.split('\n').find((l) => l.startsWith(`const ${n} = `))!).join('\n')
  const body = [lines(read('shared.js'), ['pad', 'iso', 'dayOf']), between(read('shared.js'), 'const isDay = ', '\n/**').split('\n')[0], lines(text, ['monthDay', 'monthName', 'shortDay']), between(text, '/** The person’s word is about', '/** Its sum is known, but not whether').trim() || between(text, "/** The person's word is about", '/** Its sum is known, but not whether')].join('\n')
  return new Function('DB', `let last = () => {}
    const save = () => {}, redraw = () => {}, toast = (_, f) => { last = f }, superagent = { data: { set: () => {}, get: (_, or) => or } }
    ${body}
    const yes = (x, d) => { if (d.yes) return d.yes(); checked(x, typeof askKey === 'function' ? askKey(d) : d.of); if (typeof alsoRests === 'function' && d.say.startsWith('A second paper')) alsoRests(x) }
    const why = typeof whyBeside === 'function' ? whyBeside : (x, o) => (x.note || '') + (isOut(o) ? ' You left that one out.' : '')
    return { odds, restsOn, isOut, doubtful, says, checked, sameOne, countToo, leaveOut, theirs, whyBeside: why, askedIn: typeof askedIn === 'function' ? askedIn : () => [], yes, undo: () => { last(); last = () => {} } }`)(lists) as Page
}
