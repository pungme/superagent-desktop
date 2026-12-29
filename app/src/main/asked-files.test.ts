import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const h = vi.hoisted(() => ({ opened: 0, answer: 'once' as string, onOpen: (): void => {} }))
vi.mock('./store', () => ({ getChatIdBySession: () => undefined }))
vi.mock('./util', () => ({ broadcastToWindows: () => {} }))

import { attachmentMarks, changedSince, fileMark, filesNamed, namedPaths } from './asked-files'
import { commandHash } from './key-run'
import { askAgain, askSecure, dropSecureAsks, type Question } from './secure-ask'
import { cardText, toolPreview } from './guardrail'

const dir = mkdtempSync(join(tmpdir(), 'sa-asked-'))
afterAll(() => rmSync(dir, { recursive: true }))
beforeEach(() => void (h.opened = 0))

it('a yes to a command is a yes to the files it names, as they were', () => {
  const script = join(dir, 'deploy.js')
  const conf = join(dir, 'conf')
  mkdirSync(conf)
  writeFileSync(script, 'ok')
  writeFileSync(join(conf, 'a.yaml'), 'a: 1')
  symlinkSync(dir, join(conf, 'round'))
  const forms = [['node', 'deploy.js'], ['kubectl', '-f' + script], ['curl', '-d', '@' + script], ['x', `--file=${script}`], ['k', 'apply', '-f', conf]]
  for (const argv of forms) {
    const cmd = [{ argv, path: '/bin/ls' }]
    const before = commandHash(cmd, [], dir)
    expect(commandHash(cmd, [], dir)).toBe(before)
    appendFileSync(argv.includes(conf) ? join(conf, 'a.yaml') : script, '!')
    expect(commandHash(cmd, [], dir), argv.join(' ')).not.toBe(before)
  }
})

it('a later step refuses a file that changed, and not one an earlier step wrote', () => {
  const f = join(dir, 'x.json')
  const fresh = join(dir, 'made-by-step-one.json')
  writeFileSync(f, '1')
  const was = filesNamed([{ argv: ['t', f, fresh] }], null)
  writeFileSync(fresh, 'new')
  expect(changedSince(was)).toBeNull()
  writeFileSync(f, '2')
  expect(changedSince(was)).toBe(f)
  expect(fileMark(join(dir, 'nothing'))).toBe('none')
})

it('an email’s mark follows what its files hold', () => {
  const f = join(dir, 'report.pdf')
  writeFileSync(f, 'one')
  const m = attachmentMarks({ attachments: [f] })
  expect(attachmentMarks({ attachments: [f] })).toBe(m)
  writeFileSync(f, 'two')
  expect(attachmentMarks({ attachments: [f] })).not.toBe(m)
  expect(attachmentMarks({})).toBe('')
})

it('Stop takes back the open question, the unused yes and what could be shown again', async () => {
  let end: (a: 'once' | 'expired') => void = () => {}
  const q = (chatId: string, mark: string): Question => ({
    chatId,
    workspaceId: 'w',
    mark,
    about: 'x',
    thenCall: '',
    open: (signal, life) => {
      h.opened++
      life.onOpen?.(`gate-${mark}`)
      return new Promise((r) => {
        end = r
        signal.addEventListener('abort', () => r('expired'))
      })
    }
  })
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  const go = new AbortController().signal
  // Open: gone, and the same call asks anew instead of joining it.
  const a = askSecure(q('c1', 'one'), go, 60_000)
  dropSecureAsks('c1')
  expect(await a).toBe('cancelled')
  expect(askAgain('gate-one', true)).toBe('gone')
  // A yes nobody used yet.
  expect(await askSecure(q('c1', 'two'), go, 1)).toBe('waiting')
  end('once')
  await tick()
  dropSecureAsks('c1')
  const before = h.opened
  expect(await askSecure(q('c1', 'two'), go, 1)).toBe('waiting')
  expect(h.opened).toBe(before + 1)
  // Ran out.
  end('expired')
  await tick()
  dropSecureAsks('c1')
  expect(askAgain('gate-two', true)).toBe('gone')
})

it('nothing on a card is hidden or turned round', () => {
  const cp = [0x115f, 0x1160, 0x3164, 0xffa0, 0x34f, 0x180e, 0xfe0f, 0xe0041, 0x2800, 0xa0, 0x202e, 0x2066, 0x200b, 0x0d]
  for (const n of cp) {
    const out = toolPreview('Bash', { command: `echo a${String.fromCodePoint(n)}b\n\tls` })
    expect(out).not.toContain(String.fromCodePoint(n))
    expect(out).toMatch(/^echo a\\u.+b\n\tls$/)
    expect(cardText('Bash', out)).toBe(out)
  }
  // What people write in their own language stays as it is.
  for (const s of ['grüße 日本語 한국어 مرحبا', 'echo "é"']) expect(cardText('Bash', s)).toBe(s)
  const mail = 'mcp__cove-browser__mail_send'
  expect(cardText(mail, 'Hi ❤️ 👩‍💻\r\nBye')).toBe('Hi ❤️ 👩‍💻\nBye')
  expect(cardText(mail, 'pay\u202e 01')).toContain('\\u202e')
})

// Re-review 2026-12-27: "docker build ." read the whole project, and refused one with over 20,000 files.
it('"." is not every file of the project, what the tool runs by default still counts', () => {
  const d = mkdtempSync(join(dir, 'big-'))
  for (let i = 0; i < 50; i++) writeFileSync(join(d, 'f' + i), '')
  const forms = [['docker', 'build', '.'], ['aws', 's3', 'sync', './', 's3://b'], ['x', '--dir=.'], ['x', d]]
  for (const argv of forms) expect(namedPaths(argv, d), argv.join(' ')).not.toContain(d)
  const was = filesNamed([{ argv: forms[0] }], d)
  writeFileSync(join(d, 'f0'), 'other')
  expect(changedSince(was)).toBeNull()
  writeFileSync(join(d, 'Dockerfile'), 'FROM a')
  const before = JSON.stringify([...filesNamed([{ argv: forms[0] }], d)])
  writeFileSync(join(d, 'Dockerfile'), 'FROM b')
  expect(JSON.stringify([...filesNamed([{ argv: forms[0] }], d)])).not.toBe(before)
  // A folder inside it, by name, is read as before.
  mkdirSync(join(d, 'k8s'))
  writeFileSync(join(d, 'k8s', 'a.yaml'), '1')
  const k = filesNamed([{ argv: ['kubectl', 'apply', '-f', './k8s'] }], d)
  writeFileSync(join(d, 'k8s', 'a.yaml'), '2')
  expect(changedSince(k)).toBe(join(d, 'k8s'))
})
