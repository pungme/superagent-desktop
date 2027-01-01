import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ kv: new Map<string, string>(), exec: vi.fn() }))
vi.mock('./store', () => ({
  kvGet: (key: string) => h.kv.get(key),
  kvSet: (key: string, value: string) => h.kv.set(key, value)
}))
vi.mock('child_process', () => ({ execFile: h.exec }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, shell: { openExternal: vi.fn() } }))
import { callMail, connectMail, disconnectMail, mailConnected, mailStatus } from './mail'
import { COMPOSE_SCRIPT, MAIL_SCRIPT } from './mail-script'

/** A stand-in for Mail: composing stores a draft, findDrafts reads them back. */
function fakeMail(opts: { drop?: boolean } = {}): { drafts: Record<string, unknown>[] } {
  const state = { drafts: [] as Record<string, unknown>[] }
  h.exec.mockImplementation((_p, args: string[], _o, cb) => {
    if (args[1] === COMPOSE_SCRIPT) {
      if (!opts.drop)
        state.drafts.push({
          id: state.drafts.length + 100,
          subject: args[3],
          sender: args[10] ? `Name <${args[10]}>` : 'Default <default@example.invalid>',
          to: args[6].split('\n').map((a) => a.toLowerCase()),
          mailbox: 'Drafts',
          account: 'Acct',
          accountEmails: [args[10] || 'default@example.invalid'],
          content: args[4]
        })
      return cb(null, '{"saved":true,"sent":false,"attachments":0,"strayWindowsClosed":0}', '')
    }
    if (args[3] === MAIL_SCRIPT && JSON.parse(args[4]).op === 'findDrafts')
      return cb(
        null,
        JSON.stringify({
          drafts: state.drafts,
          signature: JSON.parse(args[4]).signature ? '-- Sig text' : null
        }),
        ''
      )
    return cb(null, '{"ok":true}', '')
  })
  return state
}
const composeCalls = (): string[][] =>
  h.exec.mock.calls.map((c) => c[1] as string[]).filter((a) => a[1] === COMPOSE_SCRIPT)

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  h.kv.clear()
  h.exec.mockReset()
  h.exec.mockImplementation((_path, _args, _options, cb) => cb(null, '{"ok":true}', ''))
})

afterEach(() => vi.unstubAllGlobals())

