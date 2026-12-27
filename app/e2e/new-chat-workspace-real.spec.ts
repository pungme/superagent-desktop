import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
import type { AddressInfo } from 'net'
import WebSocket from 'ws'
import { build } from 'esbuild'
import { deriveKeys, aadFor, Sealer, Opener } from '../src/main/companion/crypto'
import type { PairPayload } from '../src/shared/companion-protocol'

/**
 * A new chat with no project belongs to the workspace it was started in (2026-12-26, "when new
 * normal chat in a different workspace, it create a new chat in another workspace"). Made once, in
 * that workspace, listed only there; also when the switch comes while the chat is being made.
 *
 *   COVE_PERF_DATA=<data_copy folder> npx playwright test e2e/new-chat-workspace-real.spec.ts
 *
 * The first test runs on a CLONE of that folder, every agent CLI a stand-in. NCW_SHOTS=<dir> saves
 * pictures, COVE_APP_OUT=<out folder> tests another build. The second makes its own empty store and
 * a made-up phone over a local relay.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const SHOTS = process.env.NCW_SHOTS
const DESK = '__desktop_chat__'
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')

async function launch(
  data: string,
  env: Record<string, string> = {}
): Promise<ElectronApplication> {
  // HOME too: the CLIs are looked up in ~/.local/bin before PATH.
  const home = mkdtempSync(join(tmpdir(), 'cove-ncw-home-'))
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  return electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production',
      ...env
    }
  })
}

type Row = { id: string; spaceId: string }
/** Every loose chat of the test's own store, whatever workspace is on screen. */
const looseRows = (data: string): Row[] => {
  const out = execFileSync('sqlite3', [
    '-json',
    '-cmd',
    '.timeout 5000',
    join(data, 'cove.db'),
    `SELECT id, spaceId FROM chats WHERE workspaceId = '${DESK}'`
  ]).toString()
  return out.trim() ? (JSON.parse(out) as Row[]) : []
}

type Slow = 'desktop:chat-home' | 'chat:create' | 'chat:create-answer' | 'store:tree'
/** Hold one IPC back: before main does it, or (…-answer) after, so only the window hears late. */
const slow = (app: ElectronApplication, what: Slow, ms: number): Promise<void> =>
  app.evaluate(
    ({ ipcMain }, { what, ms }) => {
      type Fn = (...a: unknown[]) => unknown
      const answer = what.endsWith('-answer')
      const channel = what.replace('-answer', '')
      const map = (ipcMain as unknown as { _invokeHandlers: Map<string, Fn> })._invokeHandlers
      const g = globalThis as unknown as { __real?: Map<string, Fn> }
      const real = (g.__real ??= new Map())
      if (!real.has(channel)) real.set(channel, map.get(channel)!)
      const run = real.get(channel)!
      const wait = (): Promise<void> => new Promise((r) => setTimeout(r, ms))
      map.set(channel, async (...a) => {
        if (!ms) return run(...a)
        if (!answer) await wait()
        const r = await run(...a)
        if (answer) await wait()
        return r
      })
    },
    { what, ms }
  )

type St = {
  space: string | null
  overlay: string | null
  chats: Record<string, { id: string }[]>
  activeChatId: Record<string, string>
}
const state = (
  page: Page
): Promise<{ space: string | null; overlay: string | null; listed: string[]; open: string }> =>
  page.evaluate((desk) => {
    const s = (window as unknown as { __store: { getState: () => St } }).__store.getState()
    return {
      space: s.space,
      overlay: s.overlay,
      listed: (s.chats[desk] ?? []).map((c) => c.id),
      open: s.activeChatId[desk] ?? ''
    }
  }, DESK)

async function ready(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.e2e', '1')
  })
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((x) => !x.isAlwaysOnTop())!
      .setSize(1440, 900)
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 90_000 })
  await page.waitForFunction(() => !!(window as unknown as { __store?: unknown }).__store)
  return page
}

