import { describe, expect, it } from 'vitest'
import { settle } from './invoice-facts'

/** Mailed on 6 December unless said. 'sure' is its own day without a question; else the doubt. */
const read = (lines: string, mailed: string | undefined = '2026-12-06'): string => {
  const f = settle(`Northwind\n${lines}\nTotal amount 5.00 EUR`, null, mailed)
  const d = f.doubts.find((x) => x.of === 'date')
  return f.dated && !d ? `sure ${f.date}` : `${f.date ?? 'no day'}: ${d?.say}`
}
const V = '28 November 2026'

describe('a labelled day is certain only when nothing on the paper speaks against it (V1)', () => {
  it.each([
    ['credit note, original date', 'Credit note\nInvoice number: WD-9\nOriginal invoice date 28 November 2026\nBerlin, 5 December 2026', 'the invoice this one takes back'],
    ['Gutschrift, the number on the line', 'Gutschrift\nRechnung 77, Rechnungsdatum 28.11.2026\nBerlin, 05.12.2026', 'the invoice this one takes back'],
    ['Storno', 'Stornorechnung\nzu Rechnung 77\nRechnungsdatum: 28.11.2026\nBerlin, 05.12.2026', 'the invoice this one takes back'],
    ['Storno zu Rechnung … vom', 'Storno zu Rechnung 77 vom 28.11.2026\nRechnungsdatum 28.11.2026', 'the invoice this one takes back'],
    ['Avoir', 'Avoir\nDate de la facture : 28/11/2026\nParis, le 05/12/2026', 'the invoice this one takes back'],
    ['Facture d’avoir', "Facture d'avoir n° 12\nDate de la facture : 28 novembre 2026", 'the invoice this one takes back'],
    ['final invoice', 'Final invoice 90\nLess invoice 76, invoice date 28 November 2026\nLondon, 5 December 2026', 'another invoice it names'],
    ['the same, nothing else on it', 'Final invoice 90\nLess invoice 76, invoice date 28 November 2026', 'another invoice it names'],
    ['Schlussrechnung', 'Schlussrechnung Nr. 90\nabzgl. Rechnung 76, Rechnungsdatum 28.11.2026\nHamburg, den 05.12.2026', 'another invoice it names'],
    ['facture finale', 'Facture finale n° 90\nmoins facture 76, date de la facture 28/11/2026\nParis, le 05/12/2026', 'another invoice it names'],
    ['another number on the line, no word for it', 'Invoice 90\nInvoice 76, invoice date 28 November 2026', 'another invoice it names'],
    ['another number on the line above', 'Invoice 90\nInvoice 76\nInvoice date 28 November 2026', 'another invoice it names'],
    ['original, on no credit note', 'Invoice 90\nOriginal invoice date: 2026-11-28', 'another invoice it names'],
    ['Anzahlung (the rest of U3)', 'Schlussrechnung Nr. 90\nAnzahlung\nRechnung 76 vom 28.11.2026\nLeistungsdatum 05.12.2026', 'another invoice it names'],
    ['Bereits bezahlt laut', 'Schlussrechnung Nr. 90\nBereits bezahlt laut\nRechnung 76 vom 28.11.2026\nLeistungsdatum 05.12.2026', 'another invoice it names'],
    ['reminder', 'Payment reminder\nInvoice date: 2026-11-28\nDate: 2026-12-05', 'the invoice this one reminds of'],
    ['reminder with the number', 'Payment reminder\nInvoice 77, invoice date: 28 November 2026\nBerlin, 5 December 2026', 'the invoice this one reminds of'],
    ['Mahnung', '1. Mahnung\nRechnungsdatum: 28.11.2026', 'the invoice this one reminds of'],
    ['Zahlungserinnerung', 'Zahlungserinnerung\nRechnung 77\nRechnungsdatum 28.11.2026\nBerlin, 05.12.2026', 'the invoice this one reminds of'],
    ['rappel', 'Rappel de paiement\nDate de la facture : 28/11/2026', 'the invoice this one reminds of']
  ])('%s', (_, lines, what) => {
    const say = `${V} may be the day of ${what}. Check the day.`
    expect(read(lines)).toBe(`no day: ${say}`)
    // Kept by the person in a folder, nobody knows when it came: the day is shown, and asked about.
    expect(read(lines, '')).toBe(`2026-11-28: ${say}`)
    expect(settle(`X\n${lines}\nTotal 5.00 EUR`, null, '2026-12-06').maybe).toContain('2026-11')
  })
  it('another day in a later month could be its own', () => {
    for (const [label, bare] of [['Invoice date: 28 November 2026', 'London, 5 December 2026'], ['Rechnungsdatum: 28.11.2026', 'Hamburg, den 05.12.2026'], ['Date de la facture : 28/11/2026', 'Paris, le 05/12/2026'], ['Rechnung Nr. 5 vom 28.11.2026', 'Hamburg, den 05.12.2026'], ['Invoice date: 2026-11-28', 'Date: 2026-12-05'], ['Invoice date: 2026-11-28', '2026-12-05']]) {
      expect([label, read(`${label}\n${bare}`)]).toEqual([label, `no day: ${V} and 5 December 2026 could both be its day. Check the day.`])
      expect(settle(`X\n${bare}\n${label}`, null, '2026-12-06').maybe).toEqual(['2026-11', '2026-12'])
    }
    expect(read('Credit note\nDate of issue: 5 December 2026\nInvoice date: 28 November 2026')).toBe(`no day: 5 December 2026 and ${V} could both be its day. Check the day.`)
  })
  it('a credit note’s own date is its own', () => {
    for (const l of ['Credit note\nCredit note date: 2026-12-05\nOriginal invoice date: 2026-11-28', 'Gutschrift\nGutschriftsdatum: 05.12.2026\nRechnungsdatum: 28.11.2026', "Avoir\nDate de l'avoir : 05/12/2026\nDate de la facture : 28/11/2026", 'Rechnungsdatum: 28.11.2026\nStorno\nStornodatum 05.12.2026'])
      expect([l, read(l)]).toEqual([l, 'sure 2026-12-05'])
  })
  it('in the month it came, the day is shown with the doubt', () => {
    expect(read('Credit note\nInvoice date 2026-12-02')).toBe('2026-12-02: 2 December 2026 may be the day of the invoice this one takes back. Check the day.')
    expect(read('Final invoice 90\nInvoice date 2026-12-05\nLess invoice 76, invoice date 2026-11-28')).toBe('2026-12-05: 5 December 2026 may be the day of another invoice it names. Check the day.')
  })
})

