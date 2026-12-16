import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The live stream (T3) in a real test build of the app, on this Mac's real
 * screen, with nothing of the user's touched and no event posted:
 *
 *  1. a password manager's window (a stand-in .app whose bundle id is
 *     com.bitwarden.…, showing a plain red square) is covered in every
 *     streamed picture, also while it is shown and hidden around each look;
 *  2. the dot is left out of streamed pictures (and is in them once the
 *     exclusion is switched off, to show the exclusion is what does it);
 *  3. a frame that does not come in time (the helper paused) falls back to a
 *     normal capture, and the stream is used again once it answers;
 *  4. how long a step takes: a change in the stand-in, the settle, the look.
 *
 * Opt-in (it reads the screen, which needs Screen Recording for the test's Electron):
 *
 *   npm run build && STREAM_REAL=1 STREAM_SHOTS=<dir> npx playwright test e2e/computer-stream-real.spec.ts
 */
const REAL = process.env.STREAM_REAL === '1'
const SHOTS = process.env.STREAM_SHOTS || join(__dirname, '..', '..', '..', '.superagent', 'skydive', 'real')
const helper = join(__dirname, '..', 'native', 'screenstream')
const OWNER = 'stream-real'

type Look = { ms: number; via: string; hidden: string[]; jpeg: string }

function buildStandIn(dir: string): string {
  const appDir = join(dir, 'Vault Stand-in.app', 'Contents')
  mkdirSync(join(appDir, 'MacOS'), { recursive: true })
  writeFileSync(
    join(appDir, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.bitwarden.e2e-stand-in</string>
<key>CFBundleName</key><string>Vault Stand-in</string>
<key>CFBundleExecutable</key><string>vault</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>`
  )
  const bin = join(appDir, 'MacOS', 'vault')
  const built = spawnSync('/usr/bin/clang', [
    '-fobjc-arc',
    '-framework',
    'Cocoa',
    '-framework',
    'QuartzCore',
    '-o',
    bin,
    join(__dirname, 'fixtures', 'fake-secret.m')
  ])
  expect(built.status, String(built.stderr)).toBe(0)
  return bin
}

class StandIn {
  private log = ''
  constructor(private readonly p: ChildProcess) {
    p.stdout!.on('data', (d) => (this.log += String(d)))
  }
  async ready(): Promise<void> {
    await expect.poll(() => /READY pid=\d+/.test(this.log), { timeout: 10_000 }).toBe(true)
  }
  /** Sends a command; with `wait`, until it has been drawn. */
  async send(cmd: string, wait = true): Promise<void> {
    const n = this.log.split(`OK ${cmd}`).length
    this.p.stdin!.write(`${cmd}\n`)
    if (wait) await expect.poll(() => this.log.split(`OK ${cmd}`).length, { timeout: 5000 }).toBe(n + 1)
  }
  stop(): void {
    this.p.kill()
  }
}

async function look(app: ElectronApplication): Promise<Look> {
  return app.evaluate(
    (_e, owner) =>
      (globalThis as unknown as { __coveStreamTest: { look: (o: string) => Promise<Look> } }).__coveStreamTest.look(
        owner
      ),
    OWNER
  )
}

/**
 * Pixels of a picture at screen points (main display), read in the app with
 * nativeImage: the average colour of a box, and a PNG crop of it.
 */
async function probe(
  app: ElectronApplication,
  jpeg: string,
  box: { x: number; y: number; width: number; height: number }
): Promise<{ r: number; g: number; b: number; red: number; png: string }> {
  return app.evaluate(
    ({ nativeImage, screen }, { jpeg, box }) => {
      const img = nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64'))
      const { width } = img.getSize()
      const d = screen.getPrimaryDisplay().bounds
      const k = width / d.width
      const rect = {
        x: Math.round((box.x - d.x) * k),
        y: Math.round((box.y - d.y) * k),
        width: Math.round(box.width * k),
        height: Math.round(box.height * k)
      }
      const crop = img.crop(rect)
      const px = crop.toBitmap({ scaleFactor: 1 })
      let r = 0
      let g = 0
      let b = 0
      let red = 0
      const n = px.length / 4
      for (let i = 0; i < px.length; i += 4) {
        b += px[i]
        g += px[i + 1]
        r += px[i + 2]
        if (px[i + 2] > 200 && px[i + 1] < 60 && px[i] < 60) red++
      }
      return { r: r / n, g: g / n, b: b / n, red: red / n, png: crop.toPNG().toString('base64') }
    },
    { jpeg, box }
  )
}

test('the live stream covers secrets, leaves the dot out, falls back when stale, and is fast', async () => {
  test.skip(!REAL, 'set STREAM_REAL=1: it reads this Mac’s screen')
  test.skip(!existsSync(helper), 'native/screenstream is not built here')
  test.setTimeout(240_000)
  mkdirSync(SHOTS, { recursive: true })
  const save = (name: string, b64: string): void => writeFileSync(join(SHOTS, name), Buffer.from(b64, 'base64'))
  const dir = mkdtempSync(join(tmpdir(), 'cove-stream-real-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-stream-real-data-'))
  const vault = new StandIn(spawn(buildStandIn(dir), [], { stdio: ['pipe', 'pipe', 'ignore'] }))
  await vault.ready()
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_DOT: '1',
      COVE_E2E_STREAM: '1',
      // A quiet run (no windows of the app on screen) that still shows the dot's tile for real.
      COVE_E2E_SHOW_DOT: '1',
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, unknown> = {}
  try {
    await expect.poll(() => app.windows().length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
    const dot = app.windows().find((p) => p.url().endsWith('#dot'))!
    const main = app.windows().find((p) => !p.url().endsWith('#dot'))!
    await main.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await main.reload()
    await main.waitForSelector('.sidebar', { timeout: 20_000 })
    expect((await main.evaluate(() => window.cove.setComputerUse(true))).enabled).toBe(true)
    await dot.waitForSelector('.dot-tile', { timeout: 20_000 })
    // Only the dot stays on screen: the main window is put away.
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.getURL().endsWith('#dot')) w.hide()
    })
    await app.evaluate(
      (_e, owner) =>
        (globalThis as unknown as { __coveStreamTest: { grant: (o: string) => void } }).__coveStreamTest.grant(owner),
      OWNER
    )

    // The first look starts the stream (and is a capture); then the stream answers.
    let first: Look | null = null
    await expect
      .poll(
        async () => {
          first = await look(app)
          return first.via
        },
        { timeout: 20_000, intervals: [300] }
      )
      .toBe('stream')
    save('1-stream-look.jpg', first!.jpeg)

    // Where things are, in screen points (main display, top-left origin).
    const geo = await app.evaluate(({ screen, BrowserWindow }) => {
      const d = screen.getPrimaryDisplay().bounds
      const dotWin = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('#dot'))!
      return { d, dot: dotWin.getBounds() }
    })
    const vaultBox = { x: geo.d.x + geo.d.width - 260 + 20, y: geo.d.y + geo.d.height - 120 - 140 + 20, width: 180, height: 100 }

    // 1. The stand-in password manager is covered.
    const covered = await probe(app, first!.jpeg, vaultBox)
    save('1-vault-area.png', covered.png)
    expect(first!.hidden.join(',')).toMatch(/Vault Stand-in/)
    expect(covered.red).toBeLessThan(0.02)
    // And while it comes and goes around each look: never red in a picture.
    const flips: { via: string; red: number; hidden: string[] }[] = []
    for (let i = 0; i < 12; i++) {
      await vault.send(i % 2 ? 'show' : 'hide', false)
      await new Promise((r) => setTimeout(r, (i * 13) % 60))
      const l = await look(app)
      const p = await probe(app, l.jpeg, vaultBox)
      flips.push({ via: l.via, red: p.red, hidden: l.hidden })
      if (i < 4) save(`1-flip-${i}-${l.via}.png`, p.png)
    }
    report.secret = { firstHidden: first!.hidden, flips }
    for (const f of flips) expect(f.red).toBeLessThan(0.02)
    await new Promise((r) => setTimeout(r, 300))
    await vault.send('show')

    // 2. The dot is left out of streamed pictures.
    // Its tile is put on the left of the screen, clear of any window that would be
    // covered anyway (a password manager the person has open), then measured.
    const tile = await dot.evaluate(() => {
      const r = document.querySelector('.dot-tile')!.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    await app.evaluate(
      ({ BrowserWindow, screen }, t) => {
        const d = screen.getPrimaryDisplay().bounds
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#dot'))!
        const b = w.getBounds()
        w.setBounds({ ...b, x: Math.round(d.x + 90 - t.x), y: Math.round(d.y + d.height / 2 - t.y) })
      },
      tile
    )
    await new Promise((r) => setTimeout(r, 500))
    const dotAt = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#dot'))!
      return w.getBounds()
    })
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#dot'))!.isVisible()
      )
    ).toBe(true)
    const dotBox = { x: dotAt.x + tile.x - 12, y: dotAt.y + tile.y - 12, width: tile.width + 24, height: tile.height + 24 }
    const withOut = await look(app)
    expect(withOut.via).toBe('stream')
    const out = await probe(app, withOut.jpeg, dotBox)
    save('2-dot-area-excluded.png', out.png)
    await app.evaluate(() =>
      (globalThis as unknown as { __coveStreamTest: { exclusions: (on: boolean) => void } }).__coveStreamTest.exclusions(false)
    )
    let withDot: Look | null = null
    await expect
      .poll(
        async () => {
          withDot = await look(app)
          return withDot.via
        },
        { timeout: 10_000, intervals: [300] }
      )
      .toBe('stream')
    const shown = await probe(app, withDot!.jpeg, dotBox)
    save('2-dot-area-not-excluded.png', shown.png)
    await app.evaluate(() =>
      (globalThis as unknown as { __coveStreamTest: { exclusions: (on: boolean) => void } }).__coveStreamTest.exclusions(true)
    )
    const diff = Math.abs(out.r - shown.r) + Math.abs(out.g - shown.g) + Math.abs(out.b - shown.b)
    report.dot = { box: dotBox, excluded: out, notExcluded: shown, diff }
    delete (report.dot as { excluded: { png?: string } }).excluded.png
    delete (report.dot as { notExcluded: { png?: string } }).notExcluded.png
    expect(diff).toBeGreaterThan(6)
    // Back on: confirmed again before frames are trusted.
    await expect
      .poll(async () => (await look(app)).via, { timeout: 10_000, intervals: [300] })
      .toBe('stream')

    // 3. A stale stream (helper paused): the look captures instead.
    const pid = await app.evaluate(() =>
      (globalThis as unknown as { __coveStreamTest: { helperPid: () => number | null } }).__coveStreamTest.helperPid()
    )
    expect(pid).toBeTruthy()
    process.kill(pid!, 'SIGSTOP')
    let stale: Look
    try {
      stale = await look(app)
    } finally {
      process.kill(pid!, 'SIGCONT')
    }
    save('3-stale-fallback-capture.jpg', stale.jpeg)
    const staleVault = await probe(app, stale.jpeg, vaultBox)
    expect(stale.via).not.toBe('stream')
    expect(staleVault.red).toBeLessThan(0.02)
    let back: Look | null = null
    await expect
      .poll(
        async () => {
          back = await look(app)
          return back.via
        },
        { timeout: 10_000, intervals: [200] }
      )
      .toBe('stream')
    report.stale = { via: stale.via, ms: stale.ms, thenVia: back!.via, thenMs: back!.ms }

    if (process.env.STREAM_DIAG === '1') console.log('DIAG', JSON.stringify(await app.evaluate(() => (globalThis as unknown as { __coveStreamTest: { diag: () => unknown } }).__coveStreamTest.diag())), Date.now())
    // 4. Step times. In real use the windows of the Superagent that runs computer use
    // are its own; here that is the person's running copy (which animates all the
    // time), so its process is named as own, as the app's is to its helper.
    const live = [
      Number(
        /pid = (\d+)/.exec(
          spawnSync('/usr/bin/lsappinfo', ['info', '-only', 'pid', '-app', 'dev.superagent.app']).stdout?.toString() ?? ''
        )?.[1] ?? 0
      )
    ].filter((n) => n > 0)
    await app.evaluate(
      (_e, pids) => (globalThis as unknown as { __coveStreamTest: { own: (p: number[]) => void } }).__coveStreamTest.own(pids),
      live
    )
    report.ownPids = live
    await new Promise((r) => setTimeout(r, 1500))
    if (process.env.STREAM_DIAG === '1')
      console.log('DIAG2', JSON.stringify(await app.evaluate(() => (globalThis as unknown as { __coveStreamTest: { diag: () => unknown } }).__coveStreamTest.diag())), Date.now())
    // Then: something changes on screen (the stand-in's colour), the settle, the look.
    const steps: { kind: string; settleMs: number; lookMs: number; via: string; totalMs: number }[] = []
    for (const kind of ['click', 'type'] as const)
      for (let i = 0; i < 8; i++) {
        await app.evaluate(
          (_e, owner) =>
            (globalThis as unknown as { __coveStreamTest: { arm: (o: string) => Promise<void> } }).__coveStreamTest.arm(owner),
          OWNER
        )
        const t0 = Date.now()
        await vault.send(`color ${i % 2 ? 255 : 0} ${i % 2 ? 0 : 128} ${(i * 40) % 255}`, false)
        await app.evaluate(
          (_e, a) =>
            (
              globalThis as unknown as { __coveStreamTest: { settle: (o: string, k: string) => Promise<unknown> } }
            ).__coveStreamTest.settle(a.owner, a.kind),
          { owner: OWNER, kind }
        )
        const settleMs = Date.now() - t0
        const l = await look(app)
        steps.push({ kind, settleMs, lookMs: l.ms, via: l.via, totalMs: Date.now() - t0 })
      }
    const med = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
    report.steps = {
      rows: steps,
      click: {
        settle: med(steps.filter((s) => s.kind === 'click').map((s) => s.settleMs)),
        look: med(steps.filter((s) => s.kind === 'click').map((s) => s.lookMs)),
        total: med(steps.filter((s) => s.kind === 'click').map((s) => s.totalMs))
      },
      type: {
        settle: med(steps.filter((s) => s.kind === 'type').map((s) => s.settleMs)),
        look: med(steps.filter((s) => s.kind === 'type').map((s) => s.lookMs)),
        total: med(steps.filter((s) => s.kind === 'type').map((s) => s.totalMs))
      },
      captureLookMs: stale.ms
    }
    const last = await look(app)
    save('4-after-steps.jpg', last.jpeg)
    console.log('STREAM REAL', JSON.stringify(report, null, 1))
    writeFileSync(join(SHOTS, 'report.json'), JSON.stringify(report, null, 1))
  } finally {
    vault.stop()
    await app.close().catch(() => {})
    for (const d of [dir, data]) rmSync(d, { recursive: true, force: true })
  }
})
