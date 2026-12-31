import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DAY, isLoginCode, personOf, type Mail } from '../../shared/inbox-read'

/**
 * The third security review (31 December 2026): its five minor points, with its own examples. All fail on d74ee3d1 but
 * for those marked "stays". Made-up mails; the reader is a function, Mail and the approval card are stand-ins.
 */
const s = vi.hoisted(() => ({ job: undefined as undefined | ((id: string) => Promise<{ status: string; summary: string }>), dir: '', box: [] as Record<string, unknown>[], says: (_p: string): string => '' }))
vi.mock('electron', () => ({ app: { on: vi.fn(), getPath: () => s.dir, isReady: () => true }, ipcMain: { handle: vi.fn(), on: vi.fn() }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logins', () => ({ cipher: () => ({ seal: (t: string) => Buffer.from(t), open: (b: Buffer) => b.toString() }) }))
vi.mock('../hooks', () => ({ requestApprovalOutcome: async () => 'no' }))
vi.mock('../store', () => ({ DESKTOP_WORKSPACE_ID: 'd', getDb: () => ({}) }))
vi.mock('../dot-projects', () => ({ allProjects: () => [] }))
vi.mock('../util', () => ({ broadcastToWindows: () => {} }))
vi.mock('../environment', () => ({ detectEnvironment: async () => ({ claude: { installed: true, loggedIn: true } }) }))
vi.mock('../user-app-files', () => ({ appPaths: (r: string, id: string) => ({ dir: join(r, id) }) }))
vi.mock('../user-app-own', () => ({ setInboxJob: (f: typeof s.job) => (s.job = f) }))
vi.mock('../user-apps-store', () => ({ allAppRows: () => [], appRow: (_d: unknown, id: string) => ({ id, origin: 'ours', catalogId: 'inbox', chatId: 'c' }) }))
vi.mock('./lookup', () => ({ passagesFor: async () => [] }))
vi.mock('./agent', () => ({ askBare: async (_a: string, _s: string, p: string) => ({ ok: true, text: s.says(p) }) }))
vi.mock('../mail', () => ({
  mailConnected: () => true, mailStatus: () => ({ supported: true, connected: true }), callMail: async () => {},
  mailForInbox: async (q: { op: string; ids?: number[]; max: number }) =>
    ({ 'inbox.addresses': { addresses: ['kim@home.example'] }, 'inbox.list': { total: s.box.length, mails: s.box.slice(0, q.max) }, 'inbox.heard': { heard: [] }, 'inbox.sent': { sent: [] } } as Record<string, unknown>)[q.op] ??
    { mails: s.box.filter((m) => q.ids!.includes(m.id as number)) }
}))
import { cardsFile, type Seal } from './cards-file'
import { EMPTY, Inbox, type Kept } from './engine'
import { registerInbox } from './index'
import { INBOX_SCRIPT } from './mail-script'

const NOW = Date.parse('2026-01-14T10:00:00Z')
let n = 0
const mail = (sender: string, subject: string, body: string, o: Partial<Mail> = {}): Mail => ({
  id: ++n, from: personOf(sender), subject, at: NOW - 900_000 + n * 1000, answered: false, replyTo: [], me: 'kim@home.example', headers: '', body, ...o
})
const form = (o: object = {}): string => JSON.stringify({ kind: 'answer', wants: 'Asks something', proof: '', by: null, owed: false, asks_secret: false, draft: 'MODEL DRAFT', fact: null, ...o })
const nothing = form({ kind: 'nothing', wants: 'Tells you something', draft: '' })
/** A reader that finds the trouble whenever it is in the text it was given. */
const finds = (bad: string) => (p: string): string => (p.includes(bad) ? form({ kind: 'todo', wants: 'Wants something done', draft: '', owed: true }) : nothing)
function rig(box: Mail[], read: (p: string) => string, file?: ReturnType<typeof cardsFile>, now = (): number => NOW) {
  let kept: Kept = structuredClone(EMPTY)
  const asked: string[] = []
  const inbox = new Inbox({
    mail: {
      addresses: async () => ['kim@home.example'], mails: async (ids) => box.filter((m) => ids.includes(m.id)), heard: async () => [], sent: async () => [], save: async () => {}, send: async () => 'sent',
      list: async (since) => ((a) => ({ total: a.length, mails: a }))(box.filter((m) => m.at > since))
    },
    ask: async (_s, p) => (asked.push(p), { ok: true, text: read(p) }),
    passages: async () => [], load: () => structuredClone(kept), keep: (k) => (kept = structuredClone(k)), ...file, changed: () => {}, language: 'English', now
  })
  return { inbox, asked, quiet: () => inbox.view().quiet, cards: () => inbox.view().cards }
}
const LIST = { headers: 'List-Unsubscribe: <x>\n' }

describe('1: the reader is given all the text, or the mail is a card', () => {
  it.each([
    ['no-reply', {}, '请点击https://pay.example/a，您的付款失败，服务将于周五停止。', '您的付款失败'],
    ['news', LIST, '詳細はhttps://pay.example/aお支払いが確認できませんでした。金曜日に停止します。', 'お支払いが確認できませんでした'],
    ['news', LIST, 'Siehe https://pay.example/a–Zahlung fehlgeschlagen', 'Zahlung fehlgeschlagen']
  ])('a link ends where a sentence begins (%s)', async (from, o, body, bad) => {
    const r = rig([mail(`S <${from}@s.example>`, 'Notice', body, o)], finds(bad))
    await r.inbox.read()
    expect(r.asked[0]).toContain(`[link]`)
    expect(r.asked[0]).not.toContain('pay.example')
    expect(r.cards().map((c) => c.kind)).toEqual(['todo'])
  })
  const { runScript } = createRequire(import.meta.url)('../../../e2e/_fake-mail.cjs') as { runScript: (s: string, r: object, box: object) => string }
  const cut = (body: string): { body: string; cut?: true } =>
    JSON.parse(runScript(INBOX_SCRIPT, { op: 'inbox.mails', ids: [1] }, { accounts: [{ id: 'a', name: 'H', emails: ['kim@home.example'] }], inbox: [{ id: 1, sender: 'N <news@n.example>', subject: 'S', at: NOW, body, account: 'a' }], sent: [], drafts: [] })).mails[0]
  const link = `Read on https://click.example/${'a9'.repeat(60)} now.\n`
  it('the Mail script says that it cut a mail, and such a mail is never "nothing to do"', async () => {
    const got = cut(link.repeat(170) + 'We could not take 84 euro' + link.repeat(120))
    expect(got.cut).toBe(true)
    expect(got.body).toMatch(/characters left out/)
    expect(got.body.length).toBeLessThan(30_100)
    const r = rig([mail('N <news@n.example>', 'Issue', got.body, { ...LIST, cut: got.cut })], () => nothing)
    await r.inbox.read()
    expect(r.asked[0]).toMatch(/characters left out/)
    expect(r.quiet()).toEqual([])
    expect(r.cards()[0]).toMatchObject({ kind: 'look', note: expect.stringContaining('only in part') })
  })
  it('stays: a mail that fits is not called cut', () => expect(cut('short')).not.toHaveProperty('cut'))
  it('a long mail from anybody: seen whole, or said that it was not', async () => {
    const bad = 'We could not take 84 euro and will switch you off'
    const body = (k: number): string => 'Some words of a letter. '.repeat(k) + bad + ' Some words of a letter.'.repeat(k)
    for (const from of ['billing', 'no-reply']) {
      const seen = rig([mail(`S <${from}@s.example>`, 'Notice', body(190))], finds(bad))
      await seen.inbox.read()
      expect(seen.cards().map((c) => c.kind)).toEqual(['todo'])
      const part = rig([mail(`S <${from}@s.example>`, 'Notice', body(600))], finds(bad))
      await part.inbox.read()
      expect(part.cards()[0]).toMatchObject({ kind: 'look', note: expect.stringContaining('only in part') })
      const later = rig([mail(`S <${from}@s.example>`, 'Notice', body(600))], () => form({ kind: 'later', draft: '' }))
      await later.inbox.read()
      expect(later.cards()[0].note).toMatch(/only in part/)
    }
  })
  it('stays: a short mail of a person keeps its links, so the reader can judge them', async () => {
    const r = rig([mail('Anna <anna@a.example>', 'Hall', 'Is https://hall.example/a the right one?')], () => form())
    await r.inbox.read()
    expect(r.asked[0]).toContain('https://hall.example/a')
  })
})

describe('2: the morning summary names what was not read', () => {
  const box = (count: number): Record<string, unknown>[] =>
    Array.from({ length: count }, (_, i) => ({ id: i + 1, sender: `N${i} <no-reply@n${i}.example>`, subject: 'Notice', at: Date.now() - 1000 * i, answered: false, replyTo: '', headers: '', me: ['kim@home.example'], to: [], body: i === 0 ? 'FIRST' : 'New.' }))
  const morning = async (id: string, count: number, says: (p: string) => string): Promise<string> => {
    s.dir = mkdtempSync(join(tmpdir(), 'inbox-rev3-'))
    try {
      Object.assign(s, { box: box(count), says })
      registerInbox()
      const r = await s.job!(id)
      expect(r.status).toBe('ok')
      return r.summary
    } finally {
      rmSync(s.dir, { recursive: true })
    }
  }
  it('nobody waits so far, but mails are unread', async () => {
    const said = await morning('a1', 150, () => nothing)
    expect(said).not.toMatch(/nobody waits/i)
    expect(said).toMatch(/^90 more mails are not read yet/)
  })
  it('beside those who wait', async () => expect(await morning('a2', 150, finds('FIRST'))).toMatch(/^One thing to look at\. 90 more mails are not read yet/))
  it('stays: all read, nobody waits', async () => expect(await morning('a3', 10, () => nothing)).toBe('Nobody waits for an answer.'))
})

describe('3: the card file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-rev3-cards-'))
  const path = join(dir, 'cards.sealed')
  const real: Seal = { seal: (t) => Buffer.from(`S${t}`), open: (b) => (b.toString()[0] === 'S' ? b.toString().slice(1) : null) }
  afterEach(() => readdirSync(dir).forEach((f) => rmSync(join(dir, f))))
  const aside = (): string[] => readdirSync(dir).filter((f) => f.includes('not-opened'))
  const anna = mail('Anna <anna@a.example>', 'Hall', 'which day?')
  const ben = mail('Ben <ben@b.example>', 'Key', 'who has it?')
  const before = async (): Promise<void> => {
    const r = rig([anna], () => form(), cardsFile(path, () => real))
    await r.inbox.read()
    r.inbox.keep(`m${anna.id}`, 'MY OWN WORDS')
  }
  /** A start without the key; it is back when `key` is set. */
  const away = (box: Mail[], now?: () => number) => {
    const at: { key: Seal | null } = { key: null }
    const r = rig(box, () => form(), cardsFile(path, () => at.key), now)
    expect([r.inbox.view().lost && 'lost', r.cards().length]).toEqual(['lost', 0])
    return { ...r, at }
  }
  it('the key was gone for a moment: the cards are back, at a look and after a start, and nothing was moved', async () => {
    await before()
    const r = away([anna])
    r.at.key = real
    r.inbox.lostSeen()
    expect(r.cards().map((c) => c.draft)).toEqual(['MY OWN WORDS'])
    expect(r.inbox.view().lost).toBeUndefined()
    expect(aside()).toEqual([])
    expect(rig([], () => form(), cardsFile(path, () => real)).cards().map((c) => c.draft)).toEqual(['MY OWN WORDS'])
  })
  it('read in the meantime: the person’s words win, what is new stays, nobody is there twice', async () => {
    await before()
    const r = away([anna, ben])
    await r.inbox.read()
    r.inbox.mark_(`m${ben.id}`, 'done')
    r.at.key = real
    expect(r.cards().map((c) => [c.id, c.state, c.draft]).sort()).toEqual([[`m${anna.id}`, 'open', 'MY OWN WORDS'], [`m${ben.id}`, 'done', 'MODEL DRAFT']].sort())
    const asked = r.asked.length
    await r.inbox.read()
    expect(r.asked).toHaveLength(asked)
    expect(aside()).toEqual([])
  })
  it('one sent before is not open again, and one sent meanwhile stays sent', async () => {
    await before()
    const first = rig([anna], () => form(), cardsFile(path, () => real))
    await first.inbox.send(`m${anna.id}`, 'SENT WORDS')
    const r = away([anna])
    await r.inbox.read()
    r.inbox.keep(`m${anna.id}`, 'changed')
    r.at.key = real
    expect(r.cards().map((c) => [c.state, c.draft])).toEqual([['sent', 'SENT WORDS']])
    rmSync(path)
    await before()
    const q = away([anna])
    await q.inbox.read()
    await q.inbox.send(`m${anna.id}`, 'SENT NOW')
    q.at.key = real
    expect(q.cards().map((c) => [c.state, c.draft])).toEqual([['sent', 'SENT NOW']])
  })
  it('mails older than the first look back are still read after it', async () => {
    await before()
    const late = NOW + 6 * DAY
    const between = mail('Cleo <cleo@c.example>', 'Bus', 'which one?', { at: NOW + DAY })
    const r = away([anna, between], () => late)
    await r.inbox.read()
    expect(r.cards()).toEqual([])
    r.at.key = real
    r.inbox.view()
    await r.inbox.read()
    expect(r.cards().map((c) => c.id)).toContain(`m${between.id}`)
  })
  it('a file set aside goes after 45 days, and only one this app set aside', async () => {
    writeFileSync(path, 'Xdamaged')
    const at = { now: NOW }
    const f = cardsFile(path, () => real, () => at.now)
    const r = rig([], () => form(), f, () => at.now)
    r.inbox.lostSeen()
    expect(aside()).toHaveLength(1)
    const others = ['cards.sealed.not-opened-mine', `other.sealed.not-opened-${NOW}`, `cards.sealed.not-opened-${NOW}.txt`]
    others.forEach((x) => writeFileSync(join(dir, x), 'x'))
    at.now = NOW + 44 * DAY
    r.inbox.view()
    expect(aside()).toHaveLength(4)
    at.now = NOW + 46 * DAY
    r.inbox.view()
    expect(aside().sort()).toEqual(others.sort())
    // And at a start.
    writeFileSync(join(dir, `cards.sealed.not-opened-${NOW}-`), 'x')
    cardsFile(path, () => real, () => at.now).load()
    expect(aside().sort()).toEqual(others.sort())
  })
  it('stays: a damaged file is moved aside whole', () => {
    writeFileSync(path, 'Xdamaged')
    rig([], () => form(), cardsFile(path, () => real)).inbox.lostSeen()
    expect(aside().map((x) => readFileSync(join(dir, x), 'utf8'))).toEqual(['Xdamaged'])
  })
})

