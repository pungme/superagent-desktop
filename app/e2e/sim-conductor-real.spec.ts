import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  chmodSync,
  copyFileSync,
  rmSync,
  readFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import { createHash } from 'crypto'

/**
 * Real data, real device: a simulator held by an agent of a Conductor shows on that agent's card as a
 * small picture; a click opens the bigger simulator in a floating panel (no backdrop: the Conductor's
 * message box and agent cards stay usable beside it; dragged by its header, resized from its corner,
 * its place kept) where a real tap and a real swipe reach the device; the float / panel / thumbnail
 * costs are measured against the old docked pane.
 *
 * COVE_PERF_DATA = a data_copy (cloned here with cp -c), SIMC_UDID = a BOOTED device nobody else uses
 * (never the one another agent holds), SIMC_PROJECT (default wepush), SIMC_SHOTS = folder for pictures
 * (the window's HTML plus the device's own screenshot drawn at the native layer's rectangle, composed by
 * scripts/_compose-layers.py: a page capture alone shows no native layer), SIMC_NUMBERS = json file.
 * The pointer is Playwright's, inside the app's page; it never touches the real mouse.
 */
const DATA = process.env.COVE_PERF_DATA
const UDID = process.env.SIMC_UDID
const OUT = process.env.SIMC_SHOTS
const PROJECT = process.env.SIMC_PROJECT ?? 'wepush'
test.skip(!DATA || !UDID, 'set COVE_PERF_DATA and SIMC_UDID')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

const sh = (cmd: string, args: string[]): string =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout: 60_000 })

/** The device's own screen, hashed, so "the tap did something" is a fact about the device. */
function deviceHash(): string {
  const f = join(tmpdir(), `simc-${process.pid}.png`)
  sh('xcrun', ['simctl', 'io', UDID!, 'screenshot', '--type=png', f])
  return createHash('md5').update(readFileSync(f)).digest('hex')
}

/** %CPU now of processes that belong to the simulator side (CoreSimulator, SimRender, the device's own). */
function simSideCpu(): number {
  const out = sh('ps', ['-axo', '%cpu=,command='])
  let sum = 0
  for (const line of out.split('\n')) {
    if (!/CoreSimulator|SimRender|SimulatorTrampoline|launchd_sim|simdiskimaged/.test(line))
      continue
    if (!line.includes(UDID!) && !/SimRender|CoreSimulatorService/.test(line)) continue
    sum += parseFloat(line.trim().split(/\s+/)[0]) || 0
  }
  return sum
}

async function launch(
  dataDir: string,
  extra: Record<string, string> = {}
): Promise<{ app: ElectronApplication; page: Page; fake: string }> {
  const fake = mkdtempSync(join(tmpdir(), 'cove-simc-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: dataDir,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production',
      ...extra
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  return { app, page, fake }
}

/** Records every rectangle the page gives the native screen layer (CSS px = window px at zoom 1). */
async function recordBounds(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __b: Record<string, number[]> }
    g.__b = {}
    ipcMain.on(
      'sim:view-bounds',
      (_e, udid: string, r: { x: number; y: number; width: number; height: number }) => {
        g.__b[udid] = [r.x, r.y, r.width, r.height]
      }
    )
  })
}
const layerRect = (app: ElectronApplication): Promise<number[] | undefined> =>
  app.evaluate(
    (_x, u) => (globalThis as unknown as { __b: Record<string, number[]> }).__b[u as string],
    UDID!
  )

