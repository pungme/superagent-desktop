import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import WebSocket from 'ws'
import { aadFor, deriveKeys, Opener, Sealer } from '../src/main/companion/crypto'
import type { PairPayload, ServerFrame } from '../src/shared/companion-protocol'
import { rig, type Rig } from './_user-apps'

/**
 * Changing an app from the phone, in the real app over a real link (its own relay, a made-up phone, a
 * stand-in Claude). The phone sends its own mode with every message, "Full" unless it was changed: on
 * an app somebody else made, which always runs shut in, that must not stop the change before it.
 */
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')
test.skip(!existsSync(join(relayDir, 'src', 'node.ts')), 'needs the relay repo beside this one')

// One request after the other, each written down when it is DONE: one that is cut leaves no line.
const CLAUDE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const log = (o) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), ...o }) + '\\n')
const r = args.indexOf('--resume'), sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
log({ start: args })
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
process.on('SIGINT', () => process.exit(0))
let buf = '', last = Promise.resolve()
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    log({ got: text })
    last = last.then(() => new Promise((ok) => setTimeout(() => {
      for (const t of text.match(/change-[a-z]+/g) || []) log({ did: t })
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'Changed.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
      ok()
    }, 3000)))
  }
})
`

interface Line {
  cwd: string
  start?: string[]
  got?: string
  did?: string
}
interface Phone {
  ask: (method: string, params: object) => Promise<{ ok: boolean; error?: { message: string } }>
  close: () => void
}
interface Link {
  ws: WebSocket
  say: (f: object) => void
  until: (p: (f: ServerFrame) => boolean) => Promise<ServerFrame>
}

let relay: { close: () => void; address: () => AddressInfo }
test.beforeAll(async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'cove-relay-')), 'relay.cjs')
  await build({
    entryPoints: [join(relayDir, 'src', 'node.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    nodePaths: [join(__dirname, '..', 'node_modules')],
    logLevel: 'silent'
  })
  relay = (createRequire(__filename)(out) as { startRelay: (p: number) => typeof relay }).startRelay(0)
  await expect.poll(() => relay.address()?.port ?? 0).toBeGreaterThan(0)
})
test.afterAll(() => relay?.close())

async function pair(page: Page): Promise<Phone> {
  const { payload } = (await page.evaluate(() => window.cove.companionPairStart())) as { payload: PairPayload }
  const keys = deriveKeys(Buffer.from(payload.k, 'base64url'), payload.m)
  const state = (): Promise<{ up: boolean; asks: boolean }> =>
    page.evaluate(async () => {
      const s = await window.cove.companionState()
      return { up: s.relay.state === 'connected', asks: !!s.pairing.request }
    })
  await expect.poll(async () => (await state()).up, { timeout: 15_000 }).toBe(true)
  const link = async (first: object): Promise<Link> => {
    const sealer = new Sealer(keys.p2m, aadFor(payload.m, 'p2m'))
    const opener = new Opener(keys.m2p, aadFor(payload.m, 'm2p'))
    const seen: ServerFrame[] = []
    const ws = new WebSocket(`ws://127.0.0.1:${relay.address().port}/c/${payload.m}`)
    ws.on('message', (d) => {
      const plain = d.toString().startsWith('{') ? null : opener.open(d.toString())
      if (plain) seen.push(JSON.parse(plain) as ServerFrame)
    })
    await new Promise((r) => ws.once('open', r))
    const say = (f: object): void => ws.send(sealer.seal(JSON.stringify(f)))
    say(first)
    return {
      ws,
      say,
      until: async (p) => {
        await expect.poll(() => seen.some(p), { timeout: 20_000 }).toBe(true)
        return seen.splice(seen.findIndex(p), 1)[0]
      }
    }
  }
  const asking = await link({ t: 'pair', device: { id: 'iphone-e2e', name: 'Test iPhone', model: 'iPhone' } })
  await expect.poll(async () => (await state()).asks).toBe(true)
  await page.evaluate(() => window.cove.companionPairDecide(true))
  const { token } = (await asking.until((f) => f.t === 'paired')) as { token: string }
  asking.ws.close()
  const on = await link({ t: 'hello', v: 1, device: 'iphone-e2e', token, app: 'ios/e2e', caps: [] })
  await on.until((f) => f.t === 'welcome')
  let n = 0
  return {
    ask: async (method, params) => {
      const id = `r${++n}`
      on.say({ t: 'req', id, method, params })
      return (await on.until((f) => f.t === 'res' && f.id === id)) as never
    },
    close: () => on.ws.close()
  }
}

async function start(): Promise<{ r: Rig; app: ElectronApplication; page: Page; phone: Phone; lines: () => Line[] }> {
  const r = rig()
  writeFileSync(join(r.tmp, 'claude'), CLAUDE)
  chmodSync(join(r.tmp, 'claude'), 0o755)
  const { app, page } = await r.launch({
    COVE_RELAY_URL: `ws://127.0.0.1:${relay.address().port}`,
    COVE_E2E_RELAY: '1'
  })
  const phone = await pair(page)
  // Superagent's own runs (the list of commands, a chat's name) carry no mode: not the chat's agent.
  const lines = (): Line[] =>
    readFileSync(r.log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Line)
      .filter((l) => !l.start || l.start.includes('--permission-mode'))
  return { r, app, page, phone, lines }
}