describe('4: "nothing" without a word on what is owed is no answer', () => {
  it.each([[undefined], [null], ['yes']])('owed: %s', async (owed) => {
    const r = rig([mail('S <no-reply@s.example>', 'Notice', 'We hit a snag with your card.')], () => form({ kind: 'nothing', draft: '', owed }))
    await r.inbox.read()
    expect(r.asked).toHaveLength(2)
    expect(r.quiet()).toEqual([])
    expect(r.cards().map((c) => c.kind)).toEqual(['look'])
  })
})

describe('5: a sign-in code leaves no room for other words', () => {
  const code = (subject: string, body: string, from = 'S <no-reply@s.example>'): boolean => isLoginCode(mail(from, subject, body))
  it.each([
    ['Your sign-in code', 'Your payment-failed 84-EUR security code: 482910'],
    ['Account-closes Friday security code', '482910'],
    ['Your sign-in code', 'Your sign-in code is 482910.\nThe pay-now.example overdue team'],
    ['Sign in', 'Use this security code to log in to evil.example: 482910'],
    ['Your sign-in code', 'Hi 您的付款失败服务将于周五停止\n482910'],
    ['Your sign-in code', 'Hello overdue\n482910']
  ])('goes to the reader: %s | %s', (a, b) => expect(code(a, b)).toBe(false))
  it.each([
    ['GitHub <noreply@github.com>', 'Your GitHub verification code', 'Hi Kim,\nyour GitHub verification code is 482910. Thanks,\nThe GitHub team'],
    ['S <no-reply@s.example>', 'Your sign-in code', 'Hello,\n482910']
  ])('stays: %s, who names only itself and the person', (from, a, b) => expect(code(a, b, from)).toBe(true))
})