async function shoot(
  app: ElectronApplication,
  page: Page,
  name: string,
  withDevice: boolean
): Promise<void> {
  if (!OUT) return
  await page.waitForTimeout(500)
  const parts = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const [cw, ch] = win.getContentSize()
    const main = await win.webContents.capturePage()
    return [{ png: main.toPNG().toString('base64'), x: 0, y: 0, w: cw, h: ch }]
  })
  // The sidebar is a transparent vibrancy layer a page capture cannot include: draw the window's own
  // surface (light or dark, as the page says) under it, or a dark sidebar shows light text on white.
  const dark = await page.evaluate(
    () => document.documentElement.getAttribute('data-theme') === 'dark'
  )
  const first = parts[0] as { w: number; h: number }
  const under = await page.evaluate(
    ([d, w, h]) => {
      const c = document.createElement('canvas')
      c.width = (w as number) * 2
      c.height = (h as number) * 2
      const g = c.getContext('2d')!
      g.fillStyle = d ? '#1b1c20' : '#f2f2f4'
      g.fillRect(0, 0, c.width, c.height)
      return c.toDataURL('image/png').split(',')[1]
    },
    [dark, first.w, first.h]
  )
  ;(parts as unknown[]).unshift({ png: under, x: 0, y: 0, w: first.w, h: first.h })
  const r = await layerRect(app)
  if (withDevice && r) {
    const f = join(tmpdir(), `simc-shot-${process.pid}.png`)
    sh('xcrun', ['simctl', 'io', UDID!, 'screenshot', '--type=png', f])
    ;(parts as unknown[]).push({
      png: readFileSync(f).toString('base64'),
      x: r[0],
      y: r[1],
      w: r[2],
      h: r[3]
    })
  }
  const json = join(OUT, `${name}.layers.json`)
  writeFileSync(json, JSON.stringify(parts))
  execFileSync('python3', [
    join(__dirname, '..', 'scripts', '_compose-layers.py'),
    json,
    join(OUT, `${name}.png`)
  ])
  rmSync(json)
}

const theme = (page: Page, dark: boolean): Promise<void> =>
  page.evaluate((d) => {
    document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
    window.cove.setTheme?.(d ? 'dark' : 'light')
  }, dark)

/** Playwright sometimes loses an evaluate's promise ("garbage collected"); a measurement just asks again. */
async function again<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f()
    } catch (e) {
      if (i >= 3 || !String(e).includes('garbage collected')) throw e
    }
  }
}

const cpuNow = (app: ElectronApplication): Promise<number> =>
  again(() =>
    app.evaluate(({ app: a }) =>
      a
        .getAppMetrics()
        .filter((m) => m.type === 'Tab' || m.type === 'Browser' || m.type === 'GPU')
        .reduce((s, m) => s + m.cpu.percentCPUUsage, 0)
    )
  )

/** App processes' CPU and the simulator side's, over `ms`, plus the page's frame rate. */
async function measure(
  app: ElectronApplication,
  page: Page,
  ms = 6000
): Promise<Record<string, number>> {
  await cpuNow(app)
  const fpsP = page.evaluate(
    (dur) =>
      new Promise<number>((res) => {
        let n = 0
        const t0 = performance.now()
        const tick = (): void => {
          n++
          if (performance.now() - t0 < dur) requestAnimationFrame(tick)
          else res((n * 1000) / (performance.now() - t0))
        }
        requestAnimationFrame(tick)
      }),
    ms
  )
  const sims: number[] = []
  const t = setInterval(() => sims.push(simSideCpu()), 1000)
  await page.waitForTimeout(ms)
  clearInterval(t)
  const app_ = await cpuNow(app)
  const parts = await again(() =>
    app.evaluate(({ app: a }) =>
      a
        .getAppMetrics()
        .map((m) => `${m.type}${m.name ? ':' + m.name : ''}=${m.cpu.percentCPUUsage.toFixed(1)}`)
    )
  )
  console.log('SIMC   by process', parts.join(' '))
  const fps = await fpsP
  const sim = sims.length ? sims.reduce((a, b) => a + b, 0) / sims.length : 0
  return { appCpuPct: +app_.toFixed(1), simSideCpuPct: +sim.toFixed(1), pageFps: +fps.toFixed(1) }
}

const numbers: Record<string, unknown> = {}

/** Three runs, the median of each number: one 6 s window of an app with live agents is too noisy to compare. */
async function measure3(
  app: ElectronApplication,
  page: Page,
  ms = 5000
): Promise<Record<string, number>> {
  const runs: Record<string, number>[] = []
  for (let i = 0; i < 3; i++) runs.push(await measure(app, page, ms))
  const med = (k: string): number => runs.map((r) => r[k]).sort((a, b) => a - b)[1]
  return {
    appCpuPct: med('appCpuPct'),
    simSideCpuPct: med('simSideCpuPct'),
    pageFps: med('pageFps')
  }
}

/** A page with a CSS animation, served on loopback: the device's Safari draws it, so the stream has a moving picture. */
async function animationPage(): Promise<{ url: string; server: Server }> {
  const server = createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(
      "<meta name=viewport content='width=device-width'><body style='margin:0;background:#111'><div style='width:140px;height:140px;margin:240px auto;border-radius:30px;background:linear-gradient(135deg,#34c759,#0a84ff);animation:s 1.2s linear infinite'></div><style>@keyframes s{to{transform:rotate(360deg)}}</style>"
    )
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, server }
}

