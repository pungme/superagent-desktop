import { describe, expect, it } from 'vitest'
import { settle, type Facts } from './invoice-facts'
import { mayBeOne, place, samePaper, type Line } from './invoice-mails'
import { OURS_BACK, OURS_SPENT, NOT_TO_READER, THEIRS_BACK, THEIRS_BACK_2, THEIRS_SPENT, TO_READER } from './invoice-papers.fixture'

/** Read with a model that names the company and the sum rightly, with one that takes the first line for the company, and with none. */
const readings = (company: string, t: string): Facts[] => {
  const amount = t.match(/\d[\d.,]*[.,]\d{2}(?!\d)/g)!.at(-1)!
  const mailed = /15[./-]12|12\.15/.test(t) ? '2026-12-16' : '2026-12-06'
  return [{ company, amount }, { company: t.split('\n')[0], amount }, null].map((p) => settle(t, p, mailed))
}
const sum = (f: Facts): string => (f.amount === undefined ? 'asks' : f.amount < 0 ? 'taken off' : 'counted')
const lead = (t: string): string => (t.split('\n').find((l) => /^(Alder|Lantern|Nettle|Quarry)/.test(l)) ?? '').replace(/ (Credit note|Druck GmbH)$/, '')

describe('no money-back paper is added without a question (X1)', () => {
  it.each(THEIRS_BACK)('%s', (_, t) => expect(readings(lead(t), t).map(sum)).not.toContain('counted'))
  it.each(OURS_BACK)('%s: %j', (c, t) => expect(readings(c, t).map(sum)).not.toContain('counted'))
  it.each(THEIRS_BACK_2)('%s, %s: %j', (_, c, t) => expect(readings(c, t).map(sum)).not.toContain('counted'))
  // At the foot, under the title and above it.
  const on = (l: string): string[] => ['Birch Tools', ...['Invoice', 'Invoice number: 118', 'Invoice date: 5 December 2026', 'Total amount 300.00 EUR']].flatMap((_, i, all) => ([1, 2, 5].includes(i + 1) ? [[...all.slice(0, i + 1), l, ...all.slice(i + 1)].join('\n')] : []))
  it.each(TO_READER)('a sentence that sends the money to the reader asks (p1): %s', (l) => { for (const t of on(l)) expect([t, readings('Birch Tools', t).map(sum)]).toEqual([t, ['asks', 'asks', 'asks']]) })
  it.each(NOT_TO_READER)('one that does not is no question: %s', (l) => { for (const t of on(l)) expect([t, readings('Birch Tools', t).map(sum)]).toEqual([t, ['counted', 'counted', 'counted']]) })
  it('a company called like such a paper is asked about, never taken off (p4)', () => { for (const c of ['Avoir', 'VOID', 'Refund']) expect([c, readings(c, `${c}\nInvoice\nInvoice number: 13\nInvoice date: 5 December 2026\nTotal amount 300.00 EUR`).map(sum)]).toEqual([c, ['asks', 'asks', 'asks']]) })
  it('a title beside the name, behind "type", or with a page number is clear, and taken off', () => {
    for (const l of ['Alder Cloud Ltd   CREDIT NOTE\nNumber: CN-13\nInvoice number: INV-1001', 'Alder Cloud Ltd\nDocument type: Credit note\nInvoice number: 13', 'Alder Cloud Ltd\nBelegart: Gutschrift', 'Alder Cloud Ltd Stornorechnung', 'Alder Cloud Ltd\nCredit note Page 1 of 1', 'Songworks GmbH Stornorechnung\nAlder Cloud Ltd', 'Alder Cloud Ltd\nS T O R N O R E C H N U N G'])
      expect([l, ...readings('Alder Cloud Ltd', `${l}\nInvoice date: 5 December 2026\nTotal amount 300.00 EUR`).map(sum)]).toEqual([l, 'taken off', 'taken off', 'taken off'])
  })
  it('the title is no part of the company', () => expect(settle('Alder Cloud Ltd CREDIT NOTE\nTotal 3.00 EUR', { company: 'Alder Cloud Ltd CREDIT NOTE' }).company).toBe('Alder Cloud Ltd'))
})

