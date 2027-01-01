import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AddressInfo } from 'net'
import WebSocket from 'ws'
import { build } from 'esbuild'
import { deriveKeys, aadFor, Sealer, Opener } from '../src/main/companion/crypto'
import type { PairPayload, ServerFrame } from '../src/shared/companion-protocol'
import type { WireMacAsk } from '../src/shared/mac-asks'

/**
 * The Mac's own questions answered by a paired phone, in the real app (main/companion/mac-asks.ts): its
 * own Electron, database, project and relay, all throwaway, and a made-up phone. Skips itself without
 * the relay repo.
 */
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')
test.skip(!existsSync(join(relayDir, 'src', 'node.ts')), 'needs the relay repo beside this one')

let secret: Buffer
let machine = ''
let token = ''
let url = ''

/** One relayed connection, read until a frame passes. */
async function relayed(first: unknown): Promise<{
  until: (p: (f: ServerFrame) => boolean) => Promise<ServerFrame>
  ws: WebSocket
  send: (f: unknown) => void
}> {
  const keys = deriveKeys(secret, machine)
  const sealer = new Sealer(keys.p2m, aadFor(machine, 'p2m'))
  const opener = new Opener(keys.m2p, aadFor(machine, 'm2p'))
  const seen: ServerFrame[] = []
  const ws = new WebSocket(url)
  ws.on('message', (d) => {
    const plain = d.toString().startsWith('{') ? null : opener.open(d.toString())
    if (plain) seen.push(JSON.parse(plain) as ServerFrame)
  })
  await new Promise((r) => ws.once('open', r))
  ws.send(sealer.seal(JSON.stringify(first)))
  return {
    ws,
    send: (f) => ws.send(sealer.seal(JSON.stringify(f))),
    until: async (p) => {
      await expect.poll(() => seen.some(p), { timeout: 20_000 }).toBe(true)
      return seen.splice(seen.findIndex(p), 1)[0]
    }
  }
}
const hello = (caps: string[]): object => ({
  t: 'hello',
  v: 1,
  device: 'iphone-e2e',
  token,
  app: 'ios/e2e',
  caps
})

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], {
    encoding: 'utf8'
  })