/** An app somebody sent, added the way the window does it. */
async function received(r: Rig, page: Page): Promise<{ id: string; chatId: string }> {
  const file = join(r.tmp, 'theirs.superagent-app')
  const html = Buffer.from('<h1>Theirs</h1>').toString('base64')
  writeFileSync(
    file,
    JSON.stringify({ superagentApp: 1, name: 'Theirs', line: 'x', icon: 'leaf', color: 'green', files: { 'index.html': html } })
  )
  return page.evaluate(async (p) => {
    const o = (await window.cove.userApps.fileRead(p)) as { token: string }
    const { id } = (await window.cove.userApps.fileAdd(o.token)) as { id: string }
    return { id, chatId: (await window.cove.userApps.list()).find((a) => a.id === id)!.chatId }
  }, file)
}
const FULL = { permissionMode: 'bypassPermissions' }

for (const [what, sent, stored] of [
  ['its usual mode', FULL, 'claude'],
  ['a model of its own', { ...FULL, model: 'opus[1m]' }, 'claude'],
  ['a model that cannot run there', { ...FULL, model: 'apple:pcc' }, 'claude'],
  ['a chat that still names another agent', { ...FULL, model: 'opus[1m]' }, 'codex']
] as const)
  test(`somebody else's app does both changes sent from the phone, once each, in order: ${what}`, async () => {
    test.setTimeout(120_000)
    const { r, app, page, phone, lines } = await start()
    try {
      const a = await received(r, page)
      if (stored !== 'claude')
        await page.evaluate(([id, provider]) => window.cove.chatUpdate(id, { provider: provider as 'codex' }), [a.chatId, stored])
      const send = (text: string, localId: string): ReturnType<Phone['ask']> =>
        phone.ask('chat.send', { chatId: a.chatId, text, localId, ...sent })
      expect((await send('change-one', 'l1')).ok).toBe(true)
      await expect.poll(() => lines().filter((l) => l.got?.includes('change-one')).length, { timeout: 20_000 }).toBe(1)
      expect((await send('change-two', 'l2')).ok).toBe(true)
      const did = (): (string | undefined)[] => lines().filter((l) => l.did).map((l) => l.did)
      await expect.poll(did, { timeout: 25_000 }).toContain('change-two')
      await page.waitForTimeout(3500) // a third run, if anything were sent again
      expect(did()).toEqual(['change-one', 'change-two'])
      // Shut in exactly as before: one Claude, in the app's own files, with nothing of the phone's mode.
      const starts = lines().filter((l) => l.start)
      expect(starts).toHaveLength(1)
      expect(starts[0].cwd).toContain(`/apps/${a.id}/files`)
      expect(starts[0].start).toEqual(expect.arrayContaining(['--restricted', '--safe-mode', '--strict-mcp-config']))
      expect(starts[0].start![starts[0].start!.indexOf('--permission-mode') + 1]).toBe('acceptEdits')
      expect(starts[0].start!.join(' ')).not.toMatch(/bypassPermissions|dangerously|apple:/)
    } finally {
      phone.close()
      await app.close()
    }
  })

test("another agent picked on the phone does not take somebody else's app, or stop its change", async () => {
  test.setTimeout(120_000)
  const { r, app, page, phone, lines } = await start()
  try {
    const a = await received(r, page)
    await phone.ask('chat.send', { chatId: a.chatId, text: 'change-one', localId: 'l1', ...FULL })
    await expect.poll(() => lines().filter((l) => l.got).length, { timeout: 20_000 }).toBe(1)
    expect(await phone.ask('chat.setAgent', { chatId: a.chatId, provider: 'codex' })).toMatchObject({
      ok: false,
      error: { message: 'Somebody else made this agent, so it always runs on Claude.' }
    })
    expect((await phone.ask('chat.setAgent', { chatId: a.chatId, provider: 'claude' })).ok).toBe(true)
    await expect.poll(() => lines().filter((l) => l.did).map((l) => l.did), { timeout: 20_000 }).toEqual(['change-one'])
    expect(lines().filter((l) => l.start)).toHaveLength(1)
    const stored = `select provider from chats where id='${a.chatId}'`
    expect(
      execFileSync('/usr/bin/sqlite3', ['-readonly', join(r.data, 'cove.db'), stored], { encoding: 'utf8' }).trim()
    ).toBe('claude')
  } finally {
    phone.close()
    await app.close()
  }
})

test("the person's own chat still takes the mode the phone asks for", async () => {
  test.setTimeout(120_000)
  const { app, page, phone, lines } = await start()
  try {
    const chatId = await page.evaluate(async () =>
      window.cove.chatCreate((await window.cove.desktopChatHome()).workspaceId)
    )
    const modes = (): (string | undefined)[] =>
      lines().filter((l) => l.start).map((l) => l.start![l.start!.indexOf('--permission-mode') + 1])
    const did = (): number => lines().filter((l) => l.did).length
    await phone.ask('chat.send', { chatId, text: 'change-one', localId: 'l1', permissionMode: 'acceptEdits' })
    await expect.poll(did, { timeout: 20_000 }).toBe(1)
    await phone.ask('chat.send', { chatId, text: 'change-two', localId: 'l2', permissionMode: 'plan' })
    await expect.poll(did, { timeout: 20_000 }).toBe(2)
    expect(modes()).toEqual(['acceptEdits', 'plan'])
  } finally {
    phone.close()
    await app.close()
  }
})