test('a new loose chat is made once, in the workspace it was started in', async () => {
  test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA (copies of a store in use)')
  test.setTimeout(10 * 60_000)
  const data = join(mkdtempSync(join(tmpdir(), 'cove-ncw-')), 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(process.env.COVE_PERF_DATA!, f), join(data, f)])
  const app = await launch(data)
  const misses: string[] = []
  try {
    const page = await ready(app)
    const st = await page.evaluate(() => window.cove.spacesList())
    expect(st.spaces.length, 'needs two workspaces').toBeGreaterThanOrEqual(2)
    const nameOf = (id: string): string => st.spaces.find((s) => s.id === id)!.name
    const A = st.active
    const B = st.spaces.find((s) => s.id !== A)!.id
    /** Pick a workspace in the menu, without waiting for the window to have drawn it. */
    const press = async (id: string): Promise<void> => {
      await page.locator('[data-testid=workspace-switcher]').click()
      await page.getByRole('menuitemradio', { name: nameOf(id) }).click()
    }
    const settle = async (id: string): Promise<void> => {
      await expect.poll(async () => (await state(page)).space, { timeout: 20_000 }).toBe(id)
      await page.waitForTimeout(1200)
    }
    const goTo = async (id: string): Promise<void> => {
      if ((await state(page)).space !== id) await press(id)
      await settle(id)
    }
    const newChatButton = (): Locator =>
      page.locator('.sidebar button[aria-label="New chat"]').first()
    const newChat = (): Promise<void> => newChatButton().click()
    const shoot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      await newChatButton().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
      }
    }

    /** Run it, then look at the store and at both workspaces. `want`: where it was started. */
    const check = async (
      name: string,
      want: string,
      end: string,
      run: () => Promise<void>,
      shots = false
    ): Promise<void> => {
      const file = name.replace(/\W+/g, '-')
      const before = new Set(looseRows(data).map((r) => r.id))
      await run()
      await settle(end)
      await page.waitForTimeout(1500)
      const made = looseRows(data).filter((r) => !before.has(r.id))
      const bad: string[] = []
      if (made.length !== 1) bad.push(`${made.length} chats made`)
      const id = made[0]?.id
      if (id && made[0].spaceId !== want) bad.push(`made in ${nameOf(made[0].spaceId)}`)
      const here = await state(page)
      if (id && end !== want) {
        if (here.listed.includes(id)) bad.push(`listed in ${nameOf(end)}`)
        if (here.open === id) bad.push(`open in ${nameOf(end)}`)
      }
      if (here.open && !here.listed.includes(here.open))
        bad.push('the open chat is not in the list')
      if (shots) await shoot(`${file}-1-after`)
      // Where it was started: listed once and open. Then the other one: not there.
      await goTo(want)
      const there = await state(page)
      if (id && there.listed.filter((x) => x === id).length !== 1)
        bad.push(`not listed in ${nameOf(want)}`)
      if (id && there.open !== id) bad.push(`not the open chat in ${nameOf(want)}`)
      if (shots) await shoot(`${file}-2-started-in`)
      const other = want === A ? B : A
      await goTo(other)
      if (id && (await state(page)).listed.includes(id)) bad.push(`listed in ${nameOf(other)}`)
      if (shots) await shoot(`${file}-3-other`)
      console.log(`NCW ${name}: ${bad.length ? `MISS ${bad.join('; ')}` : 'ok'}`)
      if (bad.length) misses.push(`${name}: ${bad.join('; ')}`)
    }

    await goTo(A)
    await check(
      'plain, after a switch',
      B,
      B,
      async () => {
        await goTo(B)
        await newChat()
      },
      true
    )
    await goTo(A)
    await check('New chat right after picking the workspace', B, B, async () => {
      await slow(app, 'store:tree', 700)
      await press(B)
      await newChat()
      await page.waitForTimeout(1500)
      await slow(app, 'store:tree', 0)
    })
    await goTo(A)
    await check(
      'switch before the chat is made',
      A,
      B,
      async () => {
        await slow(app, 'desktop:chat-home', 1200)
        await newChat()
        await press(B)
        await page.waitForTimeout(2000)
        await slow(app, 'desktop:chat-home', 0)
      },
      true
    )
    await goTo(A)
    await check('switch while main makes it', A, B, async () => {
      await slow(app, 'chat:create', 1200)
      await newChat()
      await page.waitForTimeout(150)
      await press(B)
      await page.waitForTimeout(2000)
      await slow(app, 'chat:create', 0)
    })
    await goTo(A)
    await check('switch before the window hears it is made', A, B, async () => {
      await slow(app, 'chat:create-answer', 1500)
      await newChat()
      await page.waitForTimeout(150)
      await press(B)
      await page.waitForTimeout(2000)
      await slow(app, 'chat:create-answer', 0)
    })
    await goTo(A)
    await check('away and back while it is made', A, A, async () => {
      await slow(app, 'chat:create', 1500)
      await newChat()
      await page.waitForTimeout(150)
      await press(B)
      await press(A)
      await page.waitForTimeout(2200)
      await slow(app, 'chat:create', 0)
    })
    await goTo(A)
    await check('rapid switches, then New chat', B, B, async () => {
      for (const id of [B, A, B, A, B]) await press(id)
      await newChat()
    })
    await goTo(A)
    await check('New chat, then rapid switches', A, B, async () => {
      await slow(app, 'desktop:chat-home', 300)
      await newChat()
      for (const id of [B, A, B]) await press(id)
      await page.waitForTimeout(800)
      await slow(app, 'desktop:chat-home', 0)
    })
    expect(misses).toEqual([])
  } finally {
    await app.close()
  }
})

