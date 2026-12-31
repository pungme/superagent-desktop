import { describe, expect, it } from 'vitest'
import { settle } from './invoice-facts'
import { place, type Line } from './invoice-mails'

/** The sum as it counts, 'asks' when the person has to say which, and the day: 'sure' or 'asks'. */
const read = (lines: string, total = 'Total amount 300.00 EUR', mailed = '2026-12-06'): [number | 'asks', string] => {
  const f = settle(`Northwind Ltd\n${lines}\n${total}`, null, mailed)
  const asks = f.doubts.some((d) => d.of === 'amount')
  expect(asks, 'never both a sum and a question about it').toBe(f.amount === undefined)
  if (asks) expect(f.either?.amount).toBe(30000)
  return [asks ? 'asks' : f.amount! / 100, f.dated && !f.doubts.some((d) => d.of === 'date') ? 'sure' : 'asks']
}
const MINUS = ['Total amount -300.00 EUR', 'Total amount € -300.00', 'Total amount (300.00) EUR', 'Total amount 300.00- EUR', 'Gesamtbetrag −300,00 EUR', 'Total -300.00 EUR\nAmount due 0.00 EUR']

describe('money back or money spent (W1)', () => {
  it.each([
    ['T1, T6 credit memo', 'CREDIT MEMO\nCredit memo no. CM-4\nCredit memo date: 2026-12-05\nFor invoice WD-77', 'sure'],
    ['T1, T6 Storno', 'Stornorechnung Nr. 12\nStornodatum: 06.12.2026\nzu Rechnung 11', 'sure'],
    ['the invoice it takes back, below', 'Credit note CN-4\nCredit note date: 2026-12-05\nInvoice 77', 'sure'],
    ['Gutschriftsanzeige', 'Gutschriftsanzeige\nGutschriftsdatum: 05.12.2026', 'sure'],
    ['Bon d’avoir', 'Bon d’avoir n° 4\nDate d’avoir : 15/12/2026', 'sure'],
    ['refund receipt', 'Refund receipt\nReceipt date: 2026-12-05', 'asks'],
    ['Storno zur Rechnung', 'Storno zur Rechnung 77\nDatum: 05.12.2026', 'asks'],
    ['Facture d’annulation', 'Facture d’annulation\nDate de facture : 2026-12-05', 'asks']
  ])('%s is taken off, with and without the printed minus', (_, lines, day) => {
    for (const total of ['Total amount 300.00 EUR', ...MINUS]) expect([total, ...read(lines, total, '2026-12-16')]).toEqual([total, -300, day])
  })
  it('a correction is money back only with its minus', () => {
    for (const l of ['Rechnungskorrektur Nr. 12\nRechnungsdatum: 05.12.2026', 'Corrected invoice 12\nInvoice date: 2026-12-05', 'Facture rectificative\nDate de facture : 2026-12-05']) {
      expect([l, read(l)[0]]).toEqual([l, 'asks'])
      for (const t of MINUS) expect([l, t, read(l, t)[0]]).toEqual([l, t, -300])
    }
  })
  it('an invoice with a minus on its sum is asked about', () => {
    for (const l of ['Invoice 12\nInvoice date: 2026-12-05', 'Rechnung Nr. 12\nRechnungsdatum: 05.12.2026', 'Invoice number: 12\nInvoice date: 2026-12-05']) for (const t of MINUS) expect([l, t, read(l, t)[0]]).toEqual([l, t, 'asks'])
  })
  it('a name in none of the lists is a question, never a guess', () => {
    for (const l of ['Credit advice CA-4\nInvoice date: 2026-12-05', 'Credit advice CA-4\nInvoice 77\nDate: 2026-12-05', 'Adjustment note 4\nInvoice date: 2026-12-05', 'Goodwill settlement 9\nInvoice 77\nInvoice date: 2026-12-05', 'Contra invoice 5\nInvoice date: 2026-12-05', 'Reversal\nInvoice number: 77\nInvoice date: 2026-12-05', 'Minderungsrechnung Nr. 4\nRechnungsdatum: 05.12.2026', 'Rückrechnung\nRechnungsdatum: 05.12.2026', 'Kulanzbeleg 12\nRechnungsdatum: 05.12.2026', 'Wertausgleich\nRechnungsdatum: 05.12.2026', 'Rétrofacturation\nDate de facture : 2026-12-05', 'Régularisation 8\nDate de facture : 2026-12-05', 'Bonifica 3\nData fattura: 2026-12-05', 'Terugbetaling\nFactuurdatum: 2026-12-05', 'Invoice 5\nCredit note\nInvoice date: 2026-12-05', 'Invoice 12\nstorniert\nInvoice date: 2026-12-05'])
      for (const t of ['Total amount 300.00 EUR', MINUS[0]]) expect([l, t, read(l, t)[0]]).toEqual([l, t, 'asks'])
  })
  it('an ordinary invoice that only mentions one stays an invoice', () => {
    for (const l of ['Invoice 12\nInvoice date: 2026-12-05\nThis invoice can be settled with a credit note', 'Rechnung 12\nRechnungsdatum 05.12.2026\nGutschrift aus Vormonat 2,00', 'Rechnung 12\nRechnungsdatum 05.12.2026\nGutschrift\n-2,00 EUR', 'Invoice 12\nInvoice date: 2026-12-05\nCredit notes are issued within 14 days', 'Invoice 12\nInvoice date: 2026-12-05\nDiscount -20.00 EUR', 'Credit card receipt\nReceipt date: 2026-12-05', 'Invoice 12\nFree cancellation until 3 December 2026\nInvoice date: 2026-12-05', 'Max Mustermann\nLindenallee 5\n10115 Berlin\nRechnung Nr. 12\nRechnungsdatum: 05.12.2026'])
      expect([l, ...read(l)]).toEqual([l, 300, 'sure'])
    expect(read('Invoice 12\nInvoice date: 2026-12-05\nLess credit note CN-3 2.00')[0]).toBe(300)
  })
  it('a credit note beside its invoice is no second one, and one that waits for its sign is still the same paper', () => {
    const f = (l: string, t: string): ReturnType<typeof settle> => settle(`Willow Domains\n${l}\n${t}`, null, '2026-12-06')
    const line = (facts: ReturnType<typeof settle>): Line => ({ id: '2026-12:w', key: 'w', name: 'Willow Domains', site: 'w.example', via: 'w.example', state: 'found', mark: 'a', here: true, facts })
    const go = (a: ReturnType<typeof settle>, b: ReturnType<typeof settle>): ReturnType<typeof place> => place({ key: 'w', name: 'Willow Domains', site: 'w.example', via: 'w.example', mark: 'b', from: 'mail', text: 'Willow Domains', facts: { ...b, company: 'Willow Domains' } }, [line(a)], [{ name: 'Willow Domains', site: 'w.example', before: true }])
    expect(go(f('Invoice WD-77\nInvoice date: 2026-12-03', 'Total 300.00 EUR'), f('Credit note\nInvoice number: WD-77\nCredit note date: 2026-12-05', 'Total -200.00 EUR'))).toMatchObject({ end: 'filed', doubts: [] })
    const twice = f('Rechnungskorrektur\nInvoice number: WD-77\nInvoice date: 2026-12-03', 'Total 300.00 EUR')
    expect(twice.either).toEqual({ amount: 30000 })
    expect(go(twice, twice)).toMatchObject({ end: 'filed', beside: {} })
  })
})

