import { describe, expect, it } from 'vitest'
import { expected, followRefusal, INVOICES, invoicesToolRefusal, keyOf, mayBill, fitOf, issuerIn, nameDoubt, openRefusal, remember, requestRefusal, saysKeepOut, senderOf, siteOfHost, tally, tallyWords, whose, type Senders } from './invoices'
import { likelyMonth, monthAfter } from './months'

describe('who bills', () => {
  it('is one company however its mails are signed', () => {
    expect(senderOf('"Northwind Billing" <billing@mail.northwind.example>')).toEqual({ name: 'Northwind', host: 'mail.northwind.example', site: 'northwind.example' })
    expect(senderOf('no-reply@shop.co.uk')).toMatchObject({ name: 'Shop', site: 'shop.co.uk' })
    expect(senderOf('nobody')).toBeUndefined()
    expect(siteOfHost('127.0.0.1')).toBe('127.0.0.1')
    expect(keyOf('stripe.com', 'Tiny Tools Ltd')).toBe('~tiny-tools')
    expect(keyOf('northwind.example', 'anything')).toBe('northwind.example')
  })
  it('knows a subject about an invoice, and leaves out what only talks about them', () => {
    for (const s of ['Your invoice from Northwind', 'Ihre Rechnung Nr. 12', 'Votre facture de décembre', 'Receipt for your payment', 'Mobilfunkrechnung Dezember', 'Az Ön számlája']) expect([s, mayBill(s, 'a@b.example')]).toEqual([s, true])
    for (const s of ['How to write an invoice', 'Lunch on Friday?', 'Our newsletter: invoice tips']) expect([s, mayBill(s, 'a@b.example')]).toEqual([s, false])
    expect(mayBill('December 2026', 'billing@northwind.example')).toBe(true)
  })
  it('expects one from who billed in two of the last three months, across the year', () => {
    const all: Senders = {}
    for (const m of ['2025-11', '2025-12']) remember(all, 'a.example', { name: 'A', site: 'a.example' }, m)
    remember(all, 'once.example', { name: 'Once', site: '' }, '2025-12')
    expect(expected(all, '2026-01')).toEqual(['a.example'])
    expect(expected({ 'a.example': { ...all['a.example'], quiet: true } }, '2026-01')).toEqual([])
    expect(monthAfter('2026-01', -1)).toBe('2025-12')
    expect([likelyMonth(new Date(2026, 11, 30)), likelyMonth(new Date(2027, 0, 4))]).toEqual(['2026-12', '2026-12'])
  })
})

describe('what a company’s site may do and where it may lead (R1, R3)', () => {
  const site = 'northwind.example'
  const go = (method: string, type: string, url = 'https://app.northwind.example/x', page = true, from = ''): string | null => requestRefusal({ method, type, url, page, from }, site)
  it('nothing but plain reads leaves the page, whatever a control is called', () => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT', 'post']) for (const t of ['xhr', 'ping', 'subFrame', 'mainFrame', 'other']) expect([m, t, go(m, t)]).toEqual([m, t, 'sends'])
    expect(go('GET', 'webSocket', 'wss://app.northwind.example/')).toBe('sends')
    expect(go('POST', 'xhr', 'https://api.elsewhere.example/pay')).toBe('sends')
    for (const t of ['image', 'xhr', 'script', 'stylesheet']) expect(go('GET', t, 'https://cdn.elsewhere.example/x')).toBeNull()
  })
  it('nor from its workers, which belong to no page; the person’s other pages go on', () => {
    expect(go('POST', 'xhr', 'https://northwind.example/pay', false)).toBe('sends')
    expect(go('POST', 'xhr', 'https://api.elsewhere.example/', false, 'https://northwind.example/sw.js')).toBe('sends')
    expect(go('POST', 'xhr', 'https://mail.example/send', false, 'https://mail.example/sw.js')).toBeNull()
  })
  it('it goes nowhere else: links, redirects and windows are one rule', () => {
    expect(go('GET', 'mainFrame', 'https://billing.northwind.example/invoices')).toBeNull()
    for (const u of ['https://evil.example/', 'https://northwind.example.evil.example/', 'http://northwind.example/', 'https://northwind.example/checkout', 'https://northwind.example/plan?action=cancel']) expect([u, go('GET', 'mainFrame', u)]).toEqual([u, 'leaves'])
  })
  it('follows only an address that is a place for bills and names no act', () => {
    for (const p of ['/billing', '/account/invoices', '/invoices/WD-404.pdf', '/download?invoice=4', '/rechnungen/12']) expect([p, followRefusal(`https://northwind.example${p}`, site)]).toEqual([p, null])
    for (const p of ['/billing/cancel', '/invoices/new', '/invoice/4/pay', '/account/closeAccount', '/billing?do=upgrade', '/account/sign-out', '/account/%63ancel', '/blog', '/f/new']) expect([p, !!followRefusal(`https://northwind.example${p}`, site)]).toEqual([p, true])
    expect(followRefusal('javascript:pay()', site)).toBeTruthy()
  })
  it('a neighbour on a shared host is not the company', () => {
    expect(openRefusal('https://bob.github.io/invoices', ['github.io'])).toMatch(/Not opened/)
  })
  it('the paper has to name the company', () => {
    const fit = (text: string, name: string, s: string, issuer?: string): string | null => fitOf(text, issuer, { name, site: s })
    expect(fit('Invoice 4\nWillow Domains Ltd', 'Willow Domains', '127.0.0.1:4000', 'Willow Domains Ltd')).toBe('theirs')
    expect(fit('Invoice 4\nWillow Domains B.V.\nBill to: X', 'Willow Domains', '127.0.0.1:4000')).toBe('like')
    expect(fit('Invoice 4\nbilling@northwind.example', 'NW Cloud', site)).toBe('named')
    expect(fit('Invoice 4\nSomebody Else AG', 'Willow Domains', 'willow.example')).toBeNull()
  })
  it('opens only the companies’ own sites', () => {
    const s = ['northwind.example', '127.0.0.1:4000', 'amazon.de']
    expect(openRefusal('https://app.northwind.example/billing', s)).toBeNull()
    expect(openRefusal('http://127.0.0.1:4000/', s)).toBeNull()
    for (const u of ['https://evil.example/', 'https://northwind.example.evil.example/', 'http://northwind.example/', 'file:///etc/passwd', 'https://u:p@northwind.example/', 'https://amazon.de/', 'https://northwind.example/checkout', `https://northwind.example/?q=${'a'.repeat(400)}`, 'nonsense']) expect([u, !!openRefusal(u, s)]).toEqual([u, true])
  })
  it('respects a page that keeps programs out', () => {
    expect(saysKeepOut('Automated access to this site is prohibited.')).toBe(true)
    expect(saysKeepOut('We do not allow scraping or bots here')).toBe(true)
    expect(saysKeepOut('Download your invoice. Robots are our business.')).toBe(false)
  })
})