test('a chat made on the phone goes to the workspace the phone shows', async () => {
  test.skip(!existsSync(join(relayDir, 'src', 'node.ts')), 'needs the relay repo beside this one')
  test.setTimeout(120_000)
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
  type Relay = { close: () => void; address: () => AddressInfo }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const relay = (require(out) as { startRelay: (port: number) => Relay }).startRelay(0)
  await new Promise((r) => setTimeout(r, 100))
  const port = relay.address().port
  const data = mkdtempSync(join(tmpdir(), 'cove-ncw-phone-'))
  const app = await launch(data, { COVE_RELAY_URL: `ws://127.0.0.1:${port}`, COVE_E2E_RELAY: '1' })
  const sockets: WebSocket[] = []
  try {
    const page = await ready(app)
    const mac = (await page.evaluate(() => window.cove.spacesList())).active
    const other = await page.evaluate(
      async () => (await window.cove.spacesCreate('Side Hustle')).id
    )
    await page.evaluate(() => window.cove.desktopChatHome())

    const { payload } = (await page.evaluate(() => window.cove.companionPairStart())) as {
      payload: PairPayload
    }
    const keys = deriveKeys(Buffer.from(payload.k, 'base64url'), payload.m)
    await expect
      .poll(() => page.evaluate(async () => (await window.cove.companionState()).relay.state), {
        timeout: 15_000
      })
      .toBe('connected')
    type Frame = {
      t: string
      id?: string
      ok?: boolean
      result?: { chatId: string; spaceId?: string }
      token?: string
    }
    const dial = async (
      first: object
    ): Promise<{
      send: (f: object) => void
      got: (p: (f: Frame) => boolean) => Promise<Frame>
    }> => {
      sockets.pop()?.close()
      const sealer = new Sealer(keys.p2m, aadFor(payload.m, 'p2m'))
      const opener = new Opener(keys.m2p, aadFor(payload.m, 'm2p'))
      const seen: Frame[] = []
      const s = new WebSocket(`ws://127.0.0.1:${port}/c/${payload.m}`)
      sockets.push(s)
      s.on('message', (d) => {
        const plain = d.toString().startsWith('{') ? null : opener.open(d.toString())
        if (plain) seen.push(JSON.parse(plain) as Frame)
      })
      await new Promise((r) => s.once('open', r))
      const send = (f: object): void => s.send(sealer.seal(JSON.stringify(f)))
      send(first)
      return {
        send,
        got: async (p) => {
          await expect.poll(() => seen.some(p), { timeout: 10_000 }).toBe(true)
          return seen.find(p)!
        }
      }
    }
    const pairing = await dial({
      t: 'pair',
      device: { id: 'iphone-e2e', name: 'Test iPhone', model: 'iPhone' }
    })
    await expect
      .poll(() => page.evaluate(async () => !!(await window.cove.companionState()).pairing.request))
      .toBe(true)
    await page.evaluate(() => window.cove.companionPairDecide(true))
    const { token } = await pairing.got((f) => f.t === 'paired')
    const phone = await dial({
      t: 'hello',
      v: 1,
      device: 'iphone-e2e',
      token,
      app: 'ios/e2e',
      caps: []
    })
    await phone.got((f) => f.t === 'welcome')

    let n = 0
    const create = async (params: object): Promise<string | undefined> => {
      const id = `ncw-${++n}`
      phone.send({ t: 'req', id, method: 'chat.create', params })
      const r = await phone.got((f) => f.id === id)
      expect(r.ok, JSON.stringify(r)).toBe(true)
      const at = looseRows(data).find((x) => x.id === r.result!.chatId)?.spaceId
      expect(r.result!.spaceId).toBe(at)
      return at
    }
    // The Mac shows one workspace, the phone the other one.
    expect(await create({ workspaceId: DESK, spaceId: other })).toBe(other)
    expect(looseRows(data)).toHaveLength(1)
    expect((await state(page)).listed).toEqual([])
    // A phone from before says no workspace; one that names a deleted workspace: the Mac's own.
    expect(await create({ workspaceId: DESK })).toBe(mac)
    expect(await create({ workspaceId: DESK, spaceId: 'gone' })).toBe(mac)
  } finally {
    sockets.forEach((s) => s.close())
    await app.close()
    relay.close()
  }
})
