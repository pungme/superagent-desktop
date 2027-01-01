/**
 * What a paper calls itself, read from its title: the one answer behind the sign of its sum and the trust in its day.
 * It is certain only of names it knows. Before a paper is called anything but money back, every line of it is looked at
 * for money that comes back (`speaksOfBack`): a hit that is no clear title is a question about the sum. Only a name
 * nobody knows on a paper without such a word counts as money spent, with a note. Pure.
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
/** Phrases with such a word in them that say nothing of this paper's sum. */
const NOT_BACK = /kreditor\p{L}*|(?:prepaid|api|usage) credits?(?!\p{L}| note)|credits? (?:top-?up|purchase\p{L}*)|(?:subscription|membership|plan|abo\p{L}*|mitgliedschaft|vertrag) (?:was|has been|is|wurde|ist) (?:cancell?ed|storniert)|(?:merci d['’]|après |pour )avoir(?!\p{L})|credit\W?(?:cards?|terms?|limits?|periods?|insurance|agreement|checks?|rating|unions?|facilit\p{L}*|control|institut\p{L}*|days|transfers?|suisse)(?!\p{L})|kredit(?:karte\p{L}*|institut\p{L}*|limit|rahmen|bank|versicherung)|cartes? de crédit|tarjetas? de crédito|cart[ae] di credito|crédit agricole|non-?refundable|refundable|erstattungsfähig\p{L}*|\p{L}*(?:storno|stornierungs?|rückgabe|widerrufs?|cancellation|refund|return|retouren)[ -]?(?:schein|bedingungen|versicherung|gebühr(?:en)?|frist(?:en)?|recht|frei|fees?|charges?|policy|policies|polic|insurance|terms|deadline|period|flights?|trips?|tickets?|journeys?|address|adresse|labels?|etikett)(?!\p{L})|(?:free|flexible|kostenlose|gratis)\s+(?:cancellation|stornierung|returns?)|stornierbar|revers\p{L}*\W?charge\p{L}*|guthaben\W?(?:karte|aufladung|aufladen|aufgeladen)/giu
/** Said of money that comes back, wherever on a paper it stands. */
const STRONG = /refund|repa(?:id|yment)|reimburs|charge-?back|money back|(?<!ac)credited|credit\s+(?:note|memo|advice|balance|due|amount|total|invoice)|(?<!\p{L})(?:your|in|total) credit(?!s)|in your favou?r|cancel(?:l?ed|s)(?!\p{L})|reversal|reversed|erstatt|gutschr|gutgeschr|gutzuschr|guthaben|storn|zu ihren gunsten|rück(?:zahl|abwickl|erstatt|buch|vergüt|rechn|überweis|last)|zurück(?:gezahlt|erstattet|überwiesen)|rembours|(?<!\p{L}|après )avoir(?!\p{L})|en votre faveur|trop[- ]perçu|overpa(?:id|yment)|überzahl|zu ?viel (?:ge|be)zahlt|(?<!\p{L})cr note|negative invoice|minus-?rechnung|rimbors|note? di credito|reembols|devoluci|nota de (?:crédito|abono)|terugbeta|terugstort|creditnota|creditfactu|restitu|zwrot|kreditnota|kreditfakt|återbetal|tilbagebet|hyvity|jóváír|visszatér|sztorn/iu
/** Can say it too, and much else: only a short line on the top of a paper is asked about for one of these. */
const WEAK = /(?<!ac)credit|crédit|(?<!ak)kredit|gutsch(?!ein)|retour|(?<!\p{L})return|revers|annul|rectif|korrektur(?!les)|korrigier|berichtig|(?<!\p{L})correct|cancel|(?<!\p{L})void|abono|adjust|anpassung|rebate|vergüt|pay-?out|(?<!vor)auszahl|self-?bill|bonus|bonifi|minderung|reduction|nachlass|goodwill|kulanz|ausgleich|régulari|regulari|rétrofact|contra(?!c?t)|terug/iu
const hints = (l: string): boolean => STRONG.test(l) || WEAK.test(l)
/** A row of these is about the money of this paper when it is all of it. */
const PAID_BACK = /refunded|repaid|reimbursed|credited|erstattet|gutgeschr|zurückgezahlt|remboursé|rimborsat|reembolsad|terugbetaald/iu
/** Only what would happen, or what holds for everybody. */
const COULD = /(?<!\p{L})(?:if|when|once|unless|may|can|could|cannot|would|in case|im falle|kostenlos|kostenfrei|free of charge|nach agb|wenn|falls|sofern|kann|können|könnte|bei|si|peut|peuvent|puede|può|kan)(?!\p{L})/iu
const RULES = /(?<!\p{L})(?:within|innerhalb|binnen|see|siehe|visit|contact|request|please|bitte|how to|not|non|never|without|ohne|nicht|keine?r?|any|anytime|eligible|subject to|until|up to|bis|möglich|terms|agb|policy|sous|pas|aucune?|no(?!\p{L}|[\s.:]*\d))(?!\p{L})|www\.|https?:|\.\p{L}{2,}\/|^\W*(?:all\s+)?(?:refunds|returns|cancellations|overpayments|überzahlungen|credits|credit notes|stornierungen|rückgaben|retouren|erstattungen|gutschriften|remboursements)(?!\p{L})/iu
/** Said before what happened, it did not happen yet. "May take 5 days" behind it changes nothing. */
const IF = /(?<!\p{L})(?:if|when|once|unless|in case|im falle|wenn|falls|sofern|bei|si|en cas)(?!\p{L})/iu
/** It happened, or it is said that the money goes to who reads it: whatever else the line says. */
const HAPPENED = /(?<!\p{L})(?:have|has|been|was|were|haben|hat|wurden?|avons|a été)(?!\p{L}).{0,60}(?:refunded|repaid|reimbursed|credited|cancell?ed|reversed|erstattet|gutgeschr|storniert|zurück(?:gezahlt|erstattet|überwiesen|gebucht)|remboursée?|annulée?)|(?:refund|credit note|erstattung|gutschrift|remboursement)(?!s|en).{0,20}(?:is on its way|has been|was|wurde|a été|processed|issued)/iu
const TO_YOU = new RegExp([
  String.raw`(?<!\p{L})we(?:['’]ll| will| have| are)?\s(?:\p{L}+\s){0,3}?(?:pay|paid|paying|transfer\p{L}*|return\p{L}*|wir(?:e|ed|ing)|sen[dt]\p{L}*)\s.{0,40}(?:to you(?!\p{L})|(?:to|into) your (?:\p{L}+ )?(?:account|card)|back)`,
  String.raw`(?:returned|goes back|go back|going back|paid (?:back|out)|transferred|(?<!welcome )back|refund\p{L}*) (?:to|into|on) your (?:\p{L}+ ){0,2}(?:account|card|payment method)`,
  String.raw`(?<!\p{L})you(?:['’]ll| will)?\s(?:get|receive)\s.{0,40}(?<!\p{L})back(?!\p{L})|your money (?:is|will|may|goes)`,
  String.raw`(?:wir überweisen|überweisen wir|wir zahlen|zahlen wir|überwiesen wir)(?!\p{L}).{0,60}(?:ihnen|ihr\p{L}* (?:\p{L}+)?konto|aus|zurück)(?!\p{L})|(?:ihnen|ihr\p{L}* (?:\p{L}+)?konto).{0,40}(?:überweisen wir|zahlen wir|überwiesen)(?!\p{L})|(?:auf|an) ihr (?:\p{L}+)?konto (?:überwiesen|ausgezahlt|zurück)`,
  String.raw`schreiben wir.{0,60}\sgut(?!\p{L})|wir schreiben.{0,60}\sgut(?!\p{L})|(?:erhalten|bekommen)(?!\p{L}).{0,60}zurück(?!\p{L})`,
  String.raw`nous vous (?:virons|versons|verserons|remboursons|rembourserons|rendons|restituons)`,
  // A promise with a day is a promise: "You will be refunded within 10 days".
  String.raw`(?<!\p{L})you(?:['’]ll| will) (?:be|get|receive)(?!\p{L}).{0,30}(?:refund|reimburs|repaid|credited)|vous (?:serez|avez été) .{0,20}(?:rembours|crédit)|sie (?:werden|bekommen|erhalten)(?!\p{L}).{0,40}(?:erstattet|erstattung|gutgeschrieben)`
].join('|'), 'iu')
/** What is sent has to be money: "We have sent your receipt to your account" says nothing of this sum. */
const OF_MONEY = /(?<!\p{L})(?:amount|sum|money|balance|difference|payments?|full|pay(?! for)|paid(?! for)|refund\p{L}*|reimburs\p{L}*|repaid|credited|deposit|\p{L}*(?:betrag|summe|geld|guthaben|differenz|zahlung|kaution)|überw\p{L}*|überwiesen|(?:er|zurück)stattet|erstattung|gutgeschrieben|gut|somme|montant|argent|différence|virement|virons|vers(?:er)?ons|rembours\p{L}*|crédit\p{L}*|caution)(?!\p{L})|[€$£]|\d[.,]\d{2}(?!\d)|\d\s?(?:eur|euros?|usd|dollars?|gbp|pounds?|chf|franken|francs?)(?!\p{L})|(?<!\p{L})(?:eur|usd|gbp|chf)\s?\d/iu
/** A deposit that is given back some day is no money of this paper. One that was given back is. */
const DEPOSIT_LATER = /(?:deposit|kaution|pfand|caution|dépôt de garantie).{0,80}(?<!\p{L})(?:when|after|once|if|at the end|nach(?! abzug)|sobald|wenn|bei|après|lorsque|quand|à la fin)(?!\p{L})|(?<!\p{L})(?:when|after|once|if|nach(?! abzug)|sobald|wenn|après|quand).{0,80}(?:deposit|kaution|pfand|caution|dépôt de garantie)/iu
/** What a company is in law: the last word of its name. */
const LEGAL = String.raw`(?:gmbh(?:\s*&\s*co\.?\s*kg)?|ug|ag|kg|ohg|e\.?\s?k|e\.?\s?v|ltd|limited|llc|llp|inc|corp|plc|pty|s\.?a\.?r\.?l|sas|s\.?a|s\.?r\.?l|s\.?p\.?a|s\.?l|b\.?v|n\.?v|a\.?b|a\.?s|oy|kft|zrt|d\.?o\.?o)`
const AFTER_LEGAL = new RegExp(String.raw`^(.*(?<!\p{L})${LEGAL}\.?)\s+(?!(?:&|und|and)(?!\p{L}))(\p{L}.*)$`, 'iu')
const ENDS_LEGAL = new RegExp(String.raw`(?<!\p{L})${LEGAL}\.?$`, 'iu')
/** "Belegart: Gutschrift", "Document type: Credit note": what stands behind it is the title. */
const KIND_IS = /^\W*(?:\p{L}+\s+)?(?:\p{L}*(?:type|art|typ|kind)|title|titel|nature|bezeichnung|tipo|soort)(?:\s+(?:of|de|du|des|di)\s+(?:\p{L}+\s+)?\p{L}+)?\s*[:=]\s*/iu
/** Any other name of a letter that asks for an invoice again: said on its line, so that nobody takes it for the invoice. */
const DUNS = /^\W*(?:(?:your|ihre|\d\.?|first|second|third|final|last|letzte|erste|zweite|dritte)\W+)*(?:(?:final|last|past[- ]due|late payment|outstanding|collection|default|demand)\s+(?:\p{L}+\s+)?(?:notice|letter|demand|request)|dunning|\p{L}*zahlungsaufforderung|inkasso|(?:debt\s+)?collections?(?!\p{L})|dernier avis|último aviso|aanmaning|upomínka|upomnienie|wezwanie|fizetési felszólítás|betalningspåminnelse)/iu
const ANY_BACK = new RegExp(String.raw`(?<!\p{L})${BACK}(?!\p{L})`, 'iu')
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whose it is, without the title that stands beside the name: "Alder Cloud Ltd CREDIT NOTE". */
export function issuerOnly(company: string): string {
  const m = AFTER_LEGAL.exec(company)
  return m && IS.some(([, re]) => re.test(m[2])) ? m[1] : company
}
/** A line as it is looked at: without the name of the company, a page number, the word "type", and with "S T O R N O" as one word. */
function bareOf(l: string, company: string): string {
  let x = l.replace(/(?<!\p{L})(?:\p{L} ){3,}\p{L}(?!\p{L})/gu, (m) => m.replace(/ /g, ''))
  // A reader may take "Reversal" for the company: a name with such a word is one only with what it is in law behind it.
  if (company && (!hints(company.replace(NOT_BACK, ' ')) || (ENDS_LEGAL.test(company) && !ANY_BACK.test(company)))) x = x.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])${esc(company)}(?![\p{L}\p{N}])`, 'giu'), ' ')
  x = x.replace(KIND_IS, '').replace(/\W+(?:page|seite)\s*\d+(?:\s*(?:of|von|\/)\s*\d+)?\W*$/iu, '').replace(/\s(?:date|datum)\s*:\s*(?=\d)/iu, ' ').trim()
  const m = AFTER_LEGAL.exec(x)
  if (m && IS.some(([, re]) => re.test(m[2]))) return m[2]
  // "Storno Records GmbH" alone on a line is a company.
  return ENDS_LEGAL.test(x) && !ANY_BACK.test(x) ? '' : x
}

export interface Sums {
  /** The sums on a line, in cents. */
  of: (l: string) => { cents: number; minus: boolean }[]
  /** What the paper comes to, without a sign. */
  total?: number
}
/**
 * The one test for money that comes back: does any line of the paper speak of it? Every line is looked at, the first,
 * the company's and those with a colon too. No hit are a row of the table that is not the whole sum or takes something
 * off, a balance of 0.00, and what only could happen ("Refunds within 14 days").
 */
function speaksOfBack(lines: string[], sums: Sums): boolean {
  const end = sums.total === undefined ? -1 : lines.findLastIndex((l) => sums.of(l).some((a) => a.cents === sums.total))
  return lines.some((raw, i) => {
    const l = raw.replace(NOT_BACK, ' ').trim()
    const strong = STRONG.test(l)
    const next = lines[i + 1] ?? ''
    const prev = lines[i - 1] ?? ''
    // A sentence over two lines is read as one, and two on one line as two.
    const joined = (x: string): string => `${/^\p{Ll}/u.test(x) && !/[.:!?]$/.test(prev) ? prev : ''} ${x} ${/^\p{Ll}/u.test(next) && !/[.:!?]$/.test(x) ? next : ''}`.trim()
    const parts = (x: string): string[] => joined(x).split(/(?<=\p{L}{2}[.!?])(?<!(?<!\p{L})(?:nr|no|str|inv|tel|ca)\.)\s+(?=\P{N})/iu)
    const said = (re: RegExp, x: string): boolean => { const m = re.exec(x); return !!m && !IF.test(x.slice(0, m.index + m[0].length)) && !/^\W*(?:overpayments|überzahlungen|refunds|gutschriften|erstattungen)(?!\p{L})/iu.test(x) }
    const all = sums.of(l)
    if (!(all.length && all.every((a) => !a.cents)) && (parts(raw).some((x) => OF_MONEY.test(x) && !DEPOSIT_LATER.test(x) && said(TO_YOU, x)) || (!all.length && parts(l).some((x) => said(HAPPENED, x))))) return true
    if (!strong && !WEAK.test(l)) return false
    const row = all.length ? all : /^[\W\d]*(?:[A-Z]{3})?$/.test(next) ? sums.of(next) : []
    if (row.length) {
      if (!strong || row.every((a) => !a.cents) || /applied|used|^\W*(?:less|minus|abzgl|abzüglich|moins)(?!\p{L})/iu.test(l)) return false
      return row.some((a) => a.cents === sums.total) || (PAID_BACK.test(l) && !COULD.test(l))
    }
    // Each sentence for itself: "If you have questions, write to us." says nothing of the one behind it.
    const each = parts(l)
    return each.some((whole) => {
      const x = each.length > 1 ? whole : l
      const strong = STRONG.test(x)
      if ((!strong && !WEAK.test(x)) || COULD.test(whole) || /^\W*(?:less|minus|abzgl|abzüglich|moins)(?!\p{L})/iu.test(x)) return false
      if (strong) return ANY_BACK.test(x) && !/^\W*(?:credit notes|refunds)(?!\p{L})/iu.test(x) ? !/^\W*refund\s+(?:policy|terms)/iu.test(x) && (words(x) < 6 || !RULES.test(whole) || /credit\s+(?:note|memo)(?!s)|gutschrift(?!en)|storno/iu.test(x)) : !RULES.test(whole)
      return i < 25 && (end < 0 || i < end) && words(x) < 6 && !/\.$/.test(x) && !RULES.test(whole)
    })
  })
}
/** "Kundennummer 77", "Order ID MK1": a label and its value. */
const VALUE = /(?:nummer|number|(?<!\p{L})id|\p{L}-?nr|№)[\s.:#]*(?=[\w/.-]*\d)[\w/.-]+\W*$/iu
const words = (l: string): number => l.match(/\p{L}+/gu)?.length ?? 0

export interface Named {
  kind: PaperKind
  /** No line is its title: only labels say what it is. */
  weak?: true
  /** It speaks of money that comes back, and does not clearly call itself so: the sum may be either. */
  back?: true
  /** A letter that asks for an invoice again, under any name. */
  asksAgain?: true
}
/**
 * `lines`: the paper's. `days`: whether a line has a day. `company`: whose it is, as far as it is known.
 * Its title says what it is; whatever that is, it is money spent only when nothing on it speaks of money back.
 */
export function nameOf(lines: string[], sums: Sums, days: (l: string) => boolean, company = ''): Named {
  const bare = lines.map((l) => bareOf(l, company))
  // The company's own line stays what it was, unless its title stands beside it.
  let is = titleOf(lines.map((l, i) => (IS.some(([, re]) => re.test(bare[i])) ? bare[i] : l)), (l) => sums.of(l).length > 0, days, company)
  // A company may be called "Avoir" or "VOID": the word is then no title, but it may be one all the same.
  const name = lines[0]?.toLowerCase() ?? ''
  const isName = is.kind === 'back' && /^[\p{L} ]+$/u.test(name) && (company.toLowerCase() === name || lines.slice(1, 25).some((l) => IS[3][1].test(l) && !IS[1][1].test(l))) && IS[1][1].test(name) && !bare.slice(1).some((l) => IS[1][1].test(l))
  if (isName) is = { kind: 'unknown' }
  const asksAgain = is.kind === 'reminds' || bare.slice(0, 12).some((l) => DUNS.test(l) && !sums.of(l).length)
  const back = isName || (is.kind !== 'back' && is.kind !== 'corrects' && speaksOfBack(bare, sums))
  return { ...is, ...(back ? { back } : {}), ...(asksAgain ? { asksAgain } : {}) }
}
/** The first title counts. Before it, or before the first label where there is none, a heading nobody knows makes it unknown. */
function titleOf(lines: string[], money: (l: string) => boolean, days: (l: string) => boolean, company: string): Named {
  const top = lines.slice(0, 25)
  // "Gutschrift", and its sum in the next line: a row of the table.
  const isRow = (i: number): boolean => money(top[i]) || (/^[\W\d]*(?:[A-Z]{3})?$/.test(top[i + 1] ?? 'x') && money(top[i + 1] ?? ''))
  const heading = (l: string, i: number): boolean => i > 0 && !days(l) && !/[:@]|www\.|^\W*\d{4,6}\s+\p{L}/iu.test(l) && words(l) > 0 && words(l) < 6 && !(company && l.toLowerCase().includes(company.toLowerCase()))
  const strange = (l: string, i: number, weak: boolean): boolean => {
    if (!heading(l, i) || (LABEL.test(l) && !hints(l)) || (VALUE.test(l) && !hints(l))) return false
    if (hints(l) || NAMES_ONE.test(l)) return true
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
  const named = top.some((l, i) => (hints(l) || NAMES_ONE.test(l)) && strange(l, i, false) && !isRow(i))
  if (named || at < 0 || top.slice(0, at).some((l, i) => strange(l, i, true))) return { kind: 'unknown', weak: true }
  return { kind: 'plain', weak: true }
}