test('real: a Conductor agent holds a running simulator: card thumbnail, floating panel, tap, swipe, busy, cost', async () => {
  test.setTimeout(600_000)
  if (OUT) mkdirSync(OUT, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'cove-simc-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  sh('xcrun', ['simctl', 'launch', UDID!, 'com.apple.Preferences'])
  const anim = await animationPage()
  const animUrl = anim.url
  const { app, page, fake } = await launch(data)
  try {
    await recordBounds(app)
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForTimeout(3000)
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    // The Conductor that was on screen may be a small one: SIMC_PROJECT picks the one to test.
    if (!(await panel.count()) || process.env.SIMC_PROJECT) {
      const row = page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: PROJECT })
        .first()
        .locator('.sidebar-conductor-name')
      await row.click()
    }
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const cards = page.locator('[data-testid="conductor-session"]').filter({ visible: true })
    const n = await cards.count()
    console.log('SIMC agents in the list', n)
    expect(n).toBeGreaterThanOrEqual(17)
    const chats = await cards.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.chat))
    const holder = chats[2]!
    const other = chats[5]!

    // No agent holds a simulator yet: no card carries a picture.
    await page.waitForTimeout(5000)
    await expect(page.getByTestId('conductor-sim-thumb')).toHaveCount(0)

    numbers.noSimulatorHeld = await measure3(app, page)
    console.log('SIMC noSimulatorHeld', JSON.stringify(numbers.noSimulatorHeld))

    // This agent now holds the running device (the same note its pane / tools make).
    await page.evaluate(([c, u]) => window.cove.simNoteOpen(c, u), [holder, UDID!])
    const thumb = page.locator(
      `[data-testid="conductor-session"][data-chat="${holder}"] [data-testid="conductor-sim-thumb"]`
    )
    await expect(thumb).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('conductor-sim-thumb')).toHaveCount(1)
    // The picture is only grabbed while the card is on screen; with every agent listed (2eaceba2)
    // the holder's card can start below the fold, as it would for a person, who scrolls to it.
    await thumb.scrollIntoViewIfNeeded()
    await expect(thumb.locator('img')).toBeVisible({ timeout: 15_000 })
    await expect(thumb).toContainText('running')
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `1-card-thumbnail-${dark ? 'dark' : 'light'}`, false)
    }
    await theme(page, false)

    // Thumbnails cost: stills, 17+ cards, one holder.
    numbers.thumbnailOnly = await measure3(app, page)
    console.log('SIMC thumbnailOnly', JSON.stringify(numbers.thumbnailOnly))

    // Click: the bigger simulator, live, in a floating panel.
    await expect(thumb).toBeVisible()
    await thumb.scrollIntoViewIfNeeded()
    const t0 = Date.now()
    await thumb.dispatchEvent('click')
    await page.evaluate(() => localStorage.removeItem('cove.simPanelPlace'))
    const modal = page.locator('[data-testid="sim-float"][data-mode="panel"]')
    await expect(modal).toBeVisible({ timeout: 10_000 })
    numbers.modalOpenMs = Date.now() - t0
    await expect(modal.locator('.sim-toolbar')).toBeVisible()
    await expect.poll(() => layerRect(app), { timeout: 20_000 }).toBeTruthy()
    await page.waitForTimeout(1500)
    const stage = modal.locator('.sim-stage')
    const sb = (await stage.boundingBox())!
    const r = (await layerRect(app))!
    console.log('SIMC native layer rect', JSON.stringify(r), 'stage', JSON.stringify(sb))
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `2-panel-${dark ? 'dark' : 'light'}`, true)
    }
    await theme(page, false)

    // A real swipe: drag the list up. The device's own screen must change.
    // An iPad's Settings is two columns and its list fits the screen: open Accessibility (a long
    // page) with a real tap first, then swipe that page.
    const ipad = r[2] / r[3] > 0.6
    if (ipad) {
      const before = deviceHash()
      await page.mouse.click(r[0] + r[2] * 0.2, r[1] + r[3] * 0.255)
      await page.waitForTimeout(1500)
      expect(deviceHash()).not.toBe(before)
    }
    const h0 = deviceHash()
    const cx = r[0] + r[2] * (ipad ? 0.65 : 0.5)
    await page.mouse.move(cx, r[1] + r[3] * 0.75)
    await page.mouse.down()
    await page.mouse.move(cx, r[1] + r[3] * 0.5, { steps: 6 })
    await page.mouse.move(cx, r[1] + r[3] * 0.25, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(1500)
    const h1 = deviceHash()
    numbers.swipeChangedDevice = h0 !== h1
    console.log('SIMC swipe changed the device screen:', h0 !== h1)
    expect(h1).not.toBe(h0)
    await shoot(app, page, '3-panel-after-swipe-light', true)

    // A real tap on a row. The device must navigate.
    await page.mouse.click(ipad ? r[0] + r[2] * 0.2 : cx, r[1] + r[3] * (ipad ? 0.3 : 0.3))
    await page.waitForTimeout(1500)
    const h2 = deviceHash()
    numbers.tapChangedDevice = h1 !== h2
    console.log('SIMC tap changed the device screen:', h1 !== h2)
    expect(h2).not.toBe(h1)
    await shoot(app, page, '4-panel-after-tap-light', true)

    // It floats: nothing dims or blocks the view, and the Conductor works beside it.
    await expect(page.locator('.sim-float-backdrop')).toHaveCount(0)
    const composer = page.locator('[data-conductor-main] textarea.easy-input:visible').first()
    await composer.click() // fails if anything (the panel) covers the box
    const words = 'typed while the simulator floats'
    await composer.pressSequentially(words)
    await expect(composer).toHaveValue(words)
    // An Esc in the message box is the box's, never the panel's.
    await page.keyboard.press('Escape')
    await expect(modal).toBeVisible()
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `2b-panel-typing-${dark ? 'dark' : 'light'}`, true)
    }
    await theme(page, false)
    await composer.fill('')
    // An agent card opens while the panel stays where it is, live.
    const cardBox = (await modal.boundingBox())!
    const freeCard = await cards.evaluateAll(
      (els, b) => {
        for (const e of els) {
          const o = e.querySelector('.cr-open') as HTMLElement | null
          if (!o) continue
          const r = o.getBoundingClientRect()
          const cx = r.left + Math.min(40, r.width / 2)
          const cy = r.top + r.height / 2
          if (cy < 60 || cy > innerHeight - 20) continue
          if (cx > b.x && cx < b.x + b.width && cy > b.y && cy < b.y + b.height) continue
          return (e as HTMLElement).dataset.chat ?? null
        }
        return null
      },
      { x: cardBox.x, y: cardBox.y, width: cardBox.width, height: cardBox.height }
    )
    expect(freeCard).toBeTruthy()
    await page
      .locator(`[data-testid="conductor-session"][data-chat="${freeCard}"] .cr-open:visible`)
      .first()
      .click()
    await expect(page.getByTestId('agent-docked-chat').filter({ visible: true })).toHaveCount(1, {
      timeout: 10_000
    })
    await expect(modal).toBeVisible()
    expect(await modal.boundingBox()).toEqual(cardBox)
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `2c-panel-agent-opened-${dark ? 'dark' : 'light'}`, true)
    }
    await theme(page, false)
    await page.locator('.cd-insp-back:visible').first().click()
    await expect(cards.first()).toBeVisible({ timeout: 10_000 })
    await expect(modal).toBeVisible()

    // Drag by the header, resize from the corner; the native screen follows; the place is kept.
    const p0 = (await modal.boundingBox())!
    const hd = { x: p0.x + 60, y: p0.y + 14 }
    await page.mouse.move(hd.x, hd.y)
    await page.mouse.down()
    await page.mouse.move(hd.x + 120, hd.y + 10, { steps: 5 })
    await page.mouse.move(hd.x + 240, hd.y + 20, { steps: 5 })
    await page.mouse.up()
    await page.waitForTimeout(600)
    const p1 = (await modal.boundingBox())!
    console.log('SIMC panel drag', JSON.stringify(p0), '→', JSON.stringify(p1))
    expect(Math.round(p1.x - p0.x)).toBe(240)
    expect(Math.round(p1.y - p0.y)).toBe(20)
    await expect
      .poll(async () => Math.round(((await layerRect(app)) ?? [0])[0] - r[0]), { timeout: 5000 })
      .toBe(240)
    const grip = modal.getByTestId('sim-float-resize')
    const g = (await grip.boundingBox())!
    await page.mouse.move(g.x + 9, g.y + 9)
    await page.mouse.down()
    await page.mouse.move(g.x + 9, g.y - 60, { steps: 4 })
    await page.mouse.move(g.x + 9, g.y - 120, { steps: 4 })
    await page.mouse.up()
    await page.waitForTimeout(800)
    const p2 = (await modal.boundingBox())!
    console.log('SIMC panel resize', JSON.stringify(p1), '→', JSON.stringify(p2))
    // Pressed at g.y + 9, released at g.y - 120: the pointer went up 129 px, and so did the bottom edge.
    expect(Math.round(p1.height - p2.height)).toBe(129)
    // The right edge stays where the person put it.
    expect(Math.abs(p2.x + p2.width - (p1.x + p1.width))).toBeLessThan(1.5)
    const l3 = (await layerRect(app))!
    expect(l3[3]).toBeLessThan(r[3] - 80)
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `2d-panel-moved-resized-${dark ? 'dark' : 'light'}`, true)
    }
    await theme(page, false)
    await modal.getByTestId('sim-float-shrink').click()
    await expect(modal).toHaveCount(0)
    await thumb.dispatchEvent('click')
    await expect(modal).toBeVisible()
    await page.waitForTimeout(500)
    const p3 = (await modal.boundingBox())!
    expect(Math.abs(p3.x - p2.x)).toBeLessThan(1.5)
    expect(Math.abs(p3.y - p2.y)).toBeLessThan(1.5)
    expect(Math.abs(p3.height - p2.height)).toBeLessThan(1.5)
    await page.evaluate(() => localStorage.removeItem('cove.simPanelPlace'))

    // Close it.
    await modal.getByTestId('sim-float-shrink').click()
    await expect(modal).toHaveCount(0)

    // Costs with a moving picture on the device.
    sh('xcrun', ['simctl', 'openurl', UDID!, animUrl])
    await page.waitForTimeout(2500)
    numbers.modalStreaming = await (async () => {
      await thumb.dispatchEvent('click')
      await expect(modal).toBeVisible()
      await page.waitForTimeout(2500)
      const m = await measure(app, page, 6000)
      await modal.getByTestId('sim-float-shrink').click()
      return m
    })()
    console.log('SIMC modalStreaming', JSON.stringify(numbers.modalStreaming))
    numbers.cardThumbsMovingDevice = await measure3(app, page)
    console.log('SIMC cardThumbsMovingDevice', JSON.stringify(numbers.cardThumbsMovingDevice))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
    await page.waitForTimeout(1500)
    numbers.windowHidden = await measure(app, page, 5000)
    console.log('SIMC windowHidden', JSON.stringify(numbers.windowHidden))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive())
    await page.waitForTimeout(1000)

    // Opened: the holder's agent opened in the Conductor shows its simulator as the small floating
    // preview. A drag moves it (and the native screen with it); a click (no drag) opens it bigger.
    await page.evaluate(() => localStorage.removeItem('cove.simFloatPlace'))
    await page.locator(`[data-testid="conductor-session"][data-chat="${holder}"] .cr-open`).click()
    const mini = page.locator('[data-testid="sim-float"][data-mode="mini"]')
    await expect(mini).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => layerRect(app), { timeout: 20_000 }).toBeTruthy()
    await page.waitForTimeout(1500)
    const m0 = (await mini.boundingBox())!
    const l0 = (await layerRect(app))!
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `7-opened-mini-${dark ? 'dark' : 'light'}`, true)
    }
    await theme(page, false)
    const grab = { x: m0.x + m0.width / 2, y: m0.y + 12 }
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await page.mouse.move(grab.x - 150, grab.y + 60, { steps: 5 })
    await page.mouse.move(grab.x - 300, grab.y + 120, { steps: 5 })
    await page.mouse.up()
    await page.waitForTimeout(800)
    const m1 = (await mini.boundingBox())!
    const l1 = (await layerRect(app))!
    console.log('SIMC drag float', JSON.stringify(m0), '→', JSON.stringify(m1))
    console.log('SIMC drag layer', JSON.stringify(l0), '→', JSON.stringify(l1))
    expect(Math.round(m0.x - m1.x)).toBe(300)
    expect(Math.round(m1.y - m0.y)).toBe(120)
    // The native screen layer followed the box.
    expect(Math.round(l0[0] - l1[0])).toBe(300)
    expect(Math.round(l1[1] - l0[1])).toBe(120)
    expect(
      JSON.parse((await page.evaluate(() => localStorage.getItem('cove.simFloatPlace')))!)
    ).toBeTruthy()
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `8-opened-mini-dragged-${dark ? 'dark' : 'light'}`, true)
    }
    await theme(page, false)
    await mini.locator('.sim-float-hit').click()
    const opened = page.locator('[data-testid="sim-float"][data-mode="panel"]')
    await expect(opened).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1200)
    const l2 = (await layerRect(app))!
    console.log('SIMC opened modal layer', JSON.stringify(l2))
    expect(l2[2]).toBeGreaterThan(l1[2] * 1.5)
    await shoot(app, page, '9-opened-panel-light', true)
    await opened.getByTestId('sim-float-shrink').click()
    await expect(mini).toBeVisible()
    // Back to the list (Esc from the opened agent with nothing typed).
    await page
      .locator('body')
      .click({ position: { x: 5, y: 5 } })
      .catch(() => undefined)
    await page.keyboard.press('Escape')
    await expect(cards.first()).toBeVisible({ timeout: 10_000 })

    // Busy: another agent waits for a device someone holds (state swapped in; the names are real agents').
    const names = await cards.evaluateAll((els) =>
      els.slice(0, 8).map((e) => (e.querySelector('.cr-title')?.textContent ?? '').trim())
    )
    await app.evaluate(({ ipcMain }, c) => {
      ipcMain.removeHandler('sim:busy-state')
      ipcMain.handle('sim:busy-state', (_e, chatId: string) =>
        chatId === c
          ? {
              mine: null,
              waiting: {
                device: 'iPad Pro',
                holder: '#201 Wrapped 2026 build + launch',
                kind: 'testing',
                line: 'waiting',
                since: 1
              },
              free: [{ udid: 'X', name: 'iPhone 17', runtime: 'iOS 27', state: 'Shutdown' }]
            }
          : { mine: null, waiting: null, free: [] }
      )
    }, other)
    await page.locator(`[data-testid="conductor-session"][data-chat="${other}"] .cr-open`).click()
    const busy = page.getByTestId('sim-float-busy')
    await expect(busy).toBeVisible({ timeout: 15_000 })
    await expect(busy).toContainText('iPad Pro is busy')
    console.log('SIMC busy card on agent:', names[5])
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `5-busy-${dark ? 'dark' : 'light'}`, false)
    }
    await busy.click()
    await expect(page.locator('.sim-float-free-row')).toHaveCount(1)
    for (const dark of [false, true]) {
      await theme(page, dark)
      await shoot(app, page, `6-busy-panel-${dark ? 'dark' : 'light'}`, false)
    }
    if (process.env.SIMC_NUMBERS)
      writeFileSync(process.env.SIMC_NUMBERS, JSON.stringify(numbers, null, 2))
  } finally {
    await app.close()
    anim.server.close()
    for (const d of [data, fake]) rmSync(d, { recursive: true, force: true })
  }
})

