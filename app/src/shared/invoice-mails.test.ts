import { describe, expect, it } from 'vitest'
import { goesFirst, isAd, isHere, leftOver, mailFor, mailWords, quietWords, samePaper, speaksOf, spokenOf, type OpenMail } from './invoice-mails'

const mail = (id: string, text = '', o: Partial<OpenMail> = {}): OpenMail => ({ id, key: 'northwind', name: 'Northwind', site: 'northwind.example', day: '2026-12-12', subject: text, why: 'no invoice found in it', ...spokenOf(text, ''), ...o })
const here = (...n: string[]): Map<string, Set<string>> => new Map([['northwind', new Set(n)]])
const found = { key: 'northwind', state: 'found' }
const missing = { key: 'northwind', state: 'missing' }
const ids = (m: OpenMail[]): string[] => m.map((x) => x.id)

describe('what is left over (rule A)', () => {
  it('a mail counts as here only by the number of an invoice that is', () => {
    const yes = ['Reminder: invoice NW-2291', 'Invoice no. NW-2291 of 5 December 2026', 'Rechnung NW-2291 über 24,00 EUR', 'NW-2291 is due']
    for (const t of yes) expect([t, isHere(spokenOf(t, ''), new Set(['nw2291']))]).toEqual([t, true])
    const no = ['Your invoice is ready', 'Invoice NW-2300 is ready', 'Invoice NW-2291 is paid. Your next one is NW-2300', 'Invoice NW-2291 and invoice 77', '', 'Invoice NW-2291 paid, your new invoice is attached', 'NW-2291 bezahlt, Ihre neue Rechnung', 'NW-2291 maksettu, uusi lasku']
    for (const t of no) expect([t, isHere(spokenOf(t, ''), new Set(['nw2291']))]).toEqual([t, false])
    // Only a subject says what a mail is about, a file nobody read settles nothing, and neither do words nobody here knows.
    expect(isHere(spokenOf('Your account', 'Thank you for paying invoice NW-2291'), new Set(['nw2291']))).toBe(false)
    expect(isHere({ ...spokenOf('Reminder: invoice NW-2291', ''), unread: true }, new Set(['nw2291']))).toBe(false)
    expect(isHere(spokenOf('NW-2291', 'Takk fyrir viðskiptin, reikningurinn þinn bíður eftir þér núna'), new Set(['nw2291']))).toBe(false)
    // A number of two digits is also a day.
    expect(isHere(spokenOf('Your invoice of 17 December', ''), new Set(['17']))).toBe(false)
    expect(isHere(spokenOf('Invoice 8812, phone 030 555 1234, year 2026', ''), new Set(['8812']))).toBe(false)
    expect(isHere(spokenOf(`NW-2291 ${Array.from({ length: 400 }, (_, i) => `x${i}`).join(' ')}`, ''), new Set(['nw2291']))).toBe(false)
  })
  it('a line stands for the one mail it was made for, never for a second or a later one (R4)', () => {
    const two = [mail('a'), mail('b')]
    expect(ids(leftOver(two, [{ ...missing, mail: 'a' }], new Map(), new Set()))).toEqual(['b'])
    expect(ids(leftOver(two, [missing], new Map(), new Set()))).toEqual(['a', 'b'])
    expect(ids(leftOver(two, [found], here('nw1'), new Set()))).toEqual(['a', 'b'])
    expect(ids(leftOver([mail('c', '', { quiet: 'Belongs to November 2026' }), ...two], [], new Map(), new Set()))).toEqual(['a', 'b'])
    // One of the next month: named while the company has nothing here, else said in the quiet line.
    const late = mail('l', '', { late: 'Came in January 2027 and names no month' })
    expect([ids(leftOver([late], [], new Map(), new Set())), ids(leftOver([late], [found], new Map(), new Set())), ids(leftOver([{ ...late, unread: true }], [found], new Map(), new Set()))]).toEqual([['l'], [], ['l']])
  })
  it('what the person settled, or a paper that came for it, is that mail and no other', () => {
    const two = [mail('a'), mail('b')]
    expect(ids(leftOver(two, [found], here(), new Set(['a'])))).toEqual(['b'])
    expect(ids(leftOver(two, [found, { ...found, mail: 'b' }], here(), new Set()))).toEqual(['a'])
    // Its file is gone again: its own line says so, it takes no second mail with it.
    expect(ids(leftOver(two, [{ ...missing, mail: 'b' }], here(), new Set()))).toEqual(['a'])
  })
  it('a paper that came another way answers the mail with its number, never one that names another', () => {
    const box = [mail('a', 'Invoice NW-7 is ready'), mail('b', 'Invoice NW-8 is ready'), mail('c')]
    expect(mailFor(box, [found], 'northwind', 'NW-8')).toBe('b')
    expect(mailFor(box, [found], 'northwind', 'NW-999')).toBe('c')
    expect(mailFor([mail('a', 'Invoice NW-71 is ready'), mail('b', 'Invoice NW-81 is ready')], [found], 'northwind', 'NW-999')).toBeUndefined()
    expect(mailFor(box, [found, { ...found, mail: 'b' }], 'northwind', 'NW-8')).toBe('c')
    expect(mailFor(box, [found], 'other')).toBeUndefined()
  })
  it('a number beside a thank-you may be the last one: a paper with it does not answer that mail (R1)', () => {
    const thanks = mail('t', '', { ...spokenOf('Your new invoice', 'Thank you for paying invoice NW-1'), unread: true })
    expect(mailFor([thanks], [found], 'northwind', 'NW-1')).toBeUndefined()
    expect(mailFor([mail('n', '', spokenOf('Your new invoice', 'Invoice number NW-2'))], [found], 'northwind', 'NW-2')).toBe('n')
  })
  it('a leaflet, and what is none', () => {
    for (const t of ['Invoice template for you', 'How to write an invoice', 'Send your invoice to clients faster']) expect([t, isAd(t)]).toEqual([t, true])
    for (const t of ['Your invoice and a special offer', 'Ihre neue Rechnung und ein Angebot', 'Invoice 7731 and our newsletter']) expect([t, isAd(t)]).toEqual([t, false])
  })
  it('says them, and knows a mail of January about December', () => {
    expect(mailWords([])).toBe('')
    expect(mailWords([mail('a')])).toBe('One mail gave no invoice for this month: Northwind, 12 December (no invoice found in it).')
    for (const t of ['Your December invoice', 'Rechnung Dezember', 'Invoice 2026-12', 'Factura de diciembre', 'Lasku 12/2026']) expect([t, speaksOf('2026-12', t)]).toEqual([t, true])
    for (const t of ['Your January invoice', 'Invoice 2026-11', 'Your invoice']) expect([t, speaksOf('2026-12', t)]).toEqual([t, false])
    expect(speaksOf('2026-05', 'You may pay the invoice')).toBe(false)
  })
})

