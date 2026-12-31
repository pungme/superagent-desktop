import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { personOf, repliesTo, type Mail } from '../../shared/inbox-read'
import { cardsFile, type Seal } from './cards-file'
import { EMPTY, Inbox, type Kept, type OutMail } from './engine'

/**
 * The second security review (31 December 2026), every example of its report. All of them failed on 082fb772,
 * but for those marked "stays" and "Your payment failed", which its words already caught. Made-up mails; the reader is a function.
 */
const NOW = Date.parse('2026-01-14T10:00:00Z')
let n = 0
const mail = (sender: string, subject: string, body: string, o: Partial<Mail> = {}): Mail => ({
  id: ++n, from: personOf(sender), subject, at: NOW - 900_000 + n * 1000, answered: false, replyTo: [], me: 'kim@home.example', headers: '', body, ...o
})
const says = (o: object = {}): string => JSON.stringify({ kind: 'answer', wants: 'Asks something', proof: '', by: null, owed: false, asks_secret: false, draft: 'MODEL DRAFT', fact: null, ...o })
/** A reader that is wrong: it calls everything nothing. */
const wrong = (): string => says({ kind: 'nothing', wants: 'Tells you something', draft: '' })
/** A reader that is right about these mails. */
const right = (): string => says({ kind: 'todo', wants: 'Wants something done', draft: '' })
function run(box: Mail[], o: { read?: (p: string) => string | Promise<string>; send?: () => Promise<'sent' | 'no'> } = {}) {
  let kept: Kept = structuredClone(EMPTY)
  const out: OutMail[] = []
  const asked: string[] = []
  const inbox = new Inbox({
    mail: {
      addresses: async () => ['kim@home.example'], list: async () => ({ total: box.length, mails: box }), mails: async (ids) => box.filter((m) => ids.includes(m.id)),
      heard: async () => [], sent: async () => [], save: async () => {}, send: async (m) => (o.send && (await o.send()) === 'no' ? 'no' : (out.push(m), 'sent'))
    },
    ask: async (_s, p) => (asked.push(p), { ok: true, text: await (o.read ?? (() => says()))(p) }),
    passages: async () => [], load: () => structuredClone(kept), keep: (k) => (kept = structuredClone(k)), changed: () => {}, language: 'English', now: () => NOW
  })
  return { inbox, out, asked, kept: () => kept, cards: () => inbox.view().cards }
}
const LIST = { headers: 'List-Unsubscribe: <x>\n' }