test('baseline: the OLD docked pane on the same real device (cost to compare)', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-simc-base-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-simc-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const anim = await animationPage()
  const animUrl = anim.url
  const { app, page, fake } = await launch(data, { COVE_E2E_PROJECT: proj })
  try {
    await recordBounds(app)
    await page.evaluate(async (udid) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      localStorage.setItem(`cove.simDevice:${ws.id}`, udid)
      localStorage.setItem(`simOpen:${ws.id}`, '1')
    }, UDID!)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.locator('.sidebar-item', { hasText: 'e2e-project' }).first().click()
    await expect(page.locator('.sim-pane')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => layerRect(app), { timeout: 20_000 }).toBeTruthy()
    sh('xcrun', ['simctl', 'openurl', UDID!, animUrl])
    await page.waitForTimeout(3000)
    numbers.oldPaneStreaming = await measure(app, page, 6000)
    console.log('SIMC oldPaneStreaming', JSON.stringify(numbers.oldPaneStreaming))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
    await page.waitForTimeout(1500)
    numbers.oldPaneHidden = await measure(app, page, 5000)
    console.log('SIMC oldPaneHidden', JSON.stringify(numbers.oldPaneHidden))
    if (process.env.SIMC_NUMBERS) {
      let prev: Record<string, unknown> = {}
      try {
        prev = JSON.parse(readFileSync(process.env.SIMC_NUMBERS, 'utf8'))
      } catch {
        /* first test did not write */
      }
      writeFileSync(process.env.SIMC_NUMBERS, JSON.stringify({ ...prev, ...numbers }, null, 2))
    }
  } finally {
    await app.close()
    anim.server.close()
    for (const d of [data, proj, fake]) rmSync(d, { recursive: true, force: true })
  }
})