/** Ordinary papers: a service period, a due date, a next charge or a payment in another month is no reason to ask. */
const ORDINARY = [
  'Invoice number NW-1\nInvoice date: 2026-12-03\nDue date: 2027-01-02',
  'Invoice number NW-1 Invoice date 3 December 2026 Due date 2 January 2027',
  'Invoice\nInvoice number 7F3A-0012\nDate of issue December 3, 2026\nDate due January 2, 2027\n$24.00 USD due January 2, 2027',
  'Invoice NW-1\nInvoice date: 2026-12-03\nService period: 2026-12-01 - 2026-12-31',
  'Invoice NW-1\nInvoice date: 3 December 2026\nPeriod 1 January 2027 to 31 January 2027',
  'Invoice NW-1\nDate of issue 3 December 2026\nPro plan\nDec 3, 2026 – Jan 3, 2027',
  'Invoice NW-1\nInvoice date: 3 December 2026\nSubscription from 3 December 2026 until 3 January 2027',
  'Invoice NW-1\nInvoice date\n3 December 2026\nDue date\n2 January 2027',
  'Invoice NW-1\nInvoice date: 3 December 2026\nNext billing date: 3 January 2027',
  'Invoice NW-1\nInvoice date: 3 December 2026\nYour plan renews on 3 January 2027',
  'Invoice NW-1\nInvoice date: 28 November 2026\nDate paid: 1 December 2026',
  'Invoice NW-1\nInvoice date: 28 November 2026\nPaid on 1 December 2026',
  'Invoice NW-1\nInvoice date: 28 November 2026\nDelivery date: 2 December 2026',
  'Invoice NW-1\nInvoice date: 28 November 2026\nWe will charge your card on 1 December 2026',
  'Invoice NW-1\nInvoice date: 28 November 2026\nArrival 4 December 2026\nDeparture 6 December 2026',
  'Invoice NW-1\nOrder date: 2026-11-20\nInvoice date: 2026-12-03\nPage 1 of 1',
  'Invoice 1 of 2\nInvoice number: NW-1\nInvoice date: 2026-12-03',
  'Invoice NW-1\nInvoice date: 2026-12-03\nLess discount 10%\nAmount already paid 0.00 EUR',
  'Invoice NW-1\nInvoice date: 2026-12-03\nCredit card payment\nLate payment reminder fee: 5.00 EUR',
  'Invoice NW-1\nLondon, 3 December 2026\nInvoice date: 3 December 2026',
  'Musterhost GmbH\nRechnung Nr. R-2026-1188\nRechnungsdatum: 05.12.2026\nLeistungszeitraum 01.12.2026 - 31.12.2026\nZahlbar bis 04.01.2027',
  'Rechnung Nr. 5 vom 05.12.2026\nLieferdatum 01.12.2026',
  'Rechnung RE-5 vom 05.12.2026\nLeistungszeitraum 01.11.2026 - 30.11.2026',
  'Rechnung Nr. 5 vom 5. Dezember 2026\nZahlungserinnerungen kosten 5 EUR',
  'Rechnung 5\nRechnungsdatum 28.11.2026\nFällig am 05.12.2026',
  'Rechnung 5\nRechnungsdatum 28.11.2026\nBitte überweisen Sie bis zum 05.12.2026',
  'Rechnung 5\nRechnungsdatum 28.11.2026\nDer Betrag wird am 02.12.2026 abgebucht\nAbbuchung am 02.12.2026',
  'Rechnung 5\nRechnungsdatum 28.11.2026\nVersanddatum: 01.12.2026',
  'Rechnung 5\nRechnungsdatum 05.12.2026\nabzgl. 10% Rabatt\nZahlbar abzgl. 2% Skonto bis 15.12.2026',
  'Rechnungsnummer 5\nKundennummer 77\nRechnungsdatum 05.12.2026\nMonatsbeitrag Dezember 2026',
  'Rechnung 5\nDatum: 05.12.2026\nVertrag seit 01.02.2024',
  'Hamburg, den 05.12.2026\nRechnung Nr. 5\nRechnungsdatum: 05.12.2026',
  'Facture n° 12\nDate de la facture : 28/11/2026\nDate d’échéance : 05/12/2026',
  'Facture n° 12\nDate de facture : 05/12/2026\nPériode du 01/12/2026 au 31/12/2026',
  'Facture n° 12\nDate de la facture : 28 novembre 2026\nPayé le 1 décembre 2026',
  'Facture n° 12\nDate de la facture : 28 novembre 2026\nLivraison le 2 décembre 2026',
  'Facture n° 12\nDate : 05/12/2026\nMerci d’avoir choisi nos services\nPrélèvement le 20/12/2026',
  'Factura 12\nFecha de factura: 28/11/2026\nVencimiento 05/12/2026',
  'Fattura 12\nData fattura: 28/11/2026\nScadenza 05/12/2026',
  'Factuur 12\nFactuurdatum: 28-11-2026\nVervaldatum: 05-12-2026'
]
it('ordinary papers stay certain', () => {
  for (const mailed of ['2026-12-06', '']) {
    const asked = ORDINARY.filter((l) => !read(l, mailed).startsWith('sure'))
    console.log(`${mailed ? 'by mail' : 'saved by hand'}: ${asked.length} of ${ORDINARY.length} ordinary papers are asked about`)
    expect(asked.map((l) => [l, read(l, mailed)])).toEqual([])
  }
})

