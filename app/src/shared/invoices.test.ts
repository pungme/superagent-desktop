import { describe, expect, it } from 'vitest'
import { expected, invoicesToolRefusal, keyOf, likelyMonth, mayBill, monthAfter, openRefusal, pressRefusal, remember, saysKeepOut, senderOf, siteOfHost, tally, tallyWords, type Senders } from './invoices'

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

describe('what is pressed on a site', () => {
  const link = (label: string, href = 'https://a.example/x'): string | null => pressRefusal({ label, href })
  it('goes where invoices are', () => {
    for (const l of ['Billing', 'Invoices', 'Payment history', 'Billing & invoices', 'Download PDF', 'December 2026', 'Order history', 'Save as PDF', 'View invoice', 'Rechnungen', 'Zahlungen', 'Next page', 'Account settings']) expect([l, link(l)]).toEqual([l, null])
    expect(pressRefusal({ label: 'Reject all' })).toBeNull()
    expect(pressRefusal({ label: 'Download', posts: true })).toBeNull()
  })
  it('never pays, ends, changes or agrees', () => {
    for (const l of ['Pay now', 'Pay invoice', 'Pay €24.00', 'Cancel subscription', 'Upgrade', 'Delete account', 'Confirm', 'Accept all', 'Save changes', 'Update payment method', 'Jetzt bezahlen', 'Vertrag kündigen', 'Résilier', 'Pagar', 'Fizetés', 'Log out', 'Add card', 'Download and pay'])
      expect([l, !!link(l)]).toEqual([l, true])
    expect(link('Invoices', 'https://a.example/checkout')).toMatch(/Not pressed/)
    expect(link('Invoice', 'mailto:a@b.example')).toMatch(/Not pressed/)
    expect(pressRefusal({ label: '' })).toMatch(/no name/)
    expect(pressRefusal({ label: 'Continue' })).toMatch(/does not say/)
    expect(pressRefusal({ label: 'Mein Konto', posts: true })).toMatch(/form/)
    expect(pressRefusal({ label: 'I am not a robot' })).toMatch(/people/)
    expect(pressRefusal({ label: 'Auto-renew', field: true })).toMatch(/Not pressed/)
    expect(pressRefusal(null)).toMatch(/nothing/)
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
  for (const t of ['Bash', 'WebFetch', 'Task', 'Agent', 'mcp__cove-browser__mail_send', 'mcp__cove-browser__browser_navigate', 'mcp__cove-browser__browser_evaluate', 'mcp__cove-browser__run_with_key', 'mcp__cove-browser__computer_click', 'mcp__other__anything', 'run_command']) expect([t, no(t)]).toEqual([t, true])
  expect(no('Read', { file_path: '/Users/x/.ssh/id' })).toBe(true)
  expect(no('Glob', { pattern: '/Users/**' })).toBe(true)
  expect(no('Edit', { file_path: '/app/index.html' })).toBe(false)
  expect(no('mcp__cove-browser__apps_hand_in', { put: { invoices: [{ id: 'x', amount: 1 }] } })).toBe(true)
  for (const t of ['mcp__cove-browser__invoices_open', 'mcp__cove-browser__sign_in', 'ToolSearch', 'TodoWrite']) expect([t, no(t)]).toEqual([t, false])
})

it('a month with something missing is never called complete, and nothing unread is added up', () => {
  const t = tally([{ name: 'A', state: 'found', amount: 10.1, cur: 'EUR' }, { name: 'B', state: 'found', amount: 20.2, cur: 'EUR' }, { name: 'C', state: 'found', doubts: ['x'] }, { name: 'D', state: 'needs' }])
  expect(tallyWords(t, '2026-12')).toBe('December 2026: 3 of 4 invoices, EUR 30.30. Missing: D. 1 to check.')
  expect(tallyWords(tally([]), '2026-12')).toBe('No invoices found for December 2026.')
})