it('its agent has no shell, no mail, no other web and no other file', () => {
  const inApp = (p: string): boolean => p.startsWith('/app/')
  const no = (t: string, i: Record<string, unknown> = {}): boolean => invoicesToolRefusal(t, i, inApp) !== null
  for (const t of ['Bash', 'WebFetch', 'Task', 'Agent', 'mcp__cove-browser__mail_send', 'mcp__cove-browser__browser_navigate', 'mcp__cove-browser__browser_evaluate', 'mcp__cove-browser__run_with_key', 'mcp__cove-browser__computer_click', 'mcp__cove-browser__sign_in', 'mcp__other__anything', 'run_command']) expect([t, no(t)]).toEqual([t, true])
  expect(no('Read', { file_path: '/Users/x/.ssh/id' })).toBe(true)
  expect(no('Glob', { pattern: '/Users/**' })).toBe(true)
  expect(no('Edit', { file_path: '/app/index.html' })).toBe(false)
  expect(no('mcp__cove-browser__apps_hand_in', { put: { invoices: [{ id: 'x', amount: 1 }] } })).toBe(true)
  for (const t of ['mcp__cove-browser__invoices_open', 'ToolSearch', 'TodoWrite']) expect([t, no(t)]).toEqual([t, false])
})

it('a month with something missing is never called complete, and nothing unread is added up', () => {
  const t = tally([{ name: 'A', state: 'found', amount: 10.1, cur: 'EUR' }, { name: 'B', state: 'found', amount: 20.2, cur: 'EUR' }, { name: 'C', state: 'found', doubts: ['x'] }, { name: 'D', state: 'needs' }])
  expect(tallyWords(t, '2026-12')).toBe('December 2026: 3 invoices found, EUR 30.30. 1 missing: D. 1 to check.')
  expect(tallyWords(tally([]), '2026-12')).toBe('No invoices found for December 2026.')
})

it('a month of which something was left out is never told as whole (R6)', () => {
  expect(tallyWords(tally([{ name: 'A', state: 'found', amount: 1, cur: 'EUR' }]), '2026-12', 'One mail could not be read whole.')).toBe('December 2026: 1 invoice found, EUR 1.00. Still open: One mail could not be read whole.')
  expect(tallyWords(tally([{ name: 'A', state: 'found', amount: 1, cur: 'EUR' }]), '2026-12')).toBe('December 2026: 1 invoice found, EUR 1.00. Nothing is open.')
  expect(tallyWords(tally([]), '2026-12', 'Some mails were left out.')).toContain('Still open')
})

it('says before the first start what leaves this Mac, and promises only what is held (R8, R1)', () => {
  const a = INVOICES.agent!
  for (const w of [/words of each invoice go to Claude/, /your own account/, /stay on this Mac/, /To remove it/]) expect(a.start.before).toMatch(w)
  expect(a.reads).toMatch(/go to Claude/)
  expect(JSON.stringify(a)).not.toMatch(/never pays|never changes/i)
})

