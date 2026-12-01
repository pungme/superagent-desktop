import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { build } from 'esbuild'
import { createServer, connect, type Socket } from 'net'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * A REAL phone (the iOS app in a simulator) against this build on a copy of the person's stores, to
 * reproduce "sometimes the iPhone app doesn't connect" (2026-12-01) by hand. Opt-in:
 *
 *   COVE_PERF_DATA=<copy> RELINK_DIR=<dir> [RELINK_PORT=8790] [COVE_APP_OUT=out-before]
 *     npx playwright test e2e/phone-relink-real.spec.ts
 *
 * It runs a local relay on RELINK_PORT and puts a small TCP proxy in front of it (RELINK_PORT+1, the
 * URL the Mac and the phone dial). Writes the pairing link to RELINK_DIR/link.txt and accepts the
 * phone that asks. Then it waits for commands, one per write of RELINK_DIR/cmd:
 *
 *   wake     what sleep + wake / an unlock does: the Mac redials (`kick`) while the relay still holds
 *            its old link (the proxy keeps the relay side of the Mac's old socket open, as a sleeping
 *            Mac leaves it), so the relay keeps the phone and re-announces it to the new link
 *   restart  quit this Mac app and start it again (the app updating / being restarted)
 *   cut      every socket through the proxy dies without a close (Wi-Fi gone, a network change)
 *   quit     end the run
 *
 * Each command's outcome and companion.log lines go to RELINK_DIR/log.txt. Launched through
 * quiet-launch.cjs: no native dialog reaches the screen. Never the live stores: COVE_PERF_DATA is a copy.
 */
const DATA = process.env.COVE_PERF_DATA
const DIR = process.env.RELINK_DIR
const PORT = Number(process.env.RELINK_PORT ?? 8790)
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')

test.skip(!DATA || !DIR || !existsSync(join(relayDir, 'src', 'node.ts')), 'set COVE_PERF_DATA and RELINK_DIR; needs the relay repo')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

function log(line: string): void {
  const l = `${new Date().toISOString()} ${line}\n`
  writeFileSync(join(DIR!, 'log.txt'), l, { flag: 'a' })
  console.log(l.trim())
}

/** The proxy: a Mac link's relay side outlives its Mac side on `wake`; `cut` drops everything silently. */
function startProxy(listen: number, target: number): { cut: () => void; holdMacLinks: (on: boolean) => void } {
  const pairs = new Set<{ down: Socket; up: Socket; mac: boolean }>()
  let hold = false
  createServer((down) => {
    const up = connect(target, '127.0.0.1')
    const pair = { down, up, mac: false }
    pairs.add(pair)
    let first = true
    down.on('data', (b) => {
      if (first) {
        first = false
        pair.mac = /^GET \/m\//.test(b.toString('latin1', 0, 16))
      }
      up.write(b)
    })
    up.on('data', (b) => down.writable && down.write(b))
    down.on('close', () => {
      // A sleeping Mac's socket is gone on the Mac, but nothing told the relay.
      if (pair.mac && hold) return
      up.destroy()
      pairs.delete(pair)
    })
    up.on('close', () => {
      down.destroy()
      pairs.delete(pair)
    })
    down.on('error', () => undefined)
    up.on('error', () => undefined)
  }).listen(listen, '127.0.0.1')
  return {
    // Silently: the far ends hear nothing until their own timers notice.
    cut: () => {
      for (const p of pairs) {
        p.down.removeAllListeners('data')
        p.up.removeAllListeners('data')
        p.down.on('data', () => undefined)
        p.up.on('data', () => undefined)
      }
      pairs.clear()
    },
    holdMacLinks: (on) => void (hold = on)
  }
}

async function launch(fake: string): Promise<{ app: ElectronApplication; page: Page }> {
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_RELAY_URL: `ws://127.0.0.1:${PORT + 1}`,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  // The app's own console (the companion's [companion] lines) beside the log.
  const out = join(DIR!, 'mac-console.txt')
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on('data', (b: Buffer) => writeFileSync(out, b, { flag: 'a' }))
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  return { app, page }
}

test('a real phone against this build: wake, restart, network cut', async () => {
  test.setTimeout(3 * 60 * 60_000)
  mkdirSync(DIR!, { recursive: true })
  rmSync(join(DIR!, 'cmd'), { force: true })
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
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { startRelay } = require(out) as { startRelay: (port: number) => { close: () => void } }
  const relay = startRelay(PORT)
  const proxy = startProxy(PORT + 1, PORT)
  const fake = mkdtempSync(join(tmpdir(), 'cove-relink-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)

  let { app, page } = await launch(fake)
  const companionLog = join(DATA!, 'companion.log')
  let logFrom = existsSync(companionLog) ? readFileSync(companionLog, 'utf8').length : 0
  const flushCompanionLog = (): void => {
    if (!existsSync(companionLog)) return
    const all = readFileSync(companionLog, 'utf8')
    for (const l of all.slice(logFrom).split('\n').filter(Boolean)) log(`  mac: ${l.slice(25)}`)
    logFrom = all.length
  }
  const acceptPhones = async (): Promise<void> => {
    const s = (await page.evaluate(() => window.cove.companionState())) as {
      pairing: { request?: unknown } | null
    }
    if (s.pairing?.request) {
      await page.evaluate(() => window.cove.companionPairDecide(true))
      log('accepted the phone')
    }
  }
  const state = async (): Promise<string> =>
    JSON.stringify(
      await page.evaluate(async () => {
        const s = (await window.cove.companionState()) as {
          relay: { state: string }
          connected: string[]
          devices: { name: string }[]
        }
        return { relay: s.relay.state, phones: s.connected.length, devices: s.devices.length }
      })
    )

  const pair = (await page.evaluate(() => window.cove.companionPairStart())) as { payload: object }
  const json = JSON.stringify(pair.payload)
  const link = `superagent://pair#${Buffer.from(json).toString('base64url')}`
  writeFileSync(join(DIR!, 'link.txt'), link)
  log(`pairing link written; relay ws://127.0.0.1:${PORT + 1}`)

  for (;;) {
    await new Promise((r) => setTimeout(r, 500))
    try {
      await acceptPhones()
    } catch {
      /* window reloading */
    }
    flushCompanionLog()
    const f = join(DIR!, 'cmd')
    if (!existsSync(f)) continue
    const cmd = readFileSync(f, 'utf8').trim()
    rmSync(f)
    log(`cmd ${cmd}; before ${await state().catch(() => '?')}`)
    if (cmd === 'quit') break
    if (cmd === 'wake') {
      proxy.holdMacLinks(true)
      await page.evaluate(() => window.cove.companionReconnect())
      await new Promise((r) => setTimeout(r, 4000))
      proxy.holdMacLinks(false)
    } else if (cmd === 'restart') {
      await app.close()
      ;({ app, page } = await launch(fake))
      await new Promise((r) => setTimeout(r, 4000))
    } else if (cmd === 'cut') {
      proxy.cut()
    }
    log(`after ${cmd}: ${await state().catch(() => '?')}`)
  }
  flushCompanionLog()
  await app.close()
  relay.close()
  expect(true).toBe(true)
})
