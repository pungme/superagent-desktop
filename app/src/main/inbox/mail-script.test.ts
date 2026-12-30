import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { INBOX_SCRIPT } from './mail-script'

const { runScript } = createRequire(import.meta.url)('../../../e2e/_fake-mail.cjs') as { runScript: (s: string, r: object, box: object) => string }
const NOW = Date.now()
const box = (n = 3): object => ({
  accounts: [{ id: 'a', name: 'Home', emails: ['me@home.example'] }, { id: 'b', name: 'Work', emails: ['me@work.example', 'team@work.example'] }],
  inbox: Array.from({ length: n }, (_, i) => ({ id: i + 1, sender: `P${i} <p${i % 50}@x.example>`, subject: `S${i}`, at: NOW - i * 60_000, body: 'b'.repeat(i === 1 ? 90_000 : 5), account: 'b', answered: i === 2 })),
  sent: [{ id: 7, to: [{ name: 'Jo', address: 'jo@x.example' }], subject: 'Q', at: NOW - 5, body: 'how?' }], drafts: []
})
const ask = (r: object, b = box()): any => JSON.parse(runScript(INBOX_SCRIPT, r, b))

describe('what Inbox asks Mail, run against Mail-shaped objects', () => {
  it('lists the newest first, whole columns at once, and says how many there are', () => {
    const t = Date.now()
    const r = ask({ op: 'inbox.list', since: NOW - 30 * 86_400_000, max: 400 }, box(5000))
    expect([r.total, r.mails.length, r.mails[0].subject, r.mails[2].answered]).toEqual([5000, 400, 'S0', true])
    expect(Date.now() - t).toBeLessThan(3000)
    expect(ask({ op: 'inbox.list', since: NOW - 90_000, max: 400 }).total).toBe(2)
  })
  it('reads mails by number: which are gone, both ends of a very long one, and the account', () => {
    const { mails } = ask({ op: 'inbox.mails', ids: [1, 2, 99] })
    expect(mails[0]).toMatchObject({ id: 1, me: ['me@work.example', 'team@work.example'], body: 'bbbbb' })
    expect(mails[1].body.length).toBeLessThan(30_010)
    expect(mails[2]).toEqual({ id: 99, gone: true })
  })
  it('sent mail, who was heard from, and the addresses', () => {
    expect(ask({ op: 'inbox.sent', since: 0, max: 10 }).sent[0]).toMatchObject({ id: 7, to: [{ name: 'Jo', address: 'jo@x.example' }] })
    expect(ask({ op: 'inbox.heard', since: 0 }, box(200)).heard).toHaveLength(200)
    expect(ask({ op: 'inbox.addresses' }).addresses).toHaveLength(3)
  })
  it('knows nothing that changes, moves or sends a mail', () => {
    expect(INBOX_SCRIPT).not.toMatch(/\.(delete|move|send|save|make|open|activate|reply|forward)\(|readStatus\s*=|doShellScript|System Events|currentApplication/)
    expect(() => ask({ op: 'send' })).toThrow('Unknown')
  })
})