describe('the day of a final invoice (W2)', () => {
  const OWN = [
    // T7, as #830 wrote them.
    'Final invoice 90\nMaintenance services\n5 December 2026\nFirst instalment: invoice date 28 November 2026', 'Schlussrechnung Nr. 91\nZahlung per Lastschrift\n05.12.2026\nVorauszahlung: Rechnungsdatum 28.11.2026', 'Facture 92\nPrestation de conseil\n5 décembre 2026\nPremier versement : date de la facture 28 novembre 2026',
    // The 13 of the re-check.
    'Final invoice 90\nMaintenance services\n5 December 2026\nPart invoice, invoice date 28 November 2026', 'Final invoice 90\nPlease pay within 14 days\n5 December 2026\nFirst instalment: invoice date 28 November 2026', 'Schlussrechnung Nr. 90\nLieferadresse Hamburg\n05.12.2026\nTeilbetrag, Rechnungsdatum 28.11.2026', 'Schlussrechnung Nr. 90\nZahlung per Lastschrift\n05.12.2026\nVorauszahlung: Rechnungsdatum 28.11.2026',
    'Rechnung 90\nHamburg, den 05.12.2026\nEnthaltene Anzahlung: Rechnungsdatum 28.11.2026', 'Rechnung 90 Kundenservice Hamburg 05.12.2026\nTeilbetrag Rechnungsdatum 28.11.2026', 'Invoice 90 for services, 5 December 2026\nInstalment invoice date 28 November 2026', 'Invoice 90, delivered and invoiced 5 December 2026\nDeposit: invoice date 28 November 2026', 'Facture de solde\nConditions de paiement 30 jours\n5 décembre 2026\nAcompte, date de la facture 28 novembre 2026', 'Facture n° 90\nPrestation de conseil\n5 décembre 2026\nPremier versement : date de la facture 28 novembre 2026',
    'Invoice 90\nLondon, 5th December 2026\nInstalment invoice date 28 November 2026', 'Rechnung 90\nHamburg, im Dezember 2026\nTeilbetrag Rechnungsdatum 28.11.2026', 'Invoice 90\nInvoiced: 5 Dec 2026\nInstalment invoice date 28 November 2026',
    // Words in none of the lists: before the label, behind it, and beside the other day.
    'Invoice 90\nMilestone two, invoice date 28 November 2026', 'Invoice 90\nInvoice date of the kick-off part 28 November 2026', 'Rechnung 90\nBauabschnitt 1 Rechnungsdatum 28.11.2026', 'Facture 90\nPremière tranche, date de la facture 28 novembre 2026', 'Invoice 90\nInvoice date 28 November 2026\nQuillfeather 5 December 2026', 'Final invoice 90\nInvoice date: 28 November 2026',
    'Invoice 90\nMaintenance services\n5 December 2026\nInvoice date: 28 November 2026', 'Rechnung 90\nZahlung per Lastschrift\n05.12.2026\nRechnungsdatum 28.11.2026'
  ]
  it.each(OWN)('%j is asked about in both months', (l) => {
    const f = settle(`Harbor Hosting\n${l}\nTotal amount 500.00 EUR`, null, '2026-12-06')
    expect(f.dated).toBeUndefined()
    expect(f.date, 'filed in the month it came').toBeUndefined()
    expect(f.doubts.map((d) => d.of)).toEqual(['date'])
    expect(f.maybe).toContain('2026-11')
  })
  it('a line above that is a label still says what the day is', () => {
    for (const l of ['Due date\n5 December 2026', 'Delivery date:\n5 December 2026', 'Paid on\n5 December 2026', 'Fällig am\n05.12.2026', 'Lieferdatum\n05.12.2026']) expect([l, read(`Invoice 90\nInvoice date: 28 November 2026\n${l}`)]).toEqual([l, [300, 'sure']])
  })
  it('a final invoice of its own month is sure', () => expect(read('Final invoice 90\nInvoice date: 5 December 2026')).toEqual([300, 'sure']))
})