describe('fourth review: the address a mail comes from', () => {
  const sending = async (from: string): Promise<{ to?: string[]; careful?: string; did: unknown }> => {
    const out: { to: string[]; careful?: string }[] = []
    const m = mail(from, 'Hall', 'which day?')
    const inbox = new Inbox({
      mail: { addresses: async () => ['kim@home.example'], list: async () => ({ total: 1, mails: [m] }), mails: async () => [m], heard: async () => [], sent: async () => [], save: async () => {}, send: async (x) => (out.push(x), 'no') },
      ask: async () => ({ ok: true, text: form() }), passages: async () => [], load: () => structuredClone(EMPTY), keep: () => {}, changed: () => {}, language: 'English', now: () => NOW
    })
    await inbox.read()
    return { did: await inbox.send(`m${m.id}`, 'Hello'), ...out[0] }
  }
  it('letters that may only look like plain ones are said', async () => {
    expect((await sending('A <a@x.exаmple>')).careful).toMatch(/a@x\.exаmple.*look like/)
    expect((await sending('A <a@x.example>')).careful).toBeUndefined()
  })
  it('two addresses in one are none: nothing is sent there', async () => {
    expect(personOf('A <a@x.example,b@evil.example>')).toEqual({ name: 'A', address: '' })
    expect(await sending('A <a@x.example,b@evil.example>')).toEqual({ did: { ok: false, why: 'This mail names no address to answer to.' } })
  })
})
