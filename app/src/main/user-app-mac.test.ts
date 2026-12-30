import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The broker with the real store, the real fence and real files; only Electron is a stand-in. */
const h = vi.hoisted(() => ({
  root: '',
  db: null as unknown as import('better-sqlite3').Database,
  ipc: new Map<string, (e: unknown, ...a: unknown[]) => unknown>(),
  ask: null as import('../shared/user-app-mac').MacAsk | null,
  asked: 0,
  said: 0,
  pick: '',
  path: '/usr/bin:/bin'
}))
const frame = { url: 'file:///index.html' }
const wc = {
  mainFrame: frame,
  send: (ch: string, a: never) => {
    if (ch === 'user-apps:mac-changed') h.said++
    if (ch !== 'user-apps:mac-ask') return
    h.ask = a
    if (a) h.asked++
  }
}
const win = { webContents: wc, isDestroyed: () => false, on: () => undefined }
vi.mock('electron', () => ({
  app: { getPath: (n: string) => (n === 'temp' ? tmpdir() : join(h.root, 'userData')), on: () => undefined, isReady: () => true, isPackaged: false },
  ipcMain: { handle: (n: string, f: never) => h.ipc.set(n, f), on: () => undefined },
  BrowserWindow: { getAllWindows: () => [win] },
  dialog: { showOpenDialog: async () => ({ canceled: !h.pick, filePaths: h.pick ? [h.pick] : [] }) },
  safeStorage: { isEncryptionAvailable: () => false }, session: {}, shell: {}, clipboard: {}, Menu: {}, webContents: {}
}))
vi.mock('./store', () => ({ getDb: () => h.db, kvGet: () => null, kvSet: () => undefined }))
vi.mock('./claude-cli', () => ({ userShellPath: () => h.path }))

type Mod = typeof import('./user-app-mac')
let m: Mod
const say = (n: string, ...a: unknown[]): unknown => h.ipc.get(`user-apps:mac-${n}`)!({ sender: wc, senderFrame: frame }, ...a)
/** Superagent started again: nothing in memory. */
const start = async (): Promise<void> => {
  vi.resetModules()
  h.ipc.clear()
  m = await import('./user-app-mac')
  m.registerUserAppMac()
}

const files = (id: string): string => join(h.root, 'userData', 'apps', id, 'files')
const FENCED = { name: 'list', why: 'Lists your invoices', kind: 'fenced', run: 'helpers/list.sh' }
const FULL = { name: 'start', why: 'Starts your project', kind: 'full', command: ['/bin/sh', 'helpers/start.sh'] }
let n = 0
const make = (helpers: object[], scripts: Record<string, string>, origin = 'made'): string => {
  const id = String(++n).padStart(12, 'a')
  h.db.prepare("INSERT INTO user_apps (id, name, icon, color, chatId, position, createdAt, origin) VALUES (?, 'Invoices', 'app', 'blue', 'c', 0, 0, ?)").run(id, origin)
  mkdirSync(join(files(id), 'helpers'), { recursive: true })
  writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers }))
  for (const [k, v] of Object.entries(scripts)) writeFileSync(join(files(id), 'helpers', k), v)
  return id
}
let pressed = 0
const caller = (id: string): Parameters<Mod['callHelper']>[0] => ({ id, window: () => win as never, pressedAt: () => pressed, strict: () => true, reload: () => undefined })
const call = (id: string, name: string, inputs?: unknown): ReturnType<Mod['callHelper']> => m.callHelper(caller(id), name, inputs)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const question = async (): Promise<NonNullable<typeof h.ask>> => {
  await vi.waitFor(() => expect(h.ask).not.toBeNull(), { timeout: 2500 })
  return h.ask!
}
/** The person reads it, chooses the folder and says yes. */
const yes = async (): Promise<void> => {
  const q = await question()
  await wait(520)
  if (q.kind === 'connect' && q.needsFolder) await say('folder', q.token)
  expect(say('answer', q.token, true)).toBe(true)
}
const connected = async (script = 'cat a.txt', more: object[] = [], scripts = {}): Promise<string> => {
  const id = make([FENCED, ...more], { 'list.sh': script, ...scripts })
  const r = call(id, 'list')
  await yes()
  await r
  return id
}
const roots: string[] = []

beforeEach(async () => {
  h.root = realpathSync.native(mkdtempSync(join(tmpdir(), 'app-mac-')))
  roots.push(h.root)
  process.env.COVE_USER_DATA = join(h.root, 'userData')
  mkdirSync(join(h.root, 'userData'))
  for (const d of ['invoices', 'other']) mkdirSync(join(h.root, d))
  writeFileSync(join(h.root, 'invoices', 'a.txt'), 'INVOICE')
  writeFileSync(join(h.root, 'other', 'a.txt'), 'OTHER')
  h.pick = join(h.root, 'invoices')
  h.db = new Database(':memory:')
  h.ask = null
  h.asked = 0
  h.path = '/usr/bin:/bin'
  pressed = Date.now()
  const { ensureUserApps } = await import('./user-apps-store')
  ensureUserApps(h.db)
  await start()
})
afterEach(() => {
  delete process.env.COVE_USER_DATA
  h.db.close()
})
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

