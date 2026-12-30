import { test, expect, _electron as electron } from '@playwright/test'
import { build } from 'esbuild'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import WebSocket from 'ws'
import { Sealer, Opener, aadFor, deriveKeys } from '../src/main/companion/crypto'
import type { PairPayload, ServerFrame } from '../src/shared/companion-protocol'

/**
 * How big every answer to the phone is on a copy of the person's real stores, as the relay sees it
 * (sealed), and whether the link outlives it. A stand-in phone, saying what the shipped app says,
 * asks through a LOCAL relay with the live one's limits. The agents' CLIs are stand-ins too, and
 * the copy's own paired phones and relay address must be deleted from it first.
 *
 * `SIZES_ONLY=history` stops after the old pages of the chats (`SIZES_WALKS`: how many are read to
 * their start).
 *
 *   COVE_PERF_DATA=<clone of a data_copy> SIZES_OUT=<file.json> npx playwright test e2e/phone-frame-sizes-real.spec.ts
 *
 * AGENTS_DUMP=<folder> keeps the Conductors' agents and their details as the phone got them, for the
 * iOS app's stand-in Mac (CONDUCTOR_STATES, AGENT_DETAILS).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SIZES_OUT
const PORT = Number(process.env.SIZES_PORT ?? 8795)
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')
/** superagent-relay LIMITS.maxFrameBytes, and what URLSessionWebSocketTask takes in the iOS app. */
const LIMIT = 1_048_576

test.skip(
  !DATA || !OUT || !existsSync(join(relayDir, 'src', 'node.ts')),
  'set COVE_PERF_DATA and SIZES_OUT; needs the relay repo'
)

