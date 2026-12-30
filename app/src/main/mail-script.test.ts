import { describe, expect, it, vi } from 'vitest'
import { runInNewContext } from 'vm'
import { readFileSync } from 'fs'
import { createRequire } from 'module'
import { COMPOSE_SCRIPT, MAIL_SCRIPT } from './mail-script'

// Model Mail's two observed quirks, not a stub of the TypeScript call result:
// the synthetic account container and JXA rejecting a one-element _and.
function fixture(
  nested = false,
  realAccountNamedMailbox = false,
  shadowAccountFolder = false
): {
  run: (input: object) => Record<string, unknown>
  whose: ReturnType<typeof vi.fn>
} {
  const missing = { exists: () => false }
  const collection = (entries: Record<string, unknown>): object => ({
    byName: (name: string) => entries[name] ?? missing
  })
  const root = { name: () => 'Work', container: () => missing, exists: () => true }
  const parent = {
    name: () => (realAccountNamedMailbox ? 'Work' : 'Projects'),
    container: () => root,
    exists: () => true,
    mailboxes: {}
  }
  const account = { id: () => 'account-1', name: () => 'Work', exists: () => true, mailboxes: {} }
  const mailbox = {
    name: () => 'Inbox',
    container: () => (nested ? parent : root),
    account: () => account,
    messages: { byId: (id: number) => ({ exists: () => id === 42 }) },
    exists: () => true
  }
  parent.mailboxes = collection({ Inbox: mailbox })
  account.mailboxes = collection(nested ? { [parent.name()]: parent } : { Inbox: mailbox })
  if (shadowAccountFolder)
    account.mailboxes = collection({
      Inbox: mailbox,
      Work: {
        exists: () => true,
        mailboxes: collection({ Inbox: { exists: () => true, messages: { byId: () => missing } } })
      }
    })
  const message = {
    mailbox: () => mailbox,
    id: () => 42,
    subject: () => 'test',
    sender: () => 'test@example.invalid',
    dateReceived: () => new Date(0),
    readStatus: () => false
  }
  const whose = vi.fn((filter: { _and?: unknown[] }) => {
    if (filter._and && filter._and.length < 2)
      throw new Error('Whose clause _and array requires at least two elements')
    // A filtered specifier is only resolved for its ID. Accessing any other
    // field here would repeat Mail's expensive filter and fails this fixture.
    return [{ id: message.id }]
  })
  const messages = Object.assign([message], { whose, byId: () => message })
  const mail = { accounts: { byId: () => account }, inbox: { messages } }
  return {
    whose,
    run: (input) =>
      JSON.parse(
        runInNewContext(MAIL_SCRIPT + '\nrun(argv)', {
          Application: () => mail,
          argv: [JSON.stringify(input)]
        })
      )
  }
}
const base = { op: 'search', offset: 0, limit: 1, query: '', unreadOnly: false }
describe('the JXA program executed against Mail-shaped objects', () => {
  it.each([false, true])('removes the synthetic account container (nested=%s)', (nested) => {
    const { run } = fixture(nested)
    const result = run(base) as { messages: { locator: { mailboxPath: string[] } }[] }
    expect(result.messages[0].locator.mailboxPath).toEqual(
      nested ? ['Projects', 'Inbox'] : ['Inbox']
    )
  })
  it('retains a real mailbox named exactly like its account', () => {
    const { run } = fixture(true, true)
    const result = run(base) as { messages: { locator: { mailboxPath: string[] } }[] }
    expect(result.messages[0].locator.mailboxPath).toEqual(['Work', 'Inbox'])
  })
  it('does not confuse a synthetic account root with a different real folder of the same name', () => {
    const { run } = fixture(false, false, true)
    const result = run(base) as { messages: { locator: { mailboxPath: string[] } }[] }
    expect(result.messages[0].locator.mailboxPath).toEqual(['Inbox'])
  })
  it('uses a direct predicate for one filter and _and only for two', () => {
    const { run, whose } = fixture()
    run({ ...base, query: '"quoted" 😀' })
    expect(whose.mock.calls.at(-1)![0]).not.toHaveProperty('_and')
    run({ ...base, unreadOnly: true })
    expect(whose.mock.calls.at(-1)![0]).toEqual({ readStatus: false })
    run({ ...base, query: 'hello', unreadOnly: true })
    expect(whose.mock.calls.at(-1)![0]._and).toHaveLength(2)
  })
})