it('a quiet line has every name, on as many lines as it takes (t5)', () => {
  const all = Array.from({ length: 60 }, (_, i) => mail(`m${i}`, '', { name: `Company number ${i}`, quiet: 'Read as advertising' }))
  const lines = quietWords(all)
  expect(lines.length).toBeGreaterThan(1)
  expect(Math.max(...lines.map((l) => l.length))).toBeLessThan(390)
  for (const m of all) expect(lines.some((l) => l.split(/[:,] /).includes(m.name))).toBe(true)
})
it('of an invoice and its receipt the invoice counts, whichever is asked first', () => {
  const bill = { number: '7', date: '2026-11-20', dated: true as const, amount: 2400, cur: 'EUR', tax: 400, doubts: [] }
  const paid = { number: '7', date: '2026-12-05', receipt: true as const, amount: 2400, cur: 'EUR', doubts: [] }
  expect([samePaper(bill, paid), samePaper(paid, bill), goesFirst(bill, paid), goesFirst(paid, bill)]).toEqual(['like', 'like', true, false])
  // A receipt from before the invoice is not its receipt.
  expect([samePaper(bill, { ...paid, number: 'R1' }), samePaper(bill, { ...paid, number: 'R1', date: '2026-11-02' })]).toEqual(['maybe', null])
})