test('every answer to the phone fits, on real data', async () => {
  test.setTimeout(600_000)
  const dir = mkdtempSync(join(tmpdir(), 'cove-sizes-'))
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
  const fake = join(dir, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    // SIZES_GUARDED=1: the whole run is inside a sandbox-exec profile already, and Chromium's own cannot nest in it.
    args: [
      entry,
      '--use-mock-keychain',
      '--password-store=basic',
      ...(process.env.SIZES_GUARDED === '1' ? ['--no-sandbox'] : [])
    ],
    env: {
      ...process.env,
      HOME: dir,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      // A quiet run dials no relay unless told to; COVE_RELAY_URL keeps it to the local one.
      COVE_E2E_RELAY: '1',
      COVE_USER_DATA: DATA!,
      COVE_RELAY_URL: `ws://127.0.0.1:${PORT}`,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      NODE_ENV: 'production'
    }
  })
  for (const s of [app.process().stdout, app.process().stderr])
    s?.on('data', (b: Buffer) => writeFileSync(`${OUT}.console.txt`, b, { flag: 'a' }))
  const rows: { what: string; kb: number; closed?: number; answer?: string }[] = []
  const walks: Record<string, unknown>[] = []
  asks: try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const { payload } = (await page.evaluate(() => window.cove.companionPairStart())) as {
      payload: PairPayload
    }
    expect(payload.relay).toBe(`ws://127.0.0.1:${PORT}`)
    const keys = deriveKeys(Buffer.from(payload.k, 'base64url'), payload.m)
    type Got = { f: ServerFrame; size: number }
    let last = 0
    const connect = async (): Promise<{
      send: (f: unknown) => void
      until: (ok: (f: ServerFrame) => boolean) => Promise<Got | { closed: number }>
      seen: Map<string, number>
      ws: WebSocket
    }> => {
      const sealer = new Sealer(keys.p2m, aadFor(payload.m, 'p2m'))
      const opener = new Opener(keys.m2p, aadFor(payload.m, 'm2p'))
      let ws!: WebSocket
      // The Mac may be redialling: ask until the relay has it.
      for (let i = 0; ; i++) {
        ws = new WebSocket(`ws://127.0.0.1:${PORT}/c/${payload.m}`)
        const up = await new Promise<boolean>((r) => {
          ws.once('message', (d) => r(!d.toString().includes('offline')))
          ws.once('close', () => r(false))
          ws.once('error', () => r(false))
        })
        if (up) break
        if (i > 60)
          throw new Error(
            `the Mac never came back: ${await page.evaluate(async () =>
              JSON.stringify(((await window.cove.companionState()) as { relay: unknown }).relay)
            )}`
          )
        await new Promise((r) => setTimeout(r, 1000))
      }
      const inbox: Got[] = []
      const seen = new Map<string, number>()
      let closed = 0
      let wake = (): void => undefined
      ws.on('message', (d) => {
        const s = d.toString()
        if (s.startsWith('{')) return
        const plain = opener.open(s)
        if (!plain) return
        const f = JSON.parse(plain) as ServerFrame
        seen.set(f.t, Math.max(seen.get(f.t) ?? 0, s.length))
        inbox.push({ f, size: s.length })
        wake()
      })
      ws.on('close', (code) => {
        closed = code
        wake()
      })
      return {
        ws,
        seen,
        send: (f) => ws.send(sealer.seal(JSON.stringify(f))),
        until: async (ok) => {
          const end = Date.now() + 40_000
          for (;;) {
            const g = inbox.shift()
            if (g && ok(g.f)) return g
            if (g) continue
            if (closed) return { closed }
            if (Date.now() > end) return { closed: -1 }
            await new Promise<void>((r) => {
              wake = r
              setTimeout(r, 1000)
            })
          }
        }
      }
    }
    let phone = await connect()
    phone.send({ t: 'pair', device: { id: 'sizes', name: 'Sizes', model: 'iPhone17,1' } })
    await expect
      .poll(
        async () =>
          !!(
            (await page.evaluate(() => window.cove.companionState())) as {
              pairing: { request?: unknown } | null
            }
          ).pairing?.request
      )
      .toBe(true)
    await page.evaluate(() => window.cove.companionPairDecide(true))
    const paired = await phone.until((f) => f.t === 'paired')
    if (!('f' in paired)) throw new Error('not paired')
    const token = (paired.f as { token: string }).token
    phone.ws.close()

    const hello = async (caps: string[]): Promise<ServerFrame & { t: 'welcome' }> => {
      phone = await connect()
      phone.send({ t: 'hello', v: 1, device: 'sizes', token, app: 'ios/2.0', caps })
      const w = await phone.until((f) => f.t === 'welcome')
      if (!('f' in w)) throw new Error(`no welcome: closed ${w.closed}`)
      rows.push({ what: `welcome (${caps.join(' ') || 'no caps'})`, kb: Math.round(w.size / 1000) })
      return w.f as ServerFrame & { t: 'welcome' }
    }
    // What the App Store app says, less 'direct': this phone is to stay on the relay.
    const caps = ['chats-delta', 'bulk-delete', 'prompts']
    const w = await hello(caps)
    const ask = async (what: string, method: string, params: unknown): Promise<unknown> => {
      const id = `r${++last}`
      // As a person would: the relay throws away what comes faster than 100 messages a second.
      await new Promise((r) => setTimeout(r, 40))
      phone.send({ t: 'req', id, method, params })
      const got = await phone.until((f) => f.t === 'res' && f.id === id)
      if (!('f' in got)) {
        rows.push({ what, kb: 0, closed: got.closed })
        phone.ws.close()
        await hello(caps)
        return null
      }
      const f = got.f as { ok: boolean; result?: unknown; error?: { message: string } }
      rows.push({
        what,
        kb: Math.round(got.size / 1000),
        ...(f.ok ? {} : { answer: f.error?.message })
      })
      return f.ok ? f.result : null
    }
    // Reading a chat back to its start (history-rpc.ts): the newest old page of every chat, then the
    // longest ones page by page to their first event, with nothing missing and nothing twice.
    type Page = { events: { seq: number }[]; atStart: boolean }
    const ends: { id: string; last: number }[] = []
    for (const c of w.chats) {
      const p = (await ask(`history.before newest ${c.id}`, 'history.before', {
        chatId: c.id,
        before: 1_000_000_000
      })) as Page | null
      ends.push({ id: c.id, last: p?.events.at(-1)?.seq ?? 0 })
    }
    ends.sort((a, b) => b.last - a.last)
    for (const { id, last: end } of ends.slice(0, Number(process.env.SIZES_WALKS ?? 8))) {
      let before = end + 1
      let pages = 0
      let events = 0
      let slowest = 0
      for (let done = false; !done && pages < 400; pages++) {
        const at = Date.now()
        const p = (await ask(`history.before ${before} ${id}`, 'history.before', {
          chatId: id,
          before
        })) as Page | null
        slowest = Math.max(slowest, Date.now() - at)
        if (!p) break
        const seqs = p.events.map((e) => e.seq)
        expect(seqs.every((s, i) => s < before && (i === 0 || s > seqs[i - 1]))).toBe(true)
        events += seqs.length
        before = seqs[0] ?? before
        done = p.atStart
      }
      walks.push({ chat: id, lastSeq: end, events, pages, slowestMs: slowest, reached: before })
      await ask(`history.pins ${id}`, 'history.pins', { chatId: id })
      await ask(`history.untilDone ${id}`, 'history.untilDone', { chatId: id })
      await ask(`history.files ${id}`, 'history.files', { chatId: id, query: 'e' })
    }
    if (process.env.SIZES_ONLY === 'history') break asks
    const d = new Date()
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const today = (await ask('today.get', 'today.get', { date })) as { cards: unknown[] } | null
    if (today) rows[rows.length - 1].answer = `${today.cards.length} cards`
    for (const method of [
      'tree.list',
      'chat.list',
      'splits.list',
      'routines.list',
      'spaces.list',
      'accounts.list',
      'prompts.list',
      'lists.archived',
      'lists.aheadBehind',
      'mac.notifications',
      'mac.accountsOrder',
      'mac.limits',
      'mac.update',
      'builds.projects'
    ])
      await ask(method, method, {})
    await ask('mac.statistics', 'mac.statistics', { days: 90 })
    await ask('mac.calendar', 'mac.calendar', { from: '2026-12-01', to: '2027-02-01' })
    for (const s of w.tree.flatMap((g) => g.workspaces))
      for (const method of [
        'board.list',
        'conductor.get',
        'conductor.messages',
        'conductor.memory',
        'conductor.rules',
        'conductor.overview',
        'skills.list',
        'panels.contacts',
        'builds.get'
      ])
        await ask(`${method} ${s.name}`, method, { workspaceId: s.id })
    // Package A: what every agent did, the chats a Conductor could take over, and the Auto-allow rules.
    // Nothing here changes a thing: this phone has no approval key, so turning a rule on is refused.
    const states: Record<string, { sessions: { chatId: string; status: string }[] }> = {}
    const details: Record<string, unknown> = {}
    for (const s of w.tree.flatMap((g) => g.workspaces)) {
      const chats = (await ask(`agents.chats ${s.name}`, 'agents.chats', {
        workspaceId: s.id
      })) as {
        chats: unknown[]
      } | null
      if (chats) rows[rows.length - 1].answer = `${chats.chats.length} chats`
      const st = (await ask(`agents: conductor.get ${s.name}`, 'conductor.get', {
        workspaceId: s.id
      })) as { sessions: { chatId: string; status: string }[] } | null
      if (!st?.sessions.length) continue
      states[s.name] = st
      rows[rows.length - 1].answer = `${st.sessions.length} agents`
      const open = st.sessions.filter((x) => x.status !== 'closed')
      const closed = st.sessions.filter((x) => x.status === 'closed').slice(0, 20)
      for (const x of [...open, ...closed])
        details[x.chatId] = await ask(`agents.details ${s.name} ${x.chatId}`, 'agents.details', {
          chatId: x.chatId
        })
    }
    const rules = (await ask('agents.autoAllowRules', 'agents.autoAllowRules', {})) as {
      rules: { workspaceId: string; on: boolean }[]
    } | null
    const off = rules?.rules.find((r) => !r.on)
    if (off) {
      const more = { workspaceId: off.workspaceId, on: true, keep: false }
      expect(await ask('agents.autoAllowRule (no key)', 'agents.autoAllowRule', more)).toBeNull()
      expect(rows[rows.length - 1].answer).toContain('cannot prove it is you')
      const now = (await ask('agents.autoAllowRules', 'agents.autoAllowRules', {})) as typeof rules
      expect(now?.rules.find((r) => r.workspaceId === off.workspaceId)?.on).toBe(false)
    }
    if (process.env.AGENTS_DUMP) {
      mkdirSync(process.env.AGENTS_DUMP, { recursive: true })
      for (const [name, v] of Object.entries({ states, details, rules }))
        writeFileSync(join(process.env.AGENTS_DUMP, `${name}.json`), JSON.stringify(v))
    }
    await ask('chat.search "the"', 'chat.search', { query: 'the' })
    // The latest chats, opened from the end as the app does.
    for (const c of [...w.chats].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 25)) {
      phone.send({ t: 'subscribe', chatId: c.id, afterSeq: 0, tail: 400 })
      const end = await phone.until((f) => f.t === 'draft')
      if ('closed' in end) {
        rows.push({ what: `open chat ${c.id}`, kb: 0, closed: end.closed })
        phone.ws.close()
        await hello(caps)
      } else phone.send({ t: 'unsubscribe', chatId: c.id })
    }
    for (const [t, size] of phone.seen)
      rows.push({ what: `largest '${t}' frame`, kb: Math.round(size / 1000) })
    await hello([])
    phone.ws.close()
  } finally {
    rows.sort((a, b) => (b.closed ? 1 : 0) - (a.closed ? 1 : 0) || b.kb - a.kb)
    writeFileSync(OUT!, JSON.stringify(rows, null, 1))
    for (const x of walks) console.log('WALK', JSON.stringify(x))
    for (const r of rows.slice(0, 45))
      console.log(
        `${String(r.kb).padStart(5)} KB ${r.what}${r.closed ? ` CLOSED ${r.closed}` : ''}${r.answer ? ` (${r.answer})` : ''}`
      )
    const log = join(DATA!, 'companion.log')
    if (existsSync(log)) writeFileSync(`${OUT}.companion.log`, readFileSync(log))
    await app.close()
    relay.close()
  }
  expect(rows.filter((r) => r.closed || r.kb * 1000 > LIMIT)).toEqual([])
})