describe('the mails of a month, for the invoices', () => {
  const day = (d: string): Date => new Date(d)
  const message = (id: number, subject: string, date: string): Record<string, () => unknown> => ({ id: () => id, subject: () => subject, sender: () => 'a@b.example', dateReceived: () => day(date), messageId: () => `m${id}`, messageSize: () => 900, source: () => 'raw', exists: () => true, mailAttachments: [1] as never })
  // Mail answers a whole list for each field of a filtered specifier.
  const box = (name: string, all: ReturnType<typeof message>[], kids: object[] = [], broken = false): object => ({
    name: () => name,
    exists: () => true,
    mailboxes: Object.assign(kids, { byName: (n: string) => kids.find((k) => (k as { name: () => string }).name() === n) }),
    messages: {
      byId: (id: number) => all.find((m) => m.id() === id) ?? { exists: () => false },
      whose: (f: { _and: [{ dateReceived: { _greaterThan: Date } }, { dateReceived: { _lessThan: Date } }] }) => {
        if (broken) throw new Error('Mail got an error')
        const [{ dateReceived: a }, { dateReceived: z }] = f._and
        const some = all.filter((m) => +(m.dateReceived() as Date) > +a._greaterThan && +(m.dateReceived() as Date) < +z._lessThan)
        return Object.fromEntries(['id', 'subject', 'sender', 'dateReceived', 'messageId'].map((k) => [k, () => some.map((m) => m[k]())]))
      }
    }
  })
  const run = (boxes: object[], input: object): Record<string, unknown> => {
    const account = { id: () => 'acc', name: () => 'Work', enabled: () => true, exists: () => true, mailboxes: Object.assign(boxes, { byName: (n: string) => boxes.find((k) => (k as { name: () => string }).name() === n) }) }
    return JSON.parse(runInNewContext(MAIL_SCRIPT + '\nrun(argv)', { Application: () => ({ accounts: Object.assign([account], { byId: () => account }) }), argv: [JSON.stringify(input)] }))
  }
  const month = { op: 'between', from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z', budgetMs: 5000 }
  it('looks in every mailbox but sent, junk and trash, inboxes first, and only between the two days', () => {
    const r = run([box('Sent Messages', [message(9, 'x', '2026-12-02')]), box('Bills', [message(2, 'filed', '2026-12-05')], [box('Old', [message(3, 'deep', '2026-12-06')])]), box('INBOX', [message(1, 'new', '2026-12-04'), message(4, 'old', '2026-10-04')]), box('Trash', [message(8, 'x', '2026-12-02')])], month) as { messages: { subject: string; mailboxPath: string[] }[]; cut: boolean }
    expect(r.messages.map((m) => m.subject)).toEqual(['new', 'filed', 'deep'])
    expect(r.messages[2].mailboxPath).toEqual(['Bills', 'Old'])
    expect(r.cut).toBe(false)
  })
  it('says when a mailbox could not be read, and goes on', () => {
    const r = run([box('Broken', [], [], true), box('INBOX', [message(1, 'new', '2026-12-04')])], month) as { messages: unknown[]; cut: boolean }
    expect([r.messages.length, r.cut]).toEqual([1, true])
  })
  it('every limit it stops at is said (R6)', () => {
    const many = (n: number): unknown[] => Array.from({ length: n }, (_, i) => message(i + 1, 'x', '2026-12-04'))
    const cut = (boxes: unknown[]): [number, boolean] => ((r) => [r.messages.length, r.cut])(run(boxes as never, month) as { messages: unknown[]; cut: boolean })
    expect(cut([box('INBOX', many(6000) as never)])).toEqual([6000, false])
    expect(cut([box('INBOX', many(6001) as never)])).toEqual([6000, true])
    expect(cut([box('INBOX', many(6000) as never), box('Bills', many(1) as never)])).toEqual([6000, true])
    let deep = box('Deepest', [message(1, 'x', '2026-12-04')])
    for (let i = 0; i < 9; i++) deep = box(`B${i}`, [], [deep] as never)
    expect(cut([deep])).toEqual([0, true])
  })
  it('hands over a mail as it came, and Mail is never told to save a file', () => {
    expect(run([box('INBOX', [message(1, 'new', '2026-12-04')])], { op: 'source', accountId: 'acc', mailboxPath: ['INBOX'], messageId: 1 })).toEqual({ source: 'raw', files: 1 })
    expect(MAIL_SCRIPT).not.toMatch(/\bsave\b\s*\(|\.save\b|readStatus\s*=|\.delete\b/)
  })
})

it('places macOS privacy usage strings at the top level of extendInfo', () => {
  const yaml = createRequire(import.meta.url)('js-yaml') as {
    load: (s: string) => { mac: { extendInfo: Record<string, string> } }
  }
  const config = yaml.load(readFileSync('electron-builder.yml', 'utf8'))
  expect(Array.isArray(config.mac.extendInfo)).toBe(false)
  expect(config.mac.extendInfo.NSAppleEventsUsageDescription).toContain('Apple Mail')
  expect(config.mac.extendInfo.NSMicrophoneUsageDescription).toContain('voice')
})

describe('compose script', () => {
  it('never makes a visible message, so no compose window opens', () => {
    expect(COMPOSE_SCRIPT).toContain('visible:false')
    expect(COMPOSE_SCRIPT).not.toMatch(/visible:true|visible:\(|open location/)
  })
  it('closes only a window opened during its own call, by id', () => {
    expect(COMPOSE_SCRIPT).toContain('windowsBefore does not contain')
    expect(COMPOSE_SCRIPT).not.toMatch(/close every window|close windows|close window 1/)
  })
  it('checks From before it makes any message', () => {
    const before = COMPOSE_SCRIPT.split('make new outgoing message')[0]
    expect(before).toContain('number 9001')
    expect(before).toContain('Valid From addresses')
  })
  it('sends nothing from a draft', () => {
    const afterIf = COMPOSE_SCRIPT.split('if op is "send" then\n')[1]
    const [sendBranch, draftBranch] = afterIf.split('\t\telse\n')
    expect(sendBranch).toContain('send m')
    expect(draftBranch.split('end if')[0]).not.toContain('send m')
  })
})