describe('an ordinary paper counts (n1)', () => {
  // Two print more than one total: that is asked about, not the sign.
  it.each(THEIRS_SPENT)('%s: %j', (c, t) => { for (const f of readings(c, t)) { expect(f.either).toBeUndefined(); expect(['counted', ...(/^(Uber|Hofladen)/.test(t) ? ['asks'] : [])]).toContain(sum(f)) } })
  // "Storno Records GmbH" cannot be told from "Gutschrift Lantern GmbH": asked, never guessed.
  it.each(OURS_SPENT.filter(([c]) => !c.startsWith('Storno')))('%s: %j', (c, t) => expect(readings(c, t).map(sum)).toEqual(['counted', 'counted', 'counted']))
  it('under a name nobody knows it says so, without a question', () => {
    const f = settle('Notar Vogt\nKostenrechnung\nRechnungsnummer: 118\nRechnungsdatum: 05.12.2026\nGesamtbetrag 95,00 EUR', null, '2026-12-06')
    expect(f).toMatchObject({ amount: 9500, remark: 'name', doubts: [] })
    expect(settle('Notar Vogt\nRechnung 118\nRechnungsdatum: 05.12.2026\nGesamtbetrag 95,00 EUR', null, '2026-12-06').remark).toBeUndefined()
    expect(settle('Notar Vogt\nKostenrechnung\nRechnungsdatum: 05.12.2026\nGesamtbetrag -95,00 EUR', null, '2026-12-06').either, 'a minus is still asked about').toEqual({ amount: 9500 })
  })
})

const facts = (t: string): Facts => settle(`Alder Cloud Ltd${t}\nTotal amount 300.00 EUR`, { company: 'Alder Cloud Ltd' }, '2026-12-06')
const line = (f: Facts, mark = 'a'): Line => ({ id: '2026-12:a', key: 'a', name: 'Alder Cloud Ltd', site: 'a.example', via: 'a.example', state: 'found', mark, here: true, facts: f })
const put = (f: Facts, on: Line[]): ReturnType<typeof place> => place({ key: 'a', name: 'Alder Cloud Ltd', site: 'a.example', via: 'a.example', mark: 'b', from: 'mail', text: 'Alder Cloud Ltd', facts: f }, on, [{ name: 'Alder Cloud Ltd', site: 'a.example', before: true }])

describe('beside its invoice', () => {
  const invoice = facts(' INVOICE\nInvoice number: INV-1001\nIssue date: 5 December 2026')
  it('neither a credit note nor a paper that may be one takes the place of the invoice, whichever came first (A2)', () => {
    const credit = facts(' CREDIT NOTE\nNumber: CN-13\nIssue date: 5 December 2026\nInvoice number: INV-1001')
    const unclear = facts('\nInvoice\nCancelled\nInvoice number: INV-1001\nIssue date: 5 December 2026')
    expect([invoice.amount, credit.amount, unclear.amount]).toEqual([30000, -30000, undefined])
    for (const [a, b, asks] of [[invoice, credit, 0], [credit, invoice, 0], [invoice, unclear, 1], [unclear, invoice, 1]] as const) {
      const to = put(b, [line(a)])
      expect(to).toMatchObject({ end: 'filed', over: [] })
      expect(to).not.toHaveProperty('beside')
      expect(mayBeOne({ facts: a, home: '2026-12' }, { facts: b, home: '2026-12' })).toBe(!!asks)
    }
  })
  it('a reminder says so under any name, and the invoice counts before it (n3)', () => {
    for (const l of ['Final notice', 'Letzte Zahlungsaufforderung', 'Dunning letter', 'Inkasso', 'Past due notice', '3. Mahnung', 'Payment reminder', 'Second demand letter', 'Dernier avis', 'Aanmaning']) {
      const f = facts(`\n${l}\nInvoice number: INV-1001\nInvoice date: 5 December 2026`)
      expect([l, f.remark, f.amount]).toEqual([l, 'reminder', 30000])
      expect(samePaper(invoice, f), l).toBe('like')
      expect(put(invoice, [line(f)]), l).toMatchObject({ end: 'filed', over: [{ mark: 'a' }] })
      expect(put(f, [line(invoice)]), l).toMatchObject({ end: 'filed', beside: { sure: true } })
    }
    expect(invoice.remark).toBeUndefined()
  })
  it('a credit note of the month it came in is not asked about its day (n2)', () => {
    const l = '\nCredit note CN-13\nDate: 5 December 2026'
    expect(facts(l)).toMatchObject({ date: '2026-12-05', dated: true, doubts: [] })
    expect(settle(`Alder${l}\nTotal amount 300.00 EUR`, null, '2027-01-06').doubts.map((d) => d.of)).toEqual(['date'])
  })
})