describe('Apple Mail access', () => {
  it('does not probe Mail on status or while disconnected', async () => {
    expect(mailStatus()).toEqual({ supported: true, connected: false })
    await expect(callMail('accounts', {})).rejects.toThrow('disconnected')
    expect(h.exec).not.toHaveBeenCalled()
  })
  it('only persists consent after a successful probe; disconnect blocks old callers', async () => {
    await connectMail()
    expect(mailConnected()).toBe(true)
    await callMail('accounts', {})
    disconnectMail()
    await expect(callMail('read', {})).rejects.toThrow('disconnected')
    expect(h.exec).toHaveBeenCalledTimes(2)
  })
  it('handles denied permission without leaking the command or data', async () => {
    h.exec.mockImplementation((_p, _a, _o, cb) =>
      cb(new Error('PRIVATE BODY'), '', 'Not authorized (-1743)')
    )
    const status = await connectMail()
    expect(status.connected).toBe(false)
    expect(status.error).toContain('Automation')
    expect(status.error).not.toContain('PRIVATE')
  })
  it('revocation invalidates persisted consent', async () => {
    await connectMail()
    h.exec.mockImplementation((_p, _a, _o, cb) => cb(new Error('denied'), '', '-1743'))
    await expect(callMail('accounts', {})).rejects.toThrow('permission was denied')
    expect(mailConnected()).toBe(false)
  })
  it('passes hostile text only as JSON argv and bounds search and read requests', async () => {
    await connectMail()
    const query = '"; doShellScript("touch /tmp/pwn"); // $(bad)'
    await callMail('search', { query })
    const [, args] = h.exec.mock.calls.at(-1)!
    expect(args[3]).toBe(MAIL_SCRIPT)
    expect(JSON.parse(args[4])).toMatchObject({ query, limit: 20, offset: 0 })
    await expect(callMail('search', { limit: 1000 })).rejects.toThrow()
    await expect(callMail('search', { accountId: 'x' })).rejects.toThrow('both')
    await expect(
      callMail('read', { accountId: 'x', mailboxPath: ['Inbox'], messageId: 1, maxChars: 999999 })
    ).rejects.toThrow()
  })
  it('validates drafts and sends, and attaches only real files', async () => {
    fakeMail()
    await connectMail()
    await callMail('draft', {
      to: ['a@example.com', 'b@example.com'],
      cc: ['c@example.com'],
      subject: 'Hi',
      body: 'hello',
      html: '<p><b>hello</b></p>'
    })
    // Written through the AppleScript, its input as plain argv strings:
    // op, subject, body, html, then newline-separated to, cc, bcc, files, then the from address.
    const args = composeCalls().at(-1)!
    expect(args[0]).toBe('-e')
    expect(args[1]).toBe(COMPOSE_SCRIPT)
    expect(args.slice(2)).toEqual([
      'draft',
      'Hi',
      'hello',
      '<p><b>hello</b></p>',
      'a@example.com\nb@example.com',
      'c@example.com',
      '',
      '',
      ''
    ])
    // From another account: its address goes through as the last argument.
    await callMail('draft', {
      to: ['a@example.com'],
      subject: 'Hi',
      body: 'b',
      from: 'work@example.com'
    })
    expect(composeCalls().at(-1)![10]).toBe('work@example.com')
    await expect(callMail('draft', { to: ['bad'], subject: '', body: '' })).rejects.toThrow()
    // Sending is its own operation, whose approval is asked in mail-tools.
    const file = join(mkdtempSync(join(tmpdir(), 'mail-att-')), 'signature.html')
    writeFileSync(file, '<p>hi</p>')
    await callMail('send', { to: ['a@example.com'], subject: 'Hi', body: 'b', attachments: [file] })
    const sent = h.exec.mock.calls.at(-1)![1] as string[]
    expect(sent[2]).toBe('send')
    expect(sent[9]).toBe(file)
    await expect(
      callMail('send', {
        to: ['a@example.com'],
        subject: 'Hi',
        body: 'b',
        attachments: ['/no/such/file']
      })
    ).rejects.toThrow('No such file')
    await expect(
      callMail('send', {
        to: ['a@example.com'],
        subject: 'Hi',
        body: 'b',
        attachments: ['relative.txt']
      })
    ).rejects.toThrow('absolute path')
  })
  it('writes every draft with the invisible-message script, so no compose window opens', async () => {
    fakeMail()
    await connectMail()
    await callMail('draft', {
      to: ['a@example.com'],
      cc: ['c@example.com'],
      subject: 'Hi & bye',
      body: 'line one\nline two',
      from: 'work@example.com',
      signature: 'Sig'
    })
    const args = composeCalls().at(-1)!
    expect(args[1]).toBe(COMPOSE_SCRIPT)
    expect(args.slice(2)).toEqual([
      'draft',
      'Hi & bye',
      'line one\nline two\n\n-- Sig text',
      '',
      'a@example.com',
      'c@example.com',
      '',
      '',
      'work@example.com'
    ])
  })
  it('returns the proof read back from Drafts, and one draft for a repeated request', async () => {
    const mail = fakeMail()
    await connectMail()
    const msg = { to: ['dup@example.com'], subject: 'Dup', body: 'same' }
    const [a, b] = (await Promise.all([callMail('draft', msg), callMail('draft', msg)])) as {
      verified: boolean
      draft: { id: number }
      duplicate?: boolean
    }[]
    await callMail('draft', msg)
    expect(composeCalls().length).toBe(1)
    expect(mail.drafts.length).toBe(1)
    expect(a).toMatchObject({ saved: true, verified: true, draft: { id: 100, mailbox: 'Drafts' } })
    expect(b.duplicate).toBe(true)
  })
  it('creates nothing for a missing or invalid recipient, and names the problem', async () => {
    fakeMail()
    await connectMail()
    await expect(callMail('draft', { to: [], subject: 'x', body: 'y' })).rejects.toThrow(
      'No recipient'
    )
    await expect(callMail('draft', { to: ['nobody'], subject: 'x', body: 'y' })).rejects.toThrow(
      'not a valid email'
    )
    await expect(callMail('send', { to: [''], subject: 'x', body: 'y' })).rejects.toThrow(
      'No recipient'
    )
    expect(composeCalls().length).toBe(0)
  })
  it('says NOT SAVED when Mail reports success but the draft is not in Drafts', async () => {
    fakeMail({ drop: true })
    await connectMail()
    vi.useFakeTimers()
    const p = callMail('draft', { to: ['a@example.invalid'], subject: 'Lost', body: 'b' })
    const check = expect(p).rejects.toThrow('NOT SAVED')
    await vi.runAllTimersAsync()
    await check
    vi.useRealTimers()
  })
  it('reports a batch per draft: some ok, some failed', async () => {
    fakeMail()
    await connectMail()
    const r = (await callMail('draftMany', {
      drafts: [
        { to: ['a@example.invalid'], subject: 'One', body: 'b' },
        { to: [], subject: 'Two', body: 'b' },
        { to: ['c@example.invalid'], subject: 'Three', body: 'b', attachments: ['/no/such/file'] }
      ]
    })) as {
      total: number
      saved: number
      failed: number
      items: { ok: boolean; error?: string }[]
    }
    expect([r.total, r.saved, r.failed]).toEqual([3, 1, 2])
    expect(r.items.map((i) => i.ok)).toEqual([true, false, false])
    expect(r.items[1].error).toContain('No recipient')
    expect(r.items[2].error).toContain('No such file')
  })
  it('does not reconnect when a pending permission probe finishes after disconnect', async () => {
    let finish!: (error: null, stdout: string, stderr: string) => void
    h.exec.mockImplementation((_p, _a, _o, cb) => {
      finish = cb
    })
    const pending = connectMail()
    disconnectMail()
    finish(null, '{}', '')
    expect((await pending).connected).toBe(false)
  })
  it('discards results that finish after disconnect', async () => {
    await connectMail()
    let finish!: (error: null, stdout: string, stderr: string) => void
    h.exec.mockImplementation((_p, _a, _o, cb) => {
      finish = cb
    })
    const pending = callMail('accounts', {})
    disconnectMail()
    finish(null, '{"private":"mail"}', '')
    await expect(pending).rejects.toThrow('discarded')
  })
  it('does not invoke Apple automation on other operating systems', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    expect((await connectMail()).supported).toBe(false)
    expect(h.exec).not.toHaveBeenCalled()
  })
})