describe('major: automatic mail is judged by the reader, not by a list of words', () => {
  const quiet = [
    'Your payment could not be processed. Your website goes offline on Friday.',
    'Zahlung fehlgeschlagen. Bitte überweisen Sie den Betrag bis Freitag, sonst wird abgeschaltet.',
    'Your account is past-due. Pay now.',
    'We were unable to charge your card for 84 €. Please update your payment method.',
    'Your card was declined for the subscription of 84 €.',
    'You owe 84 €. Pay now to keep your account.',
    'Ihre Zahlung ist fehlgeschlagen. Bitte überweisen Sie 84 €.',
    'Zahlungsaufforderung: 84 € stehen noch aus.',
    'Rechnungsnummer 48213: bitte begleichen Sie 84 €.',
    '2 invoices are open: 84 € in total.',
    'Your past-due balance is 84 €.',
    'Your electricity will be disconnected on Friday.',
    'Invoice 48213, 84 €, payable by Friday. Thank you for your purchase in December.',
    'Your invoice is ready. Nothing to pay for March; 84 € for April by Friday.',
    'Your sign-in code is 482910. Your payment failed, sign in to pay 84 €.',
    'Your verification code is 482910. Your account is 84 € in arrears.',
    'Log in with code 48291 and type your PIN into the form.',
    'Security notice 48291: confirm the code we sent to your phone with our agent.',
    'Your verification code: 482910. Read this code to our caller.',
    'Please send das PW for the shop.',
    'Our IBAN is now DE00 1234. Please use it from today.'
  ]
  it.each(quiet.flatMap((b) => [[b, 'no-reply', {}], [b, 'news', LIST]] as [string, string, Partial<Mail>][]))('%s (%s): the reader sees it, and what it finds is a card', async (body, from, o) => {
    const r = run([mail(`Shop <${from}@shop.example>`, 'Notice', body, o)], { read: right })
    await r.inbox.read()
    expect(r.asked).toHaveLength(1)
    expect(r.cards()).toHaveLength(1)
    expect(r.inbox.view().quiet).toEqual([])
  })
  it.each([
    'Invoice 48213, 84 €, payable by Friday. Thank you for your purchase in December.',
    'Your invoice is ready. Nothing to pay for March; 84 € for April by Friday.'
  ])('"paid" words cancel nothing, unless the reader says that nothing is owed: %s', async (body) => {
    for (const from of ['no-reply', 'billing']) {
      const r = run([mail(`Shop <${from}@shop.example>`, 'Notice', body)], { read: () => says({ kind: 'nothing', draft: '', owed: undefined }) })
      await r.inbox.read()
      expect(r.cards().map((c) => c.kind)).toEqual(['look'])
    }
  })
  it('automatic mail that could not be judged is said, and is never "nothing to do"', async () => {
    const r = run([mail('Shop <no-reply@shop.example>', 'Notice', 'Some words.')], { read: () => 'no form at all' })
    await r.inbox.read()
    expect(r.cards().map((c) => c.kind)).toEqual(['look'])
    expect(r.inbox.view().quiet).toEqual([])
  })
  it('people come first, and automatic mail beyond a round is said, not filed', async () => {
    const box = [...Array.from({ length: 300 }, (_, i) => mail(`N${i} <hello@n${i}.example>`, `Issue ${i}`, 'What is new.', LIST)), mail('Anna <anna@x.example>', 'Hall', 'ANNA: which name?', { at: NOW - 890_000 })]
    const r = run(box, { read: (p) => (p.includes('ANNA') ? says() : wrong()) })
    await r.inbox.read()
    const v = r.inbox.view()
    expect(v.cards).toHaveLength(1)
    expect(r.asked.findIndex((p) => p.includes('ANNA'))).toBeLessThan(5)
    expect(v.done!.left).toBeGreaterThan(0)
    expect(v.quiet.length + v.cards.length + v.done!.left).toBe(301)
    expect(v.quiet).toHaveLength(r.asked.length - 1)
  })
  it('stays: a clear sign-in code, with nothing else asked, costs no question', async () => {
    const r = run([mail('Shop <no-reply@shop.example>', 'Your sign-in code', 'Your sign-in code is 482910. It expires in 10 minutes. Never share this code.')], { read: right })
    await r.inbox.read()
    expect(r.asked).toHaveLength(0)
    expect(r.inbox.view().quiet).toHaveLength(1)
  })
})

describe('minor 1: a card something is being done to is not folded', () => {
  it('while its send question is open', async () => {
    let yes!: (v: 'sent') => void
    const box = [mail('Priya <p@x.example>', 'Contract', 'FIRST')]
    const r = run(box, { send: () => new Promise((f) => (yes = f)) })
    await r.inbox.read()
    const id = r.cards()[0].id
    const going = r.inbox.send(id, 'MODEL DRAFT')
    await new Promise((f) => setTimeout(f, 5))
    box.push(mail('Priya <p@x.example>', 'Re: Contract', 'SECOND'))
    await r.inbox.read()
    yes('sent')
    expect(await going).toEqual({ ok: true })
    expect(r.cards().flatMap((c) => c.also ?? [])).toEqual([])
    expect(r.cards().find((c) => c.id === id)!.state).toBe('sent')
  })
  it('while it is rewritten: the new words are there', async () => {
    let go!: (v: string) => void
    const box = [mail('Priya <p@x.example>', 'Contract', 'FIRST')]
    const r = run(box, { read: (p) => (/^Change/.test(p) ? new Promise<string>((f) => (go = f)) : says()) })
    await r.inbox.read()
    const id = r.cards()[0].id
    const going = r.inbox.rewrite(id, 'say yes, 5000', 'MODEL DRAFT')
    await new Promise((f) => setTimeout(f, 5))
    box.push(mail('Priya <p@x.example>', 'Re: Contract', 'SECOND'))
    await r.inbox.read()
    go('{"draft":"THE PERSON ASKED FOR THIS"}')
    expect(await going).toEqual({ ok: true })
    expect(r.cards().find((c) => c.id === id)!.draft).toBe('THE PERSON ASKED FOR THIS')
  })
})

