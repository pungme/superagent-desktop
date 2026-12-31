import { describe, expect, it } from 'vitest'
import { isHere, leftOver, mailFor, mailWords, numbersIn, speaksOf, type OpenMail } from './invoice-mails'

const mail = (id: string, text = '', o: Partial<OpenMail> = {}): OpenMail => ({ id, key: 'northwind', name: 'Northwind', site: 'northwind.example', day: '2026-12-12', subject: text, why: 'no invoice found in it', ...numbersIn(text), ...o })
const here = (...n: string[]): Map<string, Set<string>> => new Map([['northwind', new Set(n)]])
const found = { key: 'northwind', state: 'found' }
const missing = { key: 'northwind', state: 'missing' }
const ids = (m: OpenMail[]): string[] => m.map((x) => x.id)

describe('what is left over (rule A)', () => {
  it('a mail counts as here only by the number of an invoice that is', () => {
    const yes = ['Reminder: invoice NW-2291', 'Invoice no. NW-2291 of 5 December 2026', 'Rechnung NW-2291 über 24,00 EUR', 'NW-2291 is due']
    for (const t of yes) expect([t, isHere(numbersIn(t), new Set(['nw2291']))]).toEqual([t, true])
    const no = ['Your invoice is ready', 'Invoice NW-2300 is ready', 'Invoice NW-2291 is paid. Your next one is NW-2300', 'Invoice NW-2291 and invoice 77', '']
    for (const t of no) expect([t, isHere(numbersIn(t), new Set(['nw2291']))]).toEqual([t, false])
    // A number of two digits is also a day.
    expect(isHere(numbersIn('Your invoice of 17 December'), new Set(['17']))).toBe(false)
    expect(isHere(numbersIn('Invoice 8812, phone 030 555 1234, year 2026'), new Set(['8812']))).toBe(false)
    expect(isHere(numbersIn(`NW-2291 ${Array.from({ length: 400 }, (_, i) => `x${i}`).join(' ')}`), new Set(['nw2291']))).toBe(false)
  })
  it('a missing line stands for one mail, never for two; one that is found for none', () => {
    const two = [mail('a'), mail('b')]
    expect(ids(leftOver(two, [missing], new Map(), new Set()))).toEqual(['b'])
    expect(ids(leftOver(two, [found], here('nw1'), new Set()))).toEqual(['a', 'b'])
    expect(ids(leftOver([mail('c', '', { other: true }), ...two], [missing], new Map(), new Set()))).toEqual(['c', 'b'])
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
  it('says them, and knows a mail of January about December', () => {
    expect(mailWords([])).toBe('')
    expect(mailWords([mail('a')])).toBe('One mail gave no invoice for this month: Northwind, 12 December (no invoice found in it).')
    for (const t of ['Your December invoice', 'Rechnung Dezember', 'Invoice 2026-12', 'Factura de diciembre', 'Lasku 12/2026']) expect([t, speaksOf('2026-12', t)]).toEqual([t, true])
    for (const t of ['Your January invoice', 'Invoice 2026-11', 'Your invoice']) expect([t, speaksOf('2026-12', t)]).toEqual([t, false])
    expect(speaksOf('2026-05', 'You may pay the invoice')).toBe(false)
  })
})