describe('whose paper a saved file is (N2)', () => {
  const [kestrel, harbor, bill] = [{ name: 'Kestrel Mobile', site: 'kestrel.example' }, { name: 'Harbor', site: 'harbor.example' }, { name: 'Bill', site: 'bill.example' }]
  const paper = (from: string, more = ''): string => `${from}\nInvoice number: 7\nBill to: Example Studio\nTotal amount 96.00 EUR\n${more}`
  it('only the issuer counts: a mention, a part of a word or "Bill to" is not enough', () => {
    expect(whose(paper('Willow Domains', 'Paid with your Kestrel Mobile account'), 'Willow Domains', 'willow.pdf', [kestrel])).toMatchObject({ why: expect.stringContaining('names Kestrel Mobile, but does not say that it is from them') })
    // Also when no model could say who issued it.
    expect(whose(paper('Willow Domains', 'Paid with your Kestrel Mobile account'), undefined, 'willow.pdf', [kestrel])).toHaveProperty('why')
    expect(whose(paper('Harborside Ferries'), 'Harborside Ferries', 'x.pdf', [harbor])).toMatchObject({ why: expect.stringContaining('not from a company that is missing') })
    expect(whose(paper('Willow Domains'), 'Willow Domains', 'x.pdf', [bill])).toHaveProperty('why')
    expect(whose(paper('Example Studio', 'x').replace('Example Studio\n', 'Kestrel Mobile\n'), 'Willow Domains', 'x.pdf', [kestrel])).toHaveProperty('why')
    // The customer is no issuer, also on a line of its own.
    expect(whose('Willow Domains\nInvoice to\nKestrel Mobile\nTotal 5.00 EUR', undefined, 'x.pdf', [kestrel])).toHaveProperty('why')
  })
  it('its own is taken, whatever stands behind the name; nearly its own only with a doubt', () => {
    for (const is of ['Kestrel Mobile', 'KestrelMobile', 'Kestrel Mobile B.V.', 'KESTREL MOBILE GmbH & Co. KG', 'Kestrel']) expect([is, whose(paper(is), is, 'x.pdf', [kestrel, harbor])]).toEqual([is, { row: kestrel, sure: true }])
    expect(whose(paper('Harbor Freight'), 'Harbor Freight', 'x.pdf', [harbor])).toEqual({ row: harbor, sure: false })
    expect(whose(paper('Kestrel Mobile'), undefined, 'x.pdf', [kestrel])).toEqual({ row: kestrel, sure: false })
  })
  it('two that fit: left, until the person says it in the name of the file', () => {
    const two = [{ name: 'Harbor Hosting', site: 'a.example' }, { name: 'Harbor Cloud', site: 'b.example' }]
    expect(whose(paper('Harbor'), 'Harbor', 'x.pdf', two)).toMatchObject({ why: expect.stringContaining('could be from Harbor Hosting or Harbor Cloud') })
    expect(whose(paper('Harbor'), 'Harbor', 'Harbor Cloud december.pdf', two)).toEqual({ row: two[1], sure: false })
    expect(whose(paper('Willow Domains', 'Kestrel Mobile'), 'Willow Domains', 'kestrel-mobile.pdf', [kestrel])).toEqual({ row: kestrel, sure: false })
  })
})

it('the one check of who issued a paper, whatever way it came (M2, M3)', () => {
  const text = (from: string, more = ''): string => `${from}\nInvoice number: 7\nBill to: Example Studio\nTotal amount 96.00 EUR\n${more}`
  const kestrel = { name: 'Kestrel Mobile', site: 'kestrel.example' }
  for (const from of ['mail', 'site', 'before'] as const) {
    expect(nameDoubt(text('Willow Domains', 'Paid with your Kestrel Mobile account'), 'Willow Domains', kestrel, from)).toEqual({ of: 'name', say: 'The paper says it is from Willow Domains. Check that it is from Kestrel Mobile.' })
    expect(nameDoubt(text('Kestrel Mobile'), 'Kestrel Mobile Ltd', kestrel, from)).toBeUndefined()
    // Only named as the one who gets it.
    expect(nameDoubt(text('Willow Domains').replace('Example Studio', 'Kestrel Mobile'), 'Kestrel Mobile', kestrel, from)).toMatchObject({ of: 'name' })
  }
  // Nearly the name: enough only from their own address.
  expect(nameDoubt(text('Kestrel Mobile Services'), 'Kestrel Mobile Services', kestrel, 'mail')).toBeUndefined()
  expect(nameDoubt(text('Kestrel Mobile Services'), 'Kestrel Mobile Services', kestrel, 'before')).toMatchObject({ of: 'name' })
  expect(nameDoubt(text('Kestrel Mobile Services'), 'Kestrel Mobile Services', { ...kestrel, site: '' }, 'mail')).toMatchObject({ of: 'name' })
  expect(issuerIn('Willow\nBill to:\nExample Studio\nTotal', 'Example Studio')).toBeUndefined()
  expect(issuerIn('Bill to: Example Studio\nWillow Domains\nTotal', 'Willow Domains')).toBe('Willow Domains')
})
