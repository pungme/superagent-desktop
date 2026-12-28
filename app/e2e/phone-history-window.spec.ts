import { test, expect, _electron as electron } from '@playwright/test'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { Sealer, Opener, aadFor, deriveKeys } from '../src/main/companion/crypto'
import type { PairPayload, ServerFrame, WireEvent } from '../src/shared/companion-protocol'

/**
 * A phone pins and edits messages of a chat that is open in the Mac's window (companion/history-rpc.ts,
 * `chat:marked`): the window shows it and does not save its older copy back. The Mac sends in that chat
 * at the same moment: its message stays in the window, in the saved chat and on the phone (2026-12-28; it
 * was gone from all three in 2 of 24 rounds). A stand-in Claude, a local relay and a made-up phone.
 *
 * COVE_APP_OUT runs another build; WINDOW_SHOT=<file.png> keeps a picture of the end.
 */
const PORT = Number(process.env.HISTORY_PORT ?? 8937)
/** How often both send at once; the reviewer's own look took 24. */
const ROUNDS = Number(process.env.HISTORY_ROUNDS ?? 6)
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const note = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, sid, ...o }) + '\\n')
note({ start: true })
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: [] })
let ms = 0
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    const parts = [].concat(m.message.content)
    note({ at: Date.now(), text: parts.map((p) => p.text || (typeof p === 'string' ? p : '')).join(''), images: parts.filter((p) => p.type === 'image').length })
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Looked into it: nothing links the two.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_api_ms: (ms += 900) })
  }
})
process.stdin.on('end', () => process.exit(0))
`

type Got = Record<string, unknown> & { t: string }
type Saved = { kind: string; msg?: { text?: string; pinned?: boolean } }

test.skip(!existsSync(join(relayDir, 'src', 'node.ts')), 'needs the relay repo')

test('pins and edits from a phone in an open window, and nothing sent meanwhile is lost', async () => {
  test.setTimeout(120_000)
  const dir = mkdtempSync(join(tmpdir(), 'cove-phone-history-'))
  await build({
    entryPoints: [join(relayDir, 'src', 'node.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: join(dir, 'relay.cjs'),
    nodePaths: [join(__dirname, '..', 'node_modules')],
    logLevel: 'silent'
  })
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { startRelay } = require(join(dir, 'relay.cjs')) as {
    startRelay: (port: number) => { close: () => void }
  }
  const relay = startRelay(PORT)
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(dir, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e')
  for (const b of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(dir, b), b === 'claude' ? FAKE : '#!/bin/sh\nexit 1\n')
    chmodSync(join(dir, b), 0o755)
  }
  const log = join(dir, 'log')
  const heard = (): string[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .flatMap((l) => (JSON.parse(l) as { text?: string }).text ?? [])
      : []
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_LOG: log,
      COVE_E2E_QUIET: '1',
      COVE_E2E_RELAY: '1',
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_RELAY_URL: `ws://127.0.0.1:${PORT}`,
      COVE_E2E_CLAUDE_BIN: join(dir, 'claude'),
      COVE_E2E_AGY_BIN: join(dir, 'agy'),
      NODE_ENV: 'production'
    } as Record<string, string>
  })
  try {
    const page = await app.firstWindow()
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar')
    await page.click('.sidebar-item:has-text("e2e-project")')
    const box = page.locator('textarea:visible').last()
    const shows = async (): Promise<string[]> =>
      (await page.locator('.easy-msg:visible').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '))
    const say = async (t: string): Promise<void> => {
      const n = (await shows()).filter((m) => m.includes('Looked into it')).length
      await box.fill(t)
      await box.press('Enter')
      await expect
        .poll(async () => (await shows()).filter((m) => m.includes('Looked into it')).length, {
          timeout: 30_000
        })
        .toBe(n + 1)
    }
    await say('first thing')
    await say('second try')

    // The phone.
    const { payload } = (await page.evaluate(() => window.cove.companionPairStart())) as {
      payload: PairPayload
    }
    const keys = deriveKeys(Buffer.from(payload.k, 'base64url'), payload.m)
    const got: Got[] = []
    const connect = async (): Promise<(f: unknown) => void> => {
      const sealer = new Sealer(keys.p2m, aadFor(payload.m, 'p2m'))
      const opener = new Opener(keys.m2p, aadFor(payload.m, 'm2p'))
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/c/${payload.m}`)
      await new Promise((r, no) => (ws.once('message', r), ws.once('error', no)))
      ws.on('message', (d) => {
        const plain = d.toString().startsWith('{') ? null : opener.open(d.toString())
        if (plain) got.push(JSON.parse(plain) as ServerFrame as never)
      })
      return (f) => ws.send(sealer.seal(JSON.stringify(f)))
    }
    const wait = async (ok: (f: Got) => boolean): Promise<Got> => {
      await expect.poll(() => got.some(ok), { timeout: 15_000 }).toBe(true)
      return got.find(ok)!
    }
    let send = await connect()
    send({ t: 'pair', device: { id: 'e2e', name: 'E2E', model: 'iPhone17,1' } })
    await expect
      .poll(
        async () =>
          !!(
            (await page.evaluate(() => window.cove.companionState())) as {
              pairing?: { request?: unknown }
            }
          ).pairing?.request
      )
      .toBe(true)
    await page.evaluate(() => window.cove.companionPairDecide(true))
    const { token } = (await wait((f) => f.t === 'paired')) as unknown as { token: string }
    send = await connect()
    send({ t: 'hello', v: 1, device: 'e2e', token, app: 'ios/2.0', caps: [] })
    const { chats } = (await wait((f) => f.t === 'welcome')) as unknown as {
      chats: { id: string; updatedAt: number }[]
    }
    const chatId = chats.sort((a, b) => b.updatedAt - a.updatedAt)[0].id
    let last = 0
    const start = (method: string, params: object): string => {
      const id = `r${++last}`
      send({ t: 'req', id, method: `history.${method}`, params: { chatId, ...params } })
      return id
    }
    const answer = async (id: string): Promise<{ ok: boolean; result: never }> =>
      (await wait((f) => f.t === 'res' && f.id === id)) as never
    const ask = async (method: string, params: object): Promise<{ ok: boolean; result: never }> =>
      answer(start(method, params))
    /** The chat as a phone that reads it back now has it. */
    const onPhone = async (): Promise<WireEvent[]> =>
      ((await ask('before', { before: 1e6 })).result as { events: WireEvent[] }).events
    const words = (e: WireEvent): string => (e.data as { text?: string }).text ?? ''
    const mine = async (): Promise<string[]> =>
      (await onPhone()).filter((e) => e.data.kind === 'user').map(words)
    const saved = async (): Promise<Saved[]> =>
      JSON.parse((await page.evaluate((i) => window.cove.chatLoad(i), chatId)) ?? '[]') as Saved[]
    const savedWords = async (): Promise<string[]> =>
      (await saved()).flatMap((i) => i.msg?.text ?? [])
    /** What of these is not everywhere. */
    const missing = async (told: string[]): Promise<string[]> => {
      const [inWindow, inSaved, there] = [
        (await shows()).join(' '),
        await savedWords(),
        await mine()
      ]
      return told.filter((t) => !inWindow.includes(t) || !inSaved.includes(t) || !there.includes(t))
    }
    const reply = 'Looked into it: nothing links the two.'

    // Pinned on the phone: the window's strip shows it, and its next saves keep it.
    const firstReply = (await onPhone()).find((e) => e.data.kind === 'assistant')!
    expect(await ask('pin', { seq: firstReply.seq, on: true })).toMatchObject({ ok: true })
    await expect(page.locator('.easy-pins')).toBeVisible()
    await page.waitForTimeout(1500)
    expect((await saved()).filter((i) => i.msg?.pinned)).toHaveLength(1)
    // Unpinned in the window: the phone hears it, and asking then gives the new pins.
    got.length = 0
    await page.locator('.easy-pins-unpin').click()
    await wait((f) => f.t === 'history' && f.chatId === chatId)
    expect((await ask('pins', {})).result).toEqual({ pins: [] })

    // Edited on the phone: the message and its reply go from the window, and stay gone after its saves.
    const second = (await onPhone()).filter((e) => e.data.kind === 'user').at(-1)!
    expect(
      await ask('editResend', { seq: second.seq, text: 'second, better', localId: 'e1' })
    ).toMatchObject({ ok: true })
    await expect
      .poll(savedWords, { timeout: 15_000 })
      .toEqual(['first thing', reply, 'second, better', reply])
    expect((await shows()).join(' ')).not.toContain('second try')

    // The Mac sends while the cut waits to write (another program holds the saved chats' file, so the moment
    // is the same on every Mac): the edited one is not the last any more. Refused, and nothing is gone.
    const edited = (await onPhone()).filter((e) => e.data.kind === 'user').at(-1)!
    await page.waitForTimeout(1200)
    const lock = spawn('/usr/bin/sqlite3', [join(data, 'transcripts.sqlite')])
    const locked = new Promise((r) => lock.stdout.once('data', r))
    lock.stdin.write("BEGIN IMMEDIATE;\nSELECT 'held';\n")
    await locked
    const id = start('editResend', { seq: edited.seq, text: 'edited too late', localId: 'e2' })
    await page.waitForTimeout(300)
    await box.fill('sent on the Mac meanwhile')
    await box.press('Enter')
    await expect.poll(heard).toContain('sent on the Mac meanwhile')
    lock.stdin.end('ROLLBACK;\n')
    expect(await answer(id)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('nothing was removed') }
    })
    await expect
      .poll(savedWords, { timeout: 15_000 })
      .toEqual(['first thing', reply, 'second, better', reply, 'sent on the Mac meanwhile', reply])

    // Both at once, a few milliseconds apart either way: whatever the agent was told is in the window, in
    // the saved chat and on the phone, and the message a taken edit replaced is in none.
    let taken = 0
    for (let i = 0; i < ROUNDS; i++) {
      const was = (await onPhone()).filter((e) => e.data.kind === 'user').at(-1)!
      const [mac, phone] = [`mac says ${i}.`, `phone edits ${i}.`]
      await box.fill(mac)
      const pressed = page.evaluate(
        (ms) =>
          new Promise<void>((r) =>
            setTimeout(() => {
              const el = [...document.querySelectorAll('textarea')]
                .filter((x) => x.offsetParent)
                .at(-1)!
              el.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
              )
              r()
            }, ms)
          ),
        i % 12
      )
      const res = answer(start('editResend', { seq: was.seq, text: phone, localId: `race-${i}` }))
      await pressed
      const { ok } = await res
      if (ok) taken++
      const told = ok ? [mac, phone] : [mac]
      await expect
        .poll(() => told.filter((t) => !heard().join(' ').includes(t)), { timeout: 15_000 })
        .toEqual([])
      await expect.poll(() => missing(told), { timeout: 10_000 }).toEqual([])
      if (ok) expect([...(await savedWords()), ...(await mine())]).not.toContain(words(was))
    }
    console.log(
      `${ROUNDS} rounds at once: ${taken} edits taken, ${ROUNDS - taken} refused, nothing lost`
    )
    const end = (await savedWords()).filter((t) => t !== reply)
    // Nothing brings the old ones back, and all three agree.
    await page.waitForTimeout(2500)
    expect((await savedWords()).filter((t) => t !== reply)).toEqual(end)
    expect([...(await mine())].sort()).toEqual([...end].sort())
    if (process.env.WINDOW_SHOT) await page.screenshot({ path: process.env.WINDOW_SHOT })
  } finally {
    await app.close().catch(() => undefined)
    relay.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