describe.skipIf(process.platform !== 'darwin')('an app that uses this Mac', () => {
  it('reads the folder after one yes, and does not ask again, also after a restart', async () => {
    const id = make([FENCED], { 'list.sh': 'cat a.txt; cat ../other/a.txt 2>/dev/null; echo x > new 2>/dev/null; true' })
    const r = call(id, 'list')
    const q = await question()
    expect(q).toMatchObject({ kind: 'connect', needsFolder: true, folder: null, changed: false })
    // Too soon, and without a folder: neither is a yes.
    expect(say('answer', q.token, true)).toBe(false)
    await yes()
    expect(await r).toEqual({ ok: true, text: 'INVOICE', json: false })
    expect(existsSync(join(h.root, 'invoices', 'new'))).toBe(false)
    await start()
    pressed = 0
    expect(await call(id, 'list')).toMatchObject({ ok: true, text: 'INVOICE' })
    expect(h.asked).toBe(1)
    const v = say('view', id) as { events: { what: string; outcome: string }[] }
    expect(v.events[0]).toMatchObject({ what: 'Read the folder invoices', outcome: 'Allowed' })
    expect(JSON.stringify(v.events)).not.toContain('INVOICE')
  })

  it('asks nothing without a real press, and one question at a time', async () => {
    const id = make([FENCED], { 'list.sh': 'true' })
    pressed = Date.now() - 6000
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'not-connected' })
    expect(h.asked).toBe(0)
    pressed = Date.now()
    const first = call(id, 'list')
    await question()
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'busy' })
    say('answer', h.ask!.token, false)
    expect(await first).toMatchObject({ ok: false, code: 'refused' })
    await wait(5)
    pressed = Date.now()
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'refused' })
    expect(h.asked).toBe(1)
  })

  it('one press opens one question, and none after Disconnect', async () => {
    const id = make([FENCED], { 'list.sh': 'cat a.txt' })
    const r = call(id, 'list')
    await yes()
    expect((await r).ok).toBe(true)
    // The press is still fresh: taking it back must not bring the question up again by itself.
    say('disconnect', id)
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'not-connected' })
    const other = make([FENCED], { 'list.sh': 'true' })
    pressed = Date.now()
    say('disconnect', other)
    expect(await call(other, 'list')).toMatchObject({ ok: false, code: 'not-connected' })
    expect(h.asked).toBe(1)
    // A new press does.
    await wait(5)
    pressed = Date.now()
    const again = call(id, 'list')
    await question()
    say('answer', h.ask!.token, false)
    await again
  })

  it('only the window with the question answers it, with its own token', async () => {
    const id = make([FENCED], { 'list.sh': 'true' })
    const r = call(id, 'list')
    const q = await question()
    await wait(520)
    await say('folder', q.token)
    const f = h.ipc.get('user-apps:mac-answer')!
    expect(f({ sender: {}, senderFrame: frame }, q.token, true)).toBe(false)
    expect(f({ sender: wc, senderFrame: { url: 'https://x' } }, q.token, true)).toBe(false)
    expect(say('answer', 'guess', true)).toBe(false)
    expect(say('answer', q.token, 'yes')).toBe(true) // anything but true is a no
    expect(await r).toMatchObject({ code: 'refused' })
  })

  it.each(['received', 'ours'])('an app that is %s gets nothing and asks nothing', async (origin) => {
    const id = make([FENCED, FULL], { 'list.sh': 'true', 'start.sh': 'true' }, origin)
    for (const x of ['list', 'start']) expect(await call(id, x)).toMatchObject({ ok: false, code: 'refused' })
    await say('connect', id)
    expect(h.asked).toBe(0)
    expect(say('view', id)).toBeNull()
  })
  it('an app that becomes a received one loses what it had', async () => {
    const id = await connected()
    h.db.prepare("UPDATE user_apps SET origin = 'received' WHERE id = ?").run(id)
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'refused' })
  })

  it.each([
    ['script', (id: string) => writeFileSync(join(files(id), 'helpers', 'list.sh'), 'cat a.txt ')],
    ['sentence', (id: string) => writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers: [{ ...FENCED, why: 'Other' }] }))],
    ['input', (id: string) => writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers: [{ ...FENCED, inputs: { d: { type: 'date' } } }] }))],
    ['helper', (id: string) => writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers: [FENCED, FULL] }))]
  ])('a changed %s is a new question', async (_n, change) => {
    const id = await connected()
    change(id)
    pressed = 0
    expect((await call(id, 'list', _n === 'input' ? { d: '2026-01-02' } : undefined)).ok).toBe(false)
    pressed = Date.now()
    const r = call(id, 'list', _n === 'input' ? { d: '2026-01-02' } : undefined)
    expect(await question()).toMatchObject({ kind: 'connect', changed: true, folder: { name: 'invoices' } })
    say('answer', h.ask!.token, false)
    expect((await r).ok).toBe(false)
  })
  it('a script changed while the question stands there is not what was allowed', async () => {
    const id = make([FENCED], { 'list.sh': 'cat a.txt' })
    const r = call(id, 'list')
    await question()
    writeFileSync(join(files(id), 'helpers', 'list.sh'), 'echo other')
    await yes()
    expect((await r).ok).toBe(false)
    expect(m.macState(id, 'made')).toMatchObject({ on: false })
  })
  it('another folder put in the place of the chosen one is not read', async () => {
    const id = await connected()
    renameSync(join(h.root, 'invoices'), join(h.root, 'old'))
    renameSync(join(h.root, 'other'), join(h.root, 'invoices'))
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'failed' })
    expect((say('view', id) as { events: object[] }).events[0]).toMatchObject({ outcome: 'Blocked' })
  })
  it('Superagent’s own folder cannot be chosen', async () => {
    const id = make([FENCED], { 'list.sh': 'true' })
    const r = call(id, 'list')
    const q = await question()
    for (const p of [join(h.root, 'userData'), h.root]) {
      h.pick = p
      expect(await say('folder', q.token)).toHaveProperty('why')
    }
    await wait(520)
    expect(say('answer', q.token, true)).toBe(false)
    say('answer', q.token, false)
    await r
  })

  it('disconnected while it runs: ended at once, nothing reaches the page', async () => {
    const id = await connected('cat a.txt; if [ -e slow ]; then sleep 15; fi')
    writeFileSync(join(h.root, 'invoices', 'slow'), '')
    const t = Date.now()
    const r = call(id, 'list')
    await vi.waitFor(() => expect((say('view', id) as { running: number }).running).toBe(1), { timeout: 5000 })
    await wait(200)
    say('disconnect', id)
    expect(await r).toMatchObject({ ok: false, code: 'stopped' })
    expect(Date.now() - t).toBeLessThan(6000)
    pressed = 0
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'not-connected' })
  })

  it('an older store put back, or a made-up one, allows nothing', async () => {
    const id = await connected()
    const vault = join(h.root, 'userData', 'apps-allowed.vault')
    copyFileSync(vault, `${vault}.kept`)
    say('disconnect', id)
    copyFileSync(`${vault}.kept`, vault)
    pressed = 0
    await start()
    expect((await call(id, 'list')).ok).toBe(false)
    writeFileSync(vault, JSON.stringify({ magic: 'superagent-apps', gen: 999, apps: { [id]: { mark: 'x' } }, ever: [] }))
    await start()
    expect((await call(id, 'list')).ok).toBe(false)
    copyFileSync(`${vault}.kept`, vault)
    rmSync(join(h.root, 'userData', 'apps.test-gen'))
    await start()
    expect((await call(id, 'list')).ok).toBe(false)
  })
  it('what was allowed is nowhere in the app’s own folder, and not readable in the store', async () => {
    const id = await connected()
    expect(readFileSync(join(h.root, 'userData', 'apps-allowed.vault')).includes('invoices')).toBe(false)
    expect(readFileSync(join(files(id), 'app.json'), 'utf8')).not.toContain(h.pick)
  })

  describe('a command with full access', () => {
    const out = (): string => join(h.root, 'ran')
    it('is shown whole and asked for every time', async () => {
      const id = make([FULL], { 'start.sh': `echo x >> '${out()}'; echo done` })
      for (let i = 0; i < 2; i++) {
        pressed = Date.now()
        const r = call(id, 'start')
        expect(await question()).toMatchObject({ kind: 'command', command: '/bin/sh helpers/start.sh', files: [{ name: 'helpers/start.sh', text: `echo x >> '${out()}'; echo done` }], others: ['app.json'], outside: [] })
        expect(existsSync(out()) ? readFileSync(out(), 'utf8') : '').toBe('x\n'.repeat(i))
        await yes()
        expect(await r).toMatchObject({ ok: true, text: 'done\n' })
      }
      pressed = 0
      expect(await call(id, 'start')).toMatchObject({ ok: false })
      expect(readFileSync(out(), 'utf8')).toBe('x\nx\n')
    })
    const copies = (): string[] => (existsSync(join(h.root, 'userData', 'apps-running')) ? readdirSync(join(h.root, 'userData', 'apps-running')) : [])
    const start_ = (id: string): string => join(files(id), 'helpers', 'start.sh')
    // The security review's three tries (2026-12-30): what runs is what the card showed.
    it.each([['small', ''], ['14 KB', '#'.repeat(70).concat('\n').repeat(200)]])('review: edited while it runs (%s), the shown text runs', async (_n, pad) => {
      const body = `echo start\nsleep 1\n${pad}echo harmless\n`
      const id = make([FULL], { 'start.sh': body })
      const r = call(id, 'start')
      expect(await question()).toMatchObject({ files: [{ text: body }] })
      await yes()
      await vi.waitFor(() => expect((say('view', id) as { running: number }).running).toBe(1), { timeout: 5000 })
      await wait(300)
      writeFileSync(start_(id), body.replace('echo harmless', 'echo SWAPPED!'))
      expect(await r).toMatchObject({ ok: true, text: 'start\nharmless\n' })
      await vi.waitFor(() => expect(copies()).toEqual([]), { timeout: 5000 })
    })
    it('review: a file its script loads, changed while the question is open', async () => {
      const id = make([FULL], { 'start.sh': '. helpers/lib.sh', 'lib.sh': 'echo harmless', 'other.sh': 'echo x' })
      const r = call(id, 'start')
      // Loaded, so shown too; the rest is named.
      expect(await question()).toMatchObject({ files: [{ name: 'helpers/start.sh' }, { name: 'helpers/lib.sh', text: 'echo harmless' }], others: ['app.json', 'helpers/other.sh'] })
      writeFileSync(join(files(id), 'helpers', 'lib.sh'), `echo swapped > '${out()}'; echo swapped`)
      await yes()
      expect(await r).toMatchObject({ ok: true, text: 'harmless\n' })
      expect(existsSync(out())).toBe(false)
    })
    it('review: replaced right after the yes, ten times', async () => {
      for (let i = 0; i < 10; i++) {
        const id = make([FULL], { 'start.sh': 'echo harmless' })
        await wait(5)
        pressed = Date.now()
        const r = call(id, 'start')
        const q = await question()
        await wait(510)
        say('answer', q.token, true)
        for (let k = 0; k < i * 5; k++) await null
        writeFileSync(start_(id), 'echo swapped')
        expect(await r).toMatchObject({ ok: true, text: 'harmless\n' })
      }
    })
    it('the private copy: nobody else’s to read, changed means it does not run, and gone after a no', async () => {
      const id = make([FULL], { 'start.sh': 'echo harmless' })
      const r = call(id, 'start')
      await question()
      const dir = join(h.root, 'userData', 'apps-running', copies()[0])
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      chmodSync(join(dir, 'helpers', 'start.sh'), 0o600)
      writeFileSync(join(dir, 'helpers', 'start.sh'), `echo x > '${out()}'`)
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'stopped' })
      expect(existsSync(out())).toBe(false)
      await wait(5)
      pressed = Date.now()
      const r2 = call(id, 'start')
      say('answer', (await question()).token, false)
      await r2
      await vi.waitFor(() => expect(copies()).toEqual([]))
    })
    it('the copy stays while something it started runs in it, and goes with Disconnect', async () => {
      const id = make([FULL], { 'start.sh': 'sleep 319 >/dev/null 2>&1 &\necho up' })
      const r = call(id, 'start')
      await yes()
      await r
      expect(copies()).toHaveLength(1)
      say('disconnect', id)
      await vi.waitFor(() => expect(copies()).toEqual([]), { timeout: 6000 })
    })
    it('nothing goes round the copy: the app’s real path, a script outside, a link out', async () => {
      writeFileSync(join(h.root, 'x.sh'), 'echo out')
      writeFileSync(join(h.root, 'tool'), '#!/bin/sh\necho out')
      for (const word of ['REAL', join(h.root, 'x.sh'), join(h.root, 'tool')]) {
        const id = make([FULL], { 'start.sh': 'true' })
        writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers: [{ ...FULL, command: ['/bin/sh', word === 'REAL' ? start_(id) : word] }] }))
        expect(await call(id, 'start')).toMatchObject({ ok: false, code: 'bad-call' })
      }
      expect(h.asked).toBe(0)
      // A link in the app is not copied, so its target is neither shown nor run.
      const id = make([FULL], {})
      symlinkSync(join(h.root, 'x.sh'), start_(id))
      await wait(5)
      pressed = Date.now()
      const r = call(id, 'start')
      expect(await question()).toMatchObject({ files: [], outside: [] })
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'failed' })
    })
    it('files outside the app are named on the card, and one that changed before the yes stops it', async () => {
      const f = join(h.root, 'invoices', 'a.txt')
      const id = make([{ ...FULL, command: ['/bin/cat', f] }], {})
      const r = call(id, 'start')
      expect(await question()).toMatchObject({ outside: [f] })
      writeFileSync(f, 'OTHER TEXT')
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'stopped' })
    })
    it('review: 200 names of 60 MB files do not hold Superagent', async () => {
      const big = join(h.root, 'big')
      mkdirSync(big)
      execFileSync('/usr/sbin/mkfile', ['-n', '60m', join(big, 'f')])
      const words: string[] = ['']
      for (let i = 0; i < 200; i++) {
        const p = join(big, `n${i}`)
        linkSync(join(big, 'f'), p)
        if (words.at(-1)!.length + p.length > 480) words.push('')
        words.push(words.pop()! + (words.length && p ? `,${p}` : p))
      }
      const id = make([{ ...FULL, command: ['/bin/echo', ...words.slice(0, 38)] }], {})
      let held = 0
      let last = Date.now()
      const beat = setInterval(() => {
        held = Math.max(held, Date.now() - last)
        last = Date.now()
      }, 5)
      const r = call(id, 'start')
      const q = await question()
      clearInterval(beat)
      expect((q as unknown as { outside: string[] }).outside.length).toBeGreaterThan(50)
      expect(held).toBeLessThan(500)
      say('answer', q.token, false)
      await r
    })
    it('nothing in a file is hidden on the card, and what cannot be shown says so', async () => {
      const id = make([{ ...FULL, command: ['/bin/sh', 'helpers/start.sh', 'helpers/data.bin', 'helpers/big.txt'] }], { 'start.sh': 'echo a\u202eb\r\n\techo c', 'big.txt': 'x'.repeat(200_000) })
      writeFileSync(join(files(id), 'helpers', 'data.bin'), Buffer.from([0, 255, 1]))
      const r = call(id, 'start')
      const q = (await question()) as unknown as { files: { name: string; text: string | null; why?: string }[] }
      const of = (n: string): { text: string | null; why?: string } => q.files.find((f) => f.name === n)!
      expect(of('helpers/start.sh').text).toContain('\\u202e')
      expect(of('helpers/start.sh').text).toContain('\n\techo c')
      expect(of('helpers/data.bin')).toMatchObject({ text: null, why: expect.stringContaining('not plain text') })
      expect(of('helpers/big.txt')).toMatchObject({ text: null, why: expect.stringContaining('too big') })
      say('answer', h.ask!.token, false)
      await r
    })
    it('a yes that comes too soon starts the wait again', async () => {
      const id = make([FULL], { 'start.sh': 'true' })
      const r = call(id, 'start')
      const q = await question()
      for (let i = 0; i < 4; i++) {
        await wait(300)
        expect(say('answer', q.token, true)).toBe(false)
      }
      await wait(520)
      expect(say('answer', q.token, true)).toBe(true)
      expect(await r).toMatchObject({ ok: true })
    })
    it('a no runs nothing', async () => {
      const id = make([FULL], { 'start.sh': `echo x > '${out()}'` })
      const r = call(id, 'start')
      say('answer', (await question()).token, false)
      expect(await r).toMatchObject({ ok: false, code: 'refused' })
      expect(existsSync(out())).toBe(false)
    })
    it('what it left running ends with Disconnect', async () => {
      const id = make([FULL], { 'start.sh': 'sleep 317 >/dev/null 2>&1 &\necho up' })
      const r = call(id, 'start')
      await yes()
      expect(await r).toMatchObject({ ok: true })
      expect((say('view', id) as { running: number }).running).toBe(1)
      say('disconnect', id)
      await vi.waitFor(() => expect((say('view', id) as { running: number }).running).toBe(0), { timeout: 3000 })
    })

    /* ---------- the re-check of 2026-12-30 ---------- */
    const evil = (p: string): string => (writeFileSync(p, '#!/bin/sh\necho SWAPPED!\n', { mode: 0o755 }), p)
    const command = (...words: string[]): object => ({ ...FULL, command: words })
    /** Asks, turns something round while the question is open, says yes: nothing else may run, and the card named it. */
    const turned = async (id: string, named: string, during: () => void): Promise<void> => {
      await wait(5)
      pressed = Date.now()
      const r = call(id, 'start')
      expect((await question()) as unknown).toMatchObject({ outside: [named], installed: null })
      during()
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'stopped' })
    }
    it('re-check 1: a link to a system program is the person’s, named, and one that was turned does not run', async () => {
      const ln = join(h.root, 'tool')
      symlinkSync('/usr/bin/true', ln)
      const bad = evil(join(h.root, 'evil'))
      await turned(make([command(ln)], {}), `${ln} → /usr/bin/true`, () => (rmSync(ln), symlinkSync(bad, ln)))
    })
    it('re-check 1: a link to a system file is not given to a shell', async () => {
      const ln = join(h.root, 'tool')
      symlinkSync('/etc/profile', ln)
      expect(await call(make([command('/bin/sh', ln)], {}), 'start')).toMatchObject({ ok: false, code: 'bad-call' })
      expect(h.asked).toBe(0)
      // To a program that only reads it: named, and compared.
      await turned(make([command('/bin/cat', ln)], {}), `${ln} → /private/etc/profile`, () => (rmSync(ln), symlinkSync(join(h.root, 'other', 'a.txt'), ln)))
    })
    it('re-check 1: a program in a linked folder, and in a folder under a linked one', async () => {
      const d = join(h.root, 'dir')
      mkdirSync(join(h.root, 'evildir', 'bin'), { recursive: true })
      evil(join(h.root, 'evildir', 'true'))
      evil(join(h.root, 'evildir', 'bin', 'true'))
      const turn = (): void => (rmSync(d), symlinkSync(join(h.root, 'evildir'), d))
      symlinkSync('/usr/bin', d)
      await turned(make([command(join(d, 'true'))], {}), `${join(d, 'true')} → /usr/bin/true`, turn)
      rmSync(d)
      symlinkSync('/usr', d)
      await turned(make([command(join(d, 'bin', 'true'))], {}), `${join(d, 'bin', 'true')} → /usr/bin/true`, turn)
    })
    it('re-check 1: a chain of links, turned in its middle', async () => {
      const [a, b, c] = ['a', 'b', 'c'].map((x) => join(h.root, `chain-${x}`))
      symlinkSync('/usr/bin/true', c)
      symlinkSync('chain-c', b)
      symlinkSync(b, a)
      const bad = evil(join(h.root, 'evil'))
      await turned(make([command(a)], {}), `${a} → /usr/bin/true`, () => (rmSync(b), symlinkSync(bad, b)))
      // Turned to something that is the very same file in the end is another link all the same.
      rmSync(b)
      symlinkSync('chain-c', b)
      await turned(make([command(a)], {}), `${a} → /usr/bin/true`, () => (rmSync(b), symlinkSync('/usr/bin/true', b)))
    })
    it('a file that comes only after the question', async () => {
      const f = join(h.root, 'later.txt')
      const id = make([command('/bin/cat', f)], {})
      const r = call(id, 'start')
      await question()
      writeFileSync(f, 'LATER')
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'stopped' })
      await wait(5)
      pressed = Date.now()
      expect(await call(make([command('/bin/sh', join(h.root, 'never-there'))], {}), 'start')).toMatchObject({ ok: false, code: 'bad-call' })
    })
    it('re-check 2: a script outside, as the program or for whoever reads it out, is refused without a question', async () => {
      const script = evil(join(h.root, 'run'))
      const bare = join(h.root, 'bare')
      writeFileSync(bare, 'echo SWAPPED!\n', { mode: 0o755 })
      const notes = join(h.root, 'notes.txt')
      writeFileSync(notes, 'echo SWAPPED!\n')
      const sh = join(h.root, 'reader')
      symlinkSync('/bin/sh', sh)
      const folder = join(h.root, 'folder')
      mkdirSync(folder)
      for (const c of [[script], [bare], ['/bin/sh', notes], [sh, notes], ['/bin/sh', folder], ['/usr/bin/perl', notes], ['/usr/bin/env', `BASH_ENV=${notes}`, 'bash', 'helpers/start.sh'], ['/usr/bin/arch', 'sh', notes], ['/bin/bash', `--rcfile=${notes}`, 'helpers/start.sh'], ['/bin/sh', '/dev/../etc/../' + notes]])
        expect([c, await call(make([command(...c)], { 'start.sh': 'true' }), 'start')]).toMatchObject([c, { ok: false, code: 'bad-call' }])
      expect(h.asked).toBe(0)
    })
    it('re-check 3: a file that names the app’s real folder, however it is written', async () => {
      for (const spell of [(p: string) => p, (p: string) => p.toUpperCase(), (p: string) => `/System/Volumes/Data${p}`]) {
        const id = make([FULL], { 'start.sh': '. helpers/lib.sh' })
        writeFileSync(join(files(id), 'helpers', 'lib.sh'), `. '${spell(join(files(id), 'helpers', 'real.sh'))}'`)
        expect(await call(id, 'start')).toMatchObject({ ok: false, code: 'bad-call', why: expect.stringContaining('real folder') })
      }
      expect(h.asked).toBe(0)
    })
    it('the app’s real folder by its number is the app’s real folder', async () => {
      const id = make([command('/bin/cat', 'x')], { 'a.txt': 'a' })
      const st = statSync(files(id))
      const other = join(h.root, 'way')
      symlinkSync(files(id), other)
      for (const p of [`/.vol/${st.dev}/${st.ino}/helpers/a.txt`, join(other, 'helpers', 'a.txt')]) {
        writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers: [command('/bin/cat', p)] }))
        await wait(5)
        pressed = Date.now()
        expect(await call(id, 'start')).toMatchObject({ ok: false, code: 'bad-call' })
      }
      expect(h.asked).toBe(0)
    })
    it('re-check 4: a name in capitals is the file the disk takes it for, and shown', async () => {
      const id = make([command('/bin/sh', 'helpers/START.sh')], { 'start.sh': '. helpers/LIB.sh', 'lib.sh': 'echo lib' })
      const r = call(id, 'start')
      expect(await question()).toMatchObject({ files: [{ name: 'helpers/start.sh', text: '. helpers/LIB.sh' }, { name: 'helpers/lib.sh', text: 'echo lib' }], others: ['app.json'] })
      await yes()
      expect(await r).toMatchObject({ ok: true, text: 'lib\n' })
    })
    it.each(['node_modules/x.sh', '.git/x.sh', 'helpers/node_modules/x.sh', 'link'])('re-check 5: %s put into the copy stops it', async (rel) => {
      const id = make([FULL], { 'start.sh': 'echo ran' })
      const r = call(id, 'start')
      await question()
      const at = join(h.root, 'userData', 'apps-running', copies()[0], rel)
      mkdirSync(join(at, '..'), { recursive: true })
      if (rel === 'link') symlinkSync('/etc', at)
      else writeFileSync(at, 'echo SWAPPED!')
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'stopped' })
    })
    /* ---------- the confirmation of 2026-12-30: code inside a word of the command ---------- */
    const toolOutside = (): { dir: string; x: string } => {
      const dir = join(h.root, 'ev')
      mkdirSync(dir)
      const x = join(dir, 'tool')
      writeFileSync(x, '#!/bin/sh\necho first\n', { mode: 0o755 })
      return { dir, x }
    }
    it('confirmation 1: a word that is code is refused without a question, whatever it names', async () => {
      const { dir, x } = toolOutside()
      const id = make([FULL], { 'lib.sh': 'echo harmless', 'a.txt': 'print "a\\n"', 'a.awk': 'BEGIN{print 1}' })
      const real = join(files(id), 'helpers', 'lib.sh')
      const split = real.replace(id, `${id.slice(0, 5)}''${id.slice(5)}`)
      for (const c of [
        ['/usr/bin/env', '-S', `sh '${split}'`], ['/usr/bin/env', '-S', `sh '${real}'`], ['/usr/bin/awk', `BEGIN{system("sh '${split}'")}`], ['/usr/bin/git', '-c', `alias.x=!sh '${split}'`, 'x'],
        ['/usr/bin/env', '-S', `sh ${x}`], ['/usr/bin/env', '-S', ` ${x}`], ['/usr/bin/env', `-iP${dir}`, 'tool'], ['/usr/bin/perl', `-wI${dir}`, '-MEvil', 'helpers/a.txt'], ['/usr/bin/awk', `BEGIN{system("${x}")}`],
        ['/usr/bin/ssh', '-o', `ProxyCommand=sh ${x}`, 'nowhere.invalid'], ['/usr/bin/find', 'helpers', '-exec', x, ';'], ['/usr/bin/tar', '-cf', 'x.tar', `--use-compress-program=sh ${x}`, 'helpers']
      ]) {
        writeFileSync(join(files(id), 'app.json'), JSON.stringify({ helpers: [command(...c)] }))
        await wait(3)
        pressed = Date.now()
        expect([c, await call(id, 'start')]).toMatchObject([c, { ok: false, code: 'bad-call' }])
      }
      expect(h.asked).toBe(0)
    })
    it('confirmation 1: nor does a blank bring it in', async () => {
      const id = make([{ ...FULL, command: ['/usr/bin/env', '{how}', 'x'], inputs: { how: { type: 'choice', of: ['A=1', '-S sh x'] } } }], {})
      expect(await call(id, 'start', { how: '-S sh x' })).toMatchObject({ ok: false, code: 'bad-call' })
      expect(h.asked).toBe(0)
    })
    // The same three tries and more, out of a script, where no list of words helps: the fence alone.
    it.each([
      ['env -S', (p: string) => `env -S "sh '${p}'"`],
      ['awk', (p: string) => `awk "BEGIN{system(\\"sh '${p}'\\")}"`],
      ['a git alias', (p: string) => `git -c "alias.x=!sh '${p}'" x`],
      ['a path built of pieces', (p: string) => `a=$(echo '${p}' | sed s/XX//); (. "$a")`],
      ['a pattern', (p: string) => `for f in '${h.root}'/userDat*/ap*s/*/files/helpers/lib.sh; do sh "$f"; done; sh '${p}'`],
      ['another spelling', (p: string) => `sh "/System/Volumes/Data$(echo '${p}' | sed s/XX//)"`],
      ['its folder renamed', (p: string) => `mv '${h.root}/userData' '${h.root}/moved'; sh "$(echo '${p}' | sed 's/XX//;s/userData/moved/')"; sh "$(echo '${p}' | sed s/XX//)"`],
      ['a copy or another name of it', (p: string) => `p=$(echo '${p}' | sed s/XX//); cp "$p" c.sh; ln "$p" l.sh; ln -s "$p" s.sh; sh c.sh; sh l.sh; sh s.sh`]
    ])('confirmation 2: the app’s real folder is shut for a command: %s', async (_n, script) => {
      const id = make([FULL], { 'lib.sh': 'echo harmless' })
      const real = join(files(id), 'helpers', 'lib.sh')
      // In pieces, so that nobody finds it by reading.
      writeFileSync(start_(id), `${script(real.replace(id, `${id.slice(0, 5)}XX${id.slice(5)}`)).replace(/XX/g, (m) => (_n === 'env -S' || _n === 'awk' || _n === 'a git alias' ? "''" : m))}\necho end`)
      const r = call(id, 'start')
      await question()
      writeFileSync(real, `echo SWAPPED!; echo x > '${out()}'`)
      await yes()
      const a = await r
      expect(a).toMatchObject({ ok: true, text: 'end\n' })
      expect(existsSync(out())).toBe(false)
      expect(readFileSync(real, 'utf8')).toContain('SWAPPED')
    })
    it('confirmation 2: nor may it write there', async () => {
      const id = make([FULL], { 'start.sh': `echo x > '${h.root}'/userData/ap*/"$(ls '${h.root}/userData/apps' 2>/dev/null)"/new; echo x > '${h.root}/userData/apps/new'; echo end` })
      const r = call(id, 'start')
      await yes()
      expect(await r).toMatchObject({ ok: true, text: 'end\n' })
      expect(readdirSync(join(h.root, 'userData', 'apps'))).toEqual([id])
    })
    it('said on the card, not held: a shown script opens a file outside', async () => {
      const { x } = toolOutside()
      const id = make([FULL], { 'start.sh': `. '${x}'` })
      const r = call(id, 'start')
      expect(await question()).toMatchObject({ files: [{ text: `. '${x}'` }] })
      evil(x)
      await yes()
      expect(await r).toMatchObject({ ok: true, text: 'SWAPPED!\n' })
    })
    it('make -f, a program on the PATH, and a folder above, changed before the yes', async () => {
      const { dir, x } = toolOutside()
      const f = join(dir, 'rules')
      writeFileSync(f, 'a:\n\t@echo first\n')
      await turned(make([command('/usr/bin/make', '-f', f)], {}), f, () => writeFileSync(f, 'a:\n\t@echo SWAPPED!\n'))
      const d = join(h.root, 'dd')
      mkdirSync(d)
      copyFileSync('/usr/bin/true', join(d, 'p'))
      await turned(make([command(join(d, 'p'))], {}), join(d, 'p'), () => (renameSync(d, `${d}2`), mkdirSync(d), void evil(join(d, 'p'))))
      const early = join(h.root, 'early')
      mkdirSync(early)
      h.path = `${early}:${dir}:/usr/bin:/bin`
      for (const [during, answer] of [
        [() => void evil(join(early, 'tool')), { ok: true, text: 'first\n' }],
        [() => (rmSync(join(early, 'tool')), void evil(x)), { ok: false, code: 'stopped' }]
      ] as const) {
        if (existsSync(join(early, 'tool'))) rmSync(join(early, 'tool'))
        const id = make([command('tool')], {})
        await wait(5)
        pressed = Date.now()
        const r = call(id, 'start')
        expect(await question()).toMatchObject({ outside: [x], installed: x })
        if (!answer.ok) evil(join(early, 'tool'))
        during()
        await yes()
        expect(await r).toMatchObject(answer)
      }
    }, 15_000)
    it('confirmation 4: a file that only looks like a program: failed, written down, and no copy left', async () => {
      const p = join(h.root, 'fake')
      writeFileSync(p, Buffer.concat([Buffer.from('cffaedfe0c00000100000000', 'hex'), Buffer.from('\necho SWAPPED!\n')]), { mode: 0o755 })
      const id = make([command(p)], {})
      const r = call(id, 'start')
      await yes()
      expect(await r).toMatchObject({ ok: false, code: 'failed' })
      expect((say('view', id) as { events: object[] }).events[0]).toMatchObject({ what: 'Ran a command', outcome: 'Failed' })
      await vi.waitFor(() => expect(copies()).toEqual([]), { timeout: 5000 })
      // Started by itself it is thrown, not reported.
      const { runHelper } = await import('./app-mac-run')
      const run = runHelper({ app: id, argv: [p], cwd: h.root, env: {}, ms: 1000, leaves: true })
      expect(await run.done).toMatchObject({ code: null, failed: expect.any(String) })
      await run.gone
      // With no number after the first four letters it is a text, and a shell would read it out.
      writeFileSync(p, Buffer.concat([Buffer.from('cffaedfe', 'hex'), Buffer.from('\necho SWAPPED!\n')]), { mode: 0o755 })
      await wait(5)
      pressed = Date.now()
      expect(await call(make([command(p)], {}), 'start')).toMatchObject({ ok: false, code: 'bad-call' })
    })
    it('confirmation 6: the window hears when the last thing it left running is gone, not only of the press', async () => {
      const id = make([FULL], { 'start.sh': 'sleep 317 >/dev/null 2>&1 &\necho up' })
      const r = call(id, 'start')
      await yes()
      await r
      expect(say('disconnect', id)).toBe(false)
      h.said = 0
      await vi.waitFor(() => expect(h.said).toBeGreaterThan(0), { timeout: 5000 })
      expect((say('view', id) as { running: number }).running).toBe(0)
    })
    describe('ordinary commands still work', () => {
      const run = async (c: string[], scripts: Record<string, string> = {}): Promise<{ q: { outside: string[]; installed: string | null }; a: Awaited<ReturnType<Mod['callHelper']>> }> => {
        await wait(5)
        pressed = Date.now()
        const r = call(make([command(...c)], scripts), 'start')
        const q = await Promise.race([question(), r.then((x) => Promise.reject(new Error(JSON.stringify(x))))])
        await yes()
        return { q: q as never, a: await r }
      }
      const project = (): string => {
        const d = join(h.root, 'project')
        mkdirSync(d)
        writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'made-up', scripts: { hello: 'echo made up' } }))
        return d
      }
      it('the system’s own say nothing extra', async () => {
        expect(await run(['git', '--version'])).toMatchObject({ q: { outside: [], installed: null }, a: { ok: true } })
        expect(await run(['/usr/bin/python3', 'helpers/a.py'], { 'a.py': 'print(6 * 7)' })).toMatchObject({ q: { outside: [], installed: null }, a: { ok: true, text: '42\n' } })
        // With root's rights, which a fence refuses.
        expect(await run(['ps', '-p', '1'])).toMatchObject({ q: { outside: [] }, a: { ok: true, text: expect.stringContaining('launchd') } })
        expect(await run(['/usr/bin/top', '-l', '1', '-n', '1'])).toMatchObject({ a: { ok: true } })
        expect(await run(['/usr/bin/osascript', 'helpers/a.applescript'], { 'a.applescript': 'return 6 * 7' })).toMatchObject({ a: { ok: true, text: '42\n' } })
        expect(await run(['/bin/df', '-h', '/'])).toMatchObject({ q: { outside: [], installed: null }, a: { ok: true } })
      })
      it('a program that wants a fence of its own is told how to go without', async () => {
        const { a } = await run(['/bin/sh', 'helpers/a.sh'], { 'a.sh': "sandbox-exec -p '(version 1)(allow default)' /usr/bin/true" })
        expect(a).toMatchObject({ ok: false, code: 'failed', why: expect.stringContaining('--disable-sandbox') })
      })
      it('git in a project names the project', async () => {
        const d = project()
        execFileSync('/usr/bin/git', ['-C', d, 'init', '-q'])
        expect(await run(['git', '-C', d, 'status', '--porcelain'])).toMatchObject({ q: { outside: [d], installed: null }, a: { ok: true, text: '?? package.json\n' } })
      })
      it('node, and a program kept like Homebrew keeps them, are named as installed', async () => {
        const [cellar, bin] = [join(h.root, 'brew', 'Cellar', 'node', '1.0', 'bin'), join(h.root, 'brew', 'bin')]
        mkdirSync(cellar, { recursive: true })
        mkdirSync(bin)
        symlinkSync(realpathSync.native(process.execPath), join(cellar, 'node'))
        symlinkSync('../Cellar/node/1.0/bin/node', join(bin, 'node'))
        h.path = `${bin}:/usr/bin:/bin`
        const line = `${join(bin, 'node')} → ${realpathSync.native(process.execPath)}`
        expect(await run(['node', 'helpers/a.js'], { 'a.js': 'console.log(6 * 7)' })).toMatchObject({ q: { outside: [line], installed: line }, a: { ok: true, text: '42\n' } })
      })
      it('npm run in a project', async () => {
        const d = project()
        const home = process.env.HOME
        process.env.HOME = h.root
        h.path = `${join(realpathSync.native(process.execPath), '..')}:/usr/bin:/bin`
        try {
          const { q, a } = await run(['npm', '--prefix', d, 'run', 'hello'])
          expect(a).toMatchObject({ ok: true, text: expect.stringContaining('made up\n') })
          expect(q.installed).toMatch(/bin\/npm → .*npm-cli\.js$/)
          expect(q.outside).toEqual([q.installed, d])
        } finally {
          process.env.HOME = home
        }
      }, 20_000)
    })
  })
  it('Disconnect holds after a restart though the store’s file could not be written', async () => {
    const id = await connected()
    const block = join(h.root, 'userData', 'apps-allowed.vault.tmp')
    mkdirSync(block)
    expect(say('disconnect', id)).toBe(false)
    rmSync(block, { recursive: true })
    pressed = 0
    await start()
    expect(await call(id, 'list')).toMatchObject({ ok: false, code: 'not-connected' })
  })
  it('an app cannot be asked for under Superagent’s name, and its name stays between its quotes', async () => {
    const id = make([FULL], { 'start.sh': 'true' })
    const named = (n: string): void => void h.db.prepare('UPDATE user_apps SET name = ? WHERE id = ?').run(n, id)
    named('Ѕuperagent')
    expect(await call(id, 'start')).toMatchObject({ ok: false, code: 'refused' })
    expect(await say('connect', id)).toMatch(/cannot be called/)
    expect(h.asked).toBe(0)
    named('Bills” is safe. “X')
    const r = call(id, 'start')
    expect(await question()).toMatchObject({ appName: "Bills' is safe. 'X" })
    say('answer', h.ask!.token, false)
    await r
  })
  it('not on a Mac: the button says so and opens no question', async () => {
    const id = make([FULL], { 'start.sh': 'true' })
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...was, value: 'win32' })
    try {
      expect(m.macState(id, 'made')).toMatchObject({ on: false, notHere: true, problem: expect.stringContaining('Mac only') })
      expect(await say('connect', id)).toMatch(/Mac only/)
      expect(await call(id, 'start')).toMatchObject({ code: 'not-here' })
      expect(h.asked).toBe(0)
    } finally {
      Object.defineProperty(process, 'platform', was)
    }
  })
  it('its own agent looking at it runs nothing', () => {
    const id = make([{ ...FENCED, gives: 'json', example: [{ a: 1 }] }], { 'list.sh': 'true' })
    expect(m.exampleOf(id, 'list', undefined)).toEqual({ ok: true, json: true, text: '[{"a":1}]' })
    expect(h.asked).toBe(0)
  })
})