it('does not let an old denied request revoke a newer successful connection', async () => {
  await connectMail()
  let denyOld!: (error: Error, stdout: string, stderr: string) => void
  h.exec.mockImplementationOnce((_p, _a, _o, cb) => {
    denyOld = cb
  })
  const old = callMail('accounts', {})
  disconnectMail()
  await connectMail()
  denyOld(new Error('denied'), '', '-1743')
  await expect(old).rejects.toThrow('permission was denied')
  expect(mailConnected()).toBe(true)
})

it('gives a person time to answer the native prompt, without claiming a draft was saved', async () => {
  h.exec.mockImplementation((_p, _a, options, cb) => {
    expect(options.timeout).toBe(120000)
    cb(Object.assign(new Error('timeout'), { killed: true }), '', '')
  })
  const status = await connectMail()
  expect(status.connected).toBe(false)
  expect(status.error).toContain('permission prompt')
  expect(status.error).not.toContain('draft')
})

it('retries a slow read once with a longer limit, and names the timeout', async () => {
  await connectMail()
  const limits: number[] = []
  h.exec.mockImplementation((_p, _a, options, cb) => {
    limits.push(options.timeout)
    cb(Object.assign(new Error('timeout'), { killed: true }), '', '')
  })
  await expect(callMail('accounts', {})).rejects.toThrow('timeout')
  expect(limits).toEqual([30000, 60000])
  // A draft whose read-back cannot run is not reported saved.
  await expect(
    callMail('draft', { to: ['test@example.invalid'], subject: 'test', body: 'test' })
  ).rejects.toThrow('NOT SAVED')
})

describe('which Mail a test copy talks to (ee1)', () => {
  const env = process.env
  afterEach(() => vi.resetModules())
  /** The program that was called for a question; undefined: none, so the made-up mailbox answered. */
  const asked = async (more: Record<string, string>, source: boolean): Promise<string | undefined> => {
    vi.resetModules()
    vi.stubGlobal('process', { ...process, platform: 'darwin', defaultApp: source, env: { ...env, COVE_E2E_QUIET: undefined, COVE_E2E_MAIL: undefined, COVE_E2E_MAILBOX: undefined, COVE_USER_DATA: undefined, ...more } })
    h.exec.mockReset().mockImplementation((_p, _a, _o, cb) => cb(null, '{"ok":true}', ''))
    await (await import('./mail')).connectMail().catch(() => undefined)
    return h.exec.mock.calls[0]?.[0] as string | undefined
  }
  const QUIET = { COVE_E2E_QUIET: '1', COVE_USER_DATA: '/made-up' }
  it('never the real one, packaged or not', async () => {
    expect(await asked({ ...QUIET, COVE_E2E_MAIL: '/stand-in' }, true)).toBe('/stand-in')
    expect(await asked({ ...QUIET, COVE_E2E_MAIL: '/stand-in' }, false)).toBeUndefined()
    expect(await asked(QUIET, true)).toBeUndefined()
    expect(await asked(QUIET, false)).toBeUndefined()
  })
  it('and the person’s own copy talks to Mail as ever', async () => {
    expect(await asked({}, false)).toBe('/usr/bin/osascript')
    expect(await asked({ COVE_E2E_MAIL: '/stand-in' }, false)).toBe('/usr/bin/osascript')
  })
})