/**
 * Written after the rule was finished: 7 of these 20 were asked about. Five for a later day of autopay, a stay, an event,
 * an appointment or printing, whose words the rule knows since. The two left have no label it knows, as before the rule.
 */
const FRESH = [
  'Tax invoice\nInvoice No. 88121\nIssued: 27 November 2026\nStatement period 27 Oct 2026 - 26 Nov 2026\nAutopay scheduled for 4 December 2026',
  'Invoice #4471\nInvoice date Nov 30, 2026\nTerms: Net 30\nDue Dec 30, 2026\nCheck-in Dec 3, 2026\nCheck-out Dec 5, 2026',
  'INVOICE\nInvoice no: 2026/118\nInvoice date: 30/11/2026\nWorkshop held on 24/11/2026\nPayable by 14/12/2026',
  'Invoice INV-90\nInvoice date: 29 November 2026\nYour next invoice will be issued on 29 December 2026',
  'Invoice INV-90\nInvoice date: 30 November 2026\nTicket valid until 5 December 2026\nTravel date 2 December 2026',
  'Invoice INV-90\nInvoice date: 30 November 2026\nPrinted 1 December 2026',
  'Invoice INV-90\nInvoice date: 1 December 2026\nUsage 1 November 2026 to 30 November 2026\nPrices change from 1 January 2027',
  'Invoice INV-90\nInvoice date: 30 November 2026\nThe event takes place on 4 December 2026',
  'Rechnung\nRechnungsnummer 2026-0077\nRechnungsdatum 30.11.2026\nAbrechnungszeitraum November 2026\nLastschrift zum 03.12.2026',
  'Rechnung 2026-0077\nRechnungsdatum 30.11.2026\nIhr Tarif ändert sich ab dem 01.12.2026',
  'Rechnung 2026-0077\nRechnungsdatum 30.11.2026\nLieferung voraussichtlich am 04.12.2026',
  'Rechnung 2026-0077\nRechnungsdatum 30.11.2026\nVertragsbeginn 01.12.2026\nMindestlaufzeit 24 Monate',
  'Rechnung 2026-0077\nBerlin, 30.11.2026\nLeistungsdatum 27.11.2026\nZahlungsziel 14.12.2026',
  'Rechnung 2026-0077\nRechnungsdatum 30.11.2026\nGültig bis 05.12.2026\nBestellt am 26.11.2026',
  'Rechnung 2026-0077\nRechnungsdatum 01.12.2026\nVerbrauch vom 01.11.2026 bis 30.11.2026\nNächste Rechnung am 01.01.2027',
  'Facture n° F-310\nDate de facture : 30/11/2026\nAbonnement du 01/12/2026 au 31/12/2026\nÀ régler avant le 15/12/2026',
  'Facture n° F-310\nFacture émise le 30 novembre 2026\nProchaine facture le 30 décembre 2026',
  'Facture n° F-310\nDate de facture : 30/11/2026\nExpédié le 02/12/2026',
  'Facture n° F-310\nDate de facture : 30/11/2026\nVotre rendez-vous du 3 décembre 2026',
  'Receipt\nInvoice number 7F3A-0013\nReceipt number 2201-9\nDate paid December 1, 2026\nInvoice date November 30, 2026'
]
it('new ordinary papers: only those whose own day has no label are asked about', () => {
  const asked = FRESH.filter((l) => !read(l, '2026-12-02').startsWith('sure'))
  expect(asked.map((l) => read(l, '2026-12-02'))).toEqual(['no day: Its date could not be read.', 'no day: Its date could not be read.'])
})
