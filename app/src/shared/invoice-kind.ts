/**
 * What a paper calls itself, read from its title: the one answer behind the sign of its sum and the trust in its day.
 * It is certain only of names it knows; any other name is 'unknown' and becomes a question, never a guess. So a word
 * missing below costs the person one press, not a wrong sum. Pure.
 */
export type PaperKind =
  /** An invoice or a receipt. */
  | 'plain'
  /** The last of several: it names the ones before it, with their days. */
  | 'final'
  /** Money back: a credit note, a cancellation, a refund. */
  | 'back'
  /** Corrects or replaces an invoice: with a printed minus it is money back, without one it can be either. */
  | 'corrects'
  /** About an invoice that was sent before. */
  | 'reminds'
  | 'unknown'

/** "Nr. 12", "no. CM-4", "n° FR9", "#7", "2026-044". */
const NO = String.raw`(?:(?:no|nr|number|nummer|numéro|núm|num|id|n)?\s*[.:#°º]*\s*(?=[\w/.-]*\d)[A-Z0-9][\w/.-]*)`
/** "Invoice number: 77" is a label, and may be another one's: only "Invoice 77" and "Invoice no. 77" are titles. */
const NO_TITLE = String.raw`(?:(?:no|nr|n)?\s*[.#°º]*\s*(?=[\w/.-]*\d)[A-Z0-9][\w/.-]*)`
const INVOICE = String.raw`(?:e-?invoice|invoice|rechnung|facture|factura|fatura|fattura|factuur|faktura|faktúra|számla|lasku|račun|arve|rēķins|sąskaita)`
const RECEIPT = String.raw`(?:receipt|quittung|beleg|kassenbon|zahlungsbeleg|zahlungsbestätigung|reçu|recibo|ricevuta|kvitto|kvittering|kwitancja|betaalbewijs)`
/** What may stand before the name and change nothing. An unknown one makes the name unknown: "Adjustment invoice". */
const ORDINARY = String.raw`(?:your|our|the|ihre?|votre|su|tu|uw|je|vostra|tax|vat|gst|sales|commercial|monthly|annual|yearly|hotel|service|payment|official|original|digital|electronic|online|customer|copy of|new|credit card|card)`
const SORTS = String.raw`(?:monats|jahres|quartals|mobilfunk|telefon|festnetz|internet|handy|strom|gas|wasser|energie|hotel|einzel|sammel|online|kunden|e-?|honorar|dienstleistungs|service|liefer|waren|miet|abo|beitrags|verbrauchs|original|steuer|barverkaufs|reparatur|werkstatt|arzt|tank|proforma-?|teil|abschlags?|anzahlungs|zwischen)`
const PLAIN = String.raw`(?:(?:${ORDINARY}\s+){0,2}(?:${SORTS}?${INVOICE}|${RECEIPT})(?:\s*(?:/|-|&|and|und|et)\s*(?:${INVOICE}|${RECEIPT}))?)`
const FINAL = String.raw`(?:(?:final|closing|last)\s+(?:invoice|bill)|(?:schluss|end)-?(?:rechnung|abrechnung)|facture\s+(?:de\s+solde|finale|définitive|de\s+clôture)|factura\s+final|fattura\s+(?:a\s+)?saldo|(?:slot|eind)factuur|végszámla)`
const BACK = String.raw`(?:(?:${ORDINARY}\s+){0,2}(?:credit\s+(?:note|memo|memorandum|invoice)|creditnote|(?:storno|gutschrifts)-?rechnung|storno|stornierung|storniert|gutschrift(?:sanzeige|sbeleg)?|cancel(?:l?ed|lation)?\s+invoice|invoice\s+cancel(?:l?ed|lation)|void|refund(?:\s+(?:receipt|invoice|note|confirmation))?|(?:facture\s+d['’]|bon\s+d['’])?avoir|note\s+de\s+crédit|facture\s+d['’]annulation|nota\s+di\s+credito|nota\s+de\s+(?:crédito|abono)|creditnota|creditfactuur|kreditnota|kreditfaktura))`
const CORRECTS = String.raw`(?:(?:rechnungs|beleg)korrektur|korrektur-?(?:rechnung|beleg)|(?:korrigierte|berichtigte)\s+rechnung|rechnungsberichtigung|(?:correct(?:ed|ion|ive)|revised|amended|replacement|adjusted)\s+invoice|invoice\s+correction|facture\s+(?:rectificative|corrigée|corrective)|factura\s+rectificativa|fattura\s+rettificativa)`
const REMINDS = /^\W*(?:[\p{L}\d]+\W+){0,2}?(?:\p{L}*mahnung|\p{L}*erinnerung|reminder(?! fee)|overdue|rappel|relance|mise en demeure|recordatorio|sollecito)(?!\p{L})/iu
/** Whole lines only: the name, its number, the invoice it is about, a day. A sentence that mentions one is no title. */
const ABOUT = String.raw`(?:\W*(?:zur?|zu|für|for|to|of|on|sur|à|de\s+la|relating\s+to|concernant)?\s*(?:your\s+|ihrer?\s+|votre\s+)?${INVOICE}\s*${NO}?)`
const DAY = String.raw`(?:\W*(?:vom|of|dated|du|from)?\s*(?:\p{L}{3,10}\.?\s+)?\d{1,4}(?:st|nd|rd|th|er)?[./ -]+(?:\p{L}{2,10}|\d{1,2})[.,/ -]+\d{1,4})`
const whole = (name: string): RegExp => new RegExp(String.raw`^\W*${name}(?!\p{L})(?:\s*${NO})?${ABOUT}?${DAY}?\W*$`, 'iu')
const IS: [PaperKind, RegExp][] = [['corrects', whole(CORRECTS)], ['back', whole(BACK)], ['final', whole(FINAL)], ['plain', new RegExp(String.raw`^\W*${PLAIN}(?!\p{L})(?:\s*${NO_TITLE})?${DAY}?\W*$`, 'iu')]]
/** "Invoice number: 77", "Rechnungsdatum": it speaks of an invoice, maybe of another one, and is no title. */
const LABEL = new RegExp(String.raw`^\W*(?:${ORDINARY}\s+){0,2}(?:${INVOICE}s?|${RECEIPT}|date|datum)[\s-]*(?:(?:no|nr|number|nummer|numéro|núm|n|date|datum|id|issue|total|amount|from|for|to|von|für|an|de|du|pour|by)(?!\p{L})|[^\p{L}]*\d|\W*[:#])|^\W*(?:date|datum|data|fecha)(?!\p{L})`, 'iu')
/** A name of one of these on a line that is no title of ours: "Adjustment invoice", "Minderungsrechnung 4". */
const NAMES_ONE = new RegExp(String.raw`(?:${INVOICE}|${RECEIPT})(?!\p{L})`, 'iu')
/** Ways to speak of money that comes back. They never decide: a heading with one is asked about. */
const HINTS = /credit(?!\W?cards?\b)|kredit|gutsch|storn|refund|erstatt|retour|return|revers|avoir|rembours|annul|rectif|korre|berichtig|correct|cancel|void|abono|adjust|rebate|vergüt/i
/** "Kundennummer 77", "Order ID MK1": a label and its value. */
const VALUE = /(?:nummer|number|(?<!\p{L})id|\p{L}-?nr|№)[\s.:#]*(?=[\w/.-]*\d)[\w/.-]+\W*$/iu
const words = (l: string): number => l.match(/\p{L}+/gu)?.length ?? 0

export interface Named {
  kind: PaperKind
  /** No line is its title: only labels say what it is. */
  weak?: true
}
/**
 * `lines`: the paper's. `money`, `days`: whether a line has a sum, a day. `company`: whose it is, as far as it is known.
 * The first title counts. Before it, or before the first label where there is none, a heading nobody knows is a question.
 */
export function nameOf(lines: string[], money: (l: string) => boolean, days: (l: string) => boolean, company = ''): Named {
  const top = lines.slice(0, 25)
  // "Gutschrift", and its sum in the next line: a row of the table.
  const isRow = (i: number): boolean => money(top[i]) || (/^[\W\d]*(?:[A-Z]{3})?$/.test(top[i + 1] ?? 'x') && money(top[i + 1] ?? ''))
  const heading = (l: string, i: number): boolean => i > 0 && !days(l) && !/[:@]|www\.|^\W*\d{4,6}\s+\p{L}/iu.test(l) && words(l) > 0 && words(l) < 6 && !(company && l.toLowerCase().includes(company.toLowerCase()))
  const strange = (l: string, i: number, weak: boolean): boolean => {
    if (!heading(l, i) || (LABEL.test(l) && !HINTS.test(l)) || (VALUE.test(l) && !HINTS.test(l))) return false
    if (HINTS.test(l) || NAMES_ONE.test(l)) return true
    // "Adjustment note 4": a name and a number, not a street before its town.
    return weak || (/^\W*\p{L}[\p{L}\s'’-]*\s+(?:(?:no|nr|n)?[.:#°º]*\s*)(?=[\w/.-]*\d)[\w/.-]+\W*$/iu.test(l) && !/^\W*[\p{L}-]*\d{4,6}|^\W*\d{4,6}\s/u.test(top[i + 1] ?? '') && !/stra(?:ß|ss)e|str\.|street|\broad\b|avenue|\brue\b|weg |platz |allee|\blane\b/iu.test(l))
  }
  let odd = false
  for (const [i, l] of top.entries()) {
    if (REMINDS.test(l) && i < 12 && !money(l)) return { kind: 'reminds' }
    const kind = isRow(i) ? undefined : IS.find(([, re]) => re.test(l))?.[0]
    if (kind) {
      if (kind !== 'plain') return { kind }
      if (odd) return { kind: 'unknown' }
      // An invoice that calls itself something else further down is not clear either.
      const next = top.slice(i + 1).some((x, n) => !isRow(i + 1 + n) && IS.slice(0, 2).some(([, re]) => re.test(x)))
      return { kind: next ? 'unknown' : top.some((x) => IS[2][1].test(x)) ? 'final' : 'plain' }
    }
    odd ||= strange(l, i, false)
  }
  const at = top.findIndex((l) => LABEL.test(l) || NAMES_ONE.test(l))
  // Below its first label only a name of such a paper is one, not "Monthly fee December 2026".
  const named = top.some((l, i) => (HINTS.test(l) || NAMES_ONE.test(l)) && strange(l, i, false) && !isRow(i))
  if (named || at < 0 || top.slice(0, at).some((l, i) => strange(l, i, true))) return { kind: 'unknown', weak: true }
  return { kind: 'plain', weak: true }
}