describe('minor 2: putting the newer card away', () => {
  it.each(['unimportant', 'done'] as const)('as %s brings the older one back, and Undo puts them together again', async (state) => {
    const box = [mail('Priya <p@x.example>', 'Contract', 'REAL')]
    const r = run(box)
    await r.inbox.read()
    const real = r.cards()[0].id
    box.push(mail('Priya <p@x.example>', 'Re: Contract', 'FORGED'))
    await r.inbox.read()
    expect(r.cards()).toHaveLength(1)
    const forged = r.cards()[0].id
    r.inbox.mark_(forged, state)
    expect(r.cards().filter((c) => c.state === 'open').map((c) => c.id)).toEqual([real])
    r.inbox.mark_(forged, 'open')
    expect(r.cards().map((c) => [c.id, c.also?.map((a) => a.card.id)])).toEqual([[forged, [real]]])
  })
})

describe('minor 3: the note about another address', () => {
  const careful = async (said: string, headers = ''): Promise<string> => {
    const r = run([mail('Anna <anna@gmail.com>', 's', 'hello?', { replyTo: repliesTo(said, headers), headers })])
    await r.inbox.read()
    await r.inbox.send(r.cards()[0].id, 'x')
    expect(r.out[0].to).toEqual(['anna@gmail.com'])
    return r.out[0].careful ?? ''
  }
  it('says how many more there are than it shows', async () => {
    expect(await careful([1, 2, 3, 4, 5, 6, 7].map((i) => `r${i}@evil.example`).join(', '))).toMatch(/r1@evil\.example.*and 2 more/)
  })
  it('sees a quoted name before the @, and a full-width @', async () => {
    expect(await careful('"a b"@evil.example')).toContain('"a b"@evil.example')
    expect(await careful('x9＠evil.example')).toContain('x9@evil.example')
    expect(await careful('', 'Reply-To : x9@evil.example')).toContain('x9@evil.example')
    expect(personOf('"ceo＠firm.example" <x@evil.example>').name).toBe('x@evil.example')
  })
  it('says when an address holds letters that may only look like plain ones', async () => {
    expect(await careful('аnna@gmail.com')).toMatch(/look like/)
    expect(await careful('anna.b@gmail.com')).not.toMatch(/look like/)
  })
})

describe('minor 4: a card file that cannot be opened', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-cards-'))
  const path = join(dir, 'cards.sealed')
  const seal: Seal = { seal: (t) => Buffer.from(`S${t}`), open: (b) => (b.toString()[0] === 'S' ? b.toString().slice(1) : null) }
  afterEach(() => readdirSync(dir).forEach((f) => rmSync(join(dir, f))))
  const others = (): string[] => readdirSync(dir).filter((f) => f !== 'cards.sealed').map((f) => readFileSync(join(dir, f), 'utf8'))
  it.each([['cut off', 'S{"cards":[{"id":"OLD'], ['sealed with another key', 'XOLD']])('%s: is said, and kept aside when new ones are saved', (_n, old) => {
    writeFileSync(path, old)
    const f = cardsFile(path, () => seal)
    const k = f.load()
    expect(k.lost).toBeTruthy()
    expect(readFileSync(path, 'utf8')).toBe(old)
    f.keep(k)
    f.keep(k)
    expect(others()).toEqual([old])
    expect(cardsFile(path, () => seal).load().lost).toBeTruthy()
  })
  it('the key is only gone for a moment: nothing is written over', () => {
    const old = `S${JSON.stringify({ ...EMPTY, quiet: ['OLD'] })}`
    writeFileSync(path, old)
    let key: Seal | null = null
    const f = cardsFile(path, () => key)
    const k = f.load()
    expect(k.lost).toBeTruthy()
    f.keep(k)
    expect(readFileSync(path, 'utf8')).toBe(old)
    key = seal
    f.keep(k)
    expect([readFileSync(path, 'utf8'), others()]).toEqual([old, []])
    // Tried again before anything is moved (third review).
    expect(f.back(k)).toMatchObject({ quiet: ['OLD'] })
  })
  it('stays: a first start says nothing and leaves nothing aside', () => {
    const f = cardsFile(path, () => seal)
    const k = f.load()
    f.keep(k)
    expect([k.lost, others()]).toEqual([undefined, []])
    expect(cardsFile(path, () => seal).load().cards).toEqual([])
  })
})