test('close, delete and the clean-up questions, from a phone', async () => {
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
  const { startRelay } = createRequire(__filename)(out) as {
    startRelay: (p: number) => { close: () => void; address: () => AddressInfo }
  }
  const relay = startRelay(0)
  await new Promise((r) => setTimeout(r, 100))
  const port = relay.address().port
  const data = mkdtempSync(join(tmpdir(), 'cove-asks-data-'))
  const proj = realpathSync(mkdtempSync(join(tmpdir(), 'cove-asks-proj-')))
  git(proj, 'init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'README.md'), 'x')
  git(proj, 'add', '.')
  git(proj, 'commit', '-qm', 'init')
  const folder = (name: string, commits: number): string => {
    const p = join(proj, '.worktrees', name)
    git(proj, 'worktree', 'add', '-q', '-b', name, p)
    for (let i = 0; i < commits; i++) {
      writeFileSync(join(p, `${name}-${i}.txt`), name)
      git(p, 'add', '.')
      git(p, 'commit', '-qm', `${name} ${i}`)
    }
    return p
  }
  const holds = folder('holds-work', 2)
  const olds = folder('old-one', 0)
  const launch = async (
    extra: Record<string, string> = {}
  ): Promise<[ElectronApplication, Page]> => {
    const app = await electron.launch({
      args: [
        join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js'),
        '--use-mock-keychain',
        '--password-store=basic'
      ],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        COVE_RELAY_URL: `ws://127.0.0.1:${port}`,
        COVE_E2E_RELAY: '1',
        NODE_ENV: 'production',
        ...extra
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    return [app, page]
  }
  let [app, page] = await launch()
  try {
    // Pair, make three agents, leave.
    const { payload } = (await page.evaluate(() => window.cove.companionPairStart())) as {
      payload: PairPayload
    }
    secret = Buffer.from(payload.k, 'base64url')
    machine = payload.m
    url = `ws://127.0.0.1:${port}/c/${machine}`
    const linked = (): Promise<void> =>
      expect
        .poll(() => page.evaluate(async () => (await window.cove.companionState()).relay.state), {
          timeout: 15_000
        })
        .toBe('connected')
    await linked()
    const pairing = await relayed({
      t: 'pair',
      device: { id: 'iphone-e2e', name: 'Test iPhone', model: 'iPhone' }
    })
    await expect
      .poll(() => page.evaluate(async () => !!(await window.cove.companionState()).pairing.request))
      .toBe(true)
    await page.evaluate(() => window.cove.companionPairDecide(true))
    token = ((await pairing.until((f) => f.t === 'paired')) as { token: string }).token
    pairing.ws.close()
    const { ws, ids } = await page.evaluate(async () => {
      const w = (await window.cove.storeTree())
        .flatMap((g) => g.workspaces)
        .find((x) => x.name === 'e2e-project')!
      const ids: string[] = []
      for (const title of ['WD-1 Holds work', 'WD-2 Nothing to lose', 'WD-3 Closed long ago']) {
        const id = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(id, { title })
        ids.push(id)
      }
      await window.cove.conductorEnable(w.id, ids)
      await window.cove.conductorClose(w.id, ids[2])
      return { ws: w.id, ids }
    })
    await app.close()
    const sql = (q: string): void =>
      void execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q])
    sql(`UPDATE chats SET cwd='${holds}' WHERE id='${ids[0]}'`)
    sql(
      `UPDATE chats SET cwd='${olds}', conductorClosedAt=${Date.now() - 40 * 86_400_000} WHERE id='${ids[2]}'`
    )
    sql("INSERT OR REPLACE INTO kv (key, value) VALUES ('conductor.folderCleanup', 'off')")
    sql(
      `INSERT OR REPLACE INTO kv (key, value) VALUES ('cleanup.card', '{"type":"ask","why":"The disk is getting full.","estimate":"It could free about 6 GB."}')`
    )

    ;[app, page] = await launch({ COVE_E2E_CLEANUP: '1' })
    await linked()
    const status = (id: string): Promise<string | undefined> =>
      page.evaluate(
        async ([w, c]) =>
          (await window.cove.conductorGet(w))!.sessions.find((s) => s.chatId === c)?.status,
        [ws, id]
      )
    const phone = await relayed(hello(['mac-asks', 'bulk-delete']))
    type Res = {
      ok: boolean
      result?: { text?: string; ask?: WireMacAsk }
      error?: { code: string; message: string }
    }
    let n = 0
    const call = async (method: string, params: object): Promise<Res> => {
      const id = `r${++n}`
      phone.send({ t: 'req', id, method, params })
      return (await phone.until((f) => f.t === 'res' && f.id === id)) as unknown as Res
    }
    const answer = (ask: WireMacAsk, button: string): Promise<Res> =>
      call('macAsk.answer', { id: ask.id, button })
    const up = async (kind: string): Promise<WireMacAsk> => {
      const f = (await phone.until(
        (x) => x.t === 'macAsks' && x.asks.some((a) => a.kind === kind)
      )) as Extract<ServerFrame, { t: 'macAsks' }>
      return f.asks.find((a) => a.kind === kind)!
    }

    // The clean-up card that is up on the Mac: skipped here, gone there.
    expect((await answer(await up('clean-up'), 'skip')).ok).toBe(true)
    expect(await page.evaluate(async () => (await window.cove.cleanupState()).card)).toBeNull()

    // "Clean up old agents?", raised by the Mac's own job: kept from here, nothing is deleted.
    const old = await up('old-agents')
    expect(old.items?.map((i) => i.title)).toEqual(['WD-3 Closed long ago'])
    expect((await answer(old, 'keep')).ok).toBe(true)
    expect((await page.evaluate((w) => window.cove.conductorCleanupView(w), ws)).first).toBe('keep')
    expect(await answer(old, 'now')).toMatchObject({ ok: false, error: { code: 'gone' } })
    expect(existsSync(olds)).toBe(true)

    // Delete an open agent that holds work: the three choices, then Undo; nothing is lost. (A closed
    // one goes at once with its work on a rescue branch, as on the Mac.)
    const opened = await call('macAsk.open', { kind: 'delete', workspaceId: ws, chatId: ids[0] })
    expect(opened.result?.ask, JSON.stringify(opened)).toBeTruthy()
    const del = opened.result!.ask!
    expect(del.text).toContain('2 commits on holds-work')
    expect(del.buttons.map((b) => b.id)).toEqual(['merge', 'keep', 'discard'])
    expect((await answer(del, 'discard')).ok).toBe(true)
    const pending = (await phone.until(
      (f) => f.t === 'bulkDelete' && f.event.type === 'pending'
    )) as unknown as {
      event: { undo: { batchId: string; ids: string[] } }
    }
    expect(pending.event.undo.ids).toEqual([ids[0]])
    expect(
      (await call('conductor.bulkDelete', { undo: pending.event.undo.batchId })).result
    ).toEqual({ ok: true })
    expect(existsSync(join(holds, 'holds-work-1.txt'))).toBe(true)
    expect(git(proj, 'branch', '--list', 'holds-work')).toContain('holds-work')

    // It landed on main while the question was up, its own branch untouched: no answer deletes it.
    const landed = (await call('macAsk.open', { kind: 'delete', workspaceId: ws, chatId: ids[0] }))
      .result!.ask!
    git(proj, 'merge', '-q', '--no-edit', 'holds-work')
    const told = (await answer(landed, 'keep')).result!
    expect(told.text).toContain('nothing was done. Nothing in it would be lost now')
    expect(told.ask).toBeUndefined()
    // Longer than the Undo window: a delete that had started would be over.
    await page.waitForTimeout(9_000)
    expect(await status(ids[0])).toBeTruthy()
    expect(existsSync(join(holds, 'holds-work-1.txt'))).toBe(true)
    writeFileSync(join(holds, 'next.txt'), 'next')
    git(holds, 'add', '.')
    git(holds, 'commit', '-qm', 'next')

    // Nothing held: closed at once. Work held: asked, and asked again when it changed meanwhile.
    expect((await call('macAsk.open', { kind: 'close', workspaceId: ws, chatId: ids[1] })).ok).toBe(
      true
    )
    await expect.poll(() => status(ids[1])).toBe('closed')
    const asked = (await call('macAsk.open', { kind: 'close', workspaceId: ws, chatId: ids[0] }))
      .result!.ask!
    expect(asked.title).toContain('Holds work')
    expect(asked.text).toContain('not on main yet')
    writeFileSync(join(holds, 'more.txt'), 'later')
    git(holds, 'add', '.')
    git(holds, 'commit', '-qm', 'later')
    const again = (await answer(asked, 'close')).result!
    expect(again.text).toContain('changed since you were asked')
    expect(await status(ids[0])).not.toBe('closed')
    // An app from before cannot be asked: refused in words, as ever.
    expect(
      await call('conductor.session', { workspaceId: ws, chatId: ids[0], action: 'close' })
    ).toMatchObject({ ok: false })
    expect((await answer(again.ask!, 'close')).result!.text).toContain('Closed.')
    await expect.poll(() => status(ids[0])).toBe('closed')
    expect(existsSync(join(holds, 'more.txt'))).toBe(true)

    // "Clean up now" is a yes to the agents it named: one that fell due meanwhile stays.
    await page.evaluate(() => window.cove.conductorCleanupSetDays(30))
    const due = await up('old-agents')
    expect(due.items?.map((i) => i.title)).toEqual(['WD-3 Closed long ago'])
    sql(`UPDATE chats SET conductorClosedAt=${Date.now() - 40 * 86_400_000} WHERE id='${ids[1]}'`)
    expect((await answer(due, 'now')).ok).toBe(true)
    await expect.poll(() => status(ids[2])).toBeUndefined()
    expect(existsSync(olds)).toBe(false)
    expect(await status(ids[1])).toBe('closed')
    phone.ws.close()
  } finally {
    await app.close().catch(() => undefined)
    relay.close()
  }
})
