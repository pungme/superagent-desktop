import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The floating simulator: a small live preview that floats over the app, expands into a floating panel you can
 * work the device in, and says who holds the device when it is busy. No real device: main is made to
 * stream fake frames (~20 fps) and to answer the busy-state question. 18 conversations are seeded so
 * the sidebar is real-shaped. SIMFLOAT_SHOTS=<dir> writes light and dark pictures; the numbers
 * (frame rate while moving it, renderer CPU idle) print as SIMFLOAT_METRICS lines.
 * The pointer used here is Playwright's, inside the app's own page; it never touches the real mouse.
 */
test('floating simulator: preview, panel, busy, place, cost', async () => {
  test.setTimeout(180_000)
  const shots = process.env.SIMFLOAT_SHOTS
  if (shots) mkdirSync(shots, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'cove-simfloat-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-simfloat-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    await window.setViewportSize({ width: 1440, height: 900 })
    const UDID = 'FAKE-0000-1111-2222-333333333333'
    await app.evaluate(({ ipcMain }, udid) => {
      const g = globalThis as unknown as { __simFloat: Record<string, unknown>; __frames: number }
      g.__simFloat = { mine: udid, waiting: null, free: [] }
      g.__frames = 0
      const swap = (ch: string, fn: (...a: unknown[]) => unknown): void => {
        ipcMain.removeHandler(ch)
        ipcMain.handle(ch, (_e, ...a: unknown[]) => fn(...a))
      }
      swap('sim:list', () => [{ udid, name: 'iPhone 17 Pro', state: 'Booted', runtime: 'iOS 27' }])
      swap('sim:for-chat', () => (g.__simFloat.mine as string | null) ?? null)
      swap('sim:busy-state', () => g.__simFloat)
      swap('sim:take-free', () => true)
      swap('sim:view-attach', () => ({ ok: false, error: 'fake: streamed' }))
      swap('sim:view-detach', () => undefined)
      swap('sim:screens', () => [])
      swap('sim:orientation', () => 'portrait')
      swap('sim:hid-ready', () => true)
      swap('sim:has-input', () => true)
      const svg =
        "<svg xmlns='http://www.w3.org/2000/svg' width='402' height='874'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#3b82f6'/><stop offset='1' stop-color='#a855f7'/></linearGradient></defs><rect width='402' height='874' fill='url(#g)'/><rect x='40' y='120' width='322' height='60' rx='16' fill='white' fill-opacity='.85'/><rect x='40' y='210' width='322' height='160' rx='20' fill='white' fill-opacity='.6'/><rect x='40' y='400' width='322' height='160' rx='20' fill='white' fill-opacity='.6'/></svg>"
      const png = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg)
      const timers = new Map<string, ReturnType<typeof setInterval>>()
      ipcMain.removeAllListeners('sim:stream-start')
      ipcMain.on('sim:stream-start', (e) => {
        const wc = e.sender
        if (timers.has(udid)) clearInterval(timers.get(udid)!)
        timers.set(
          udid,
          setInterval(() => {
            g.__frames++
            if (!wc.isDestroyed())
              wc.send(`sim:frame:${udid}`, { url: png, width: 402, height: 874 })
          }, 50)
        )
      })
      ipcMain.removeAllListeners('sim:stream-stop')
      ipcMain.on('sim:stream-stop', () => {
        if (timers.has(udid)) clearInterval(timers.get(udid)!)
        timers.delete(udid)
      })
    }, UDID)
    await window.evaluate(async (udid) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      for (let i = 0; i < 17; i++) await window.cove.chatCreate(ws.id)
      localStorage.setItem(`cove.simDevice:${ws.id}`, udid)
    }, UDID)
    const open = async (): Promise<void> => {
      await window.waitForSelector('.sidebar', { timeout: 20_000 })
      await window.locator('.sidebar-item', { hasText: 'e2e-project' }).first().click()
    }
    await window.reload()
    await open()

    const float = window.locator('[data-testid="sim-float"]')
    await expect(float).toBeVisible({ timeout: 20_000 })
    await expect(float).toHaveAttribute('data-mode', 'mini')
    const shot = async (name: string): Promise<void> => {
      if (shots) await window.screenshot({ path: join(shots, `${name}.png`) })
    }
    const themes: ('dark' | 'light')[] = ['dark', 'light']
    const setTheme = async (t: 'dark' | 'light'): Promise<void> => {
      await app.evaluate(({ nativeTheme }, th) => {
        nativeTheme.themeSource = th
      }, t)
      await window.evaluate((th) => {
        void window.cove.setTheme?.(th)
        document.documentElement.setAttribute('data-theme', th)
      }, t)
      await window.waitForTimeout(400)
    }

    // 1. small, whole inside the window, clear of the bottom-centre composer.
    const b1 = (await float.boundingBox())!
    expect(b1.width).toBeLessThan(260)
    expect(b1.y).toBeGreaterThanOrEqual(0)
    expect(b1.x + b1.width).toBeLessThanOrEqual(1440)
    expect(b1.y + b1.height).toBeLessThan(900 - 140)
    for (const t of themes) {
      await setTheme(t)
      await shot(`float-mini-${t}`)
    }
    await setTheme('dark')

    // 2. move it; it stays where it was put, also after a reload.
    const head = float.locator('.sim-float-head')
    const hb = (await head.boundingBox())!
    await window.mouse.move(hb.x + 30, hb.y + 10)
    await window.mouse.down()
    await window.mouse.move(hb.x - 170, hb.y + 120, { steps: 8 })
    await window.mouse.up()
    const b2 = (await float.boundingBox())!
    expect(Math.round(b1.x - b2.x)).toBeGreaterThan(150)
    await expect(float).toHaveAttribute('data-mode', 'mini')
    await window.reload()
    await open()
    await expect(float).toBeVisible({ timeout: 20_000 })
    const b3 = (await float.boundingBox())!
    expect(Math.abs(b3.x - b2.x)).toBeLessThan(2)
    expect(Math.abs(b3.y - b2.y)).toBeLessThan(2)

    // 3. click it: the floating panel (no backdrop). Esc (once worked in) or the shrink button brings it back.
    const t0 = Date.now()
    await float.locator('.sim-float-hit').click()
    await expect(float).toHaveAttribute('data-mode', 'panel')
    const expandMs = Date.now() - t0
    const bm = (await float.boundingBox())!
    expect(bm.height).toBeGreaterThan(b3.height * 2)
    expect(bm.height).toBeLessThanOrEqual(900)
    await expect(float.locator('.sim-toolbar')).toBeVisible()
    for (const t of themes) {
      await setTheme(t)
      await shot(`float-panel-${t}`)
    }
    await setTheme('dark')
    await expect(window.locator('.sim-float-backdrop')).toHaveCount(0)
    await float.locator('.sim-float-title').click()
    await window.keyboard.press('Escape')
    await expect(float).toHaveAttribute('data-mode', 'mini')
    await float.locator('[data-testid="sim-float-expand"]').click()
    await expect(float).toHaveAttribute('data-mode', 'panel')
    await float.locator('[data-testid="sim-float-shrink"]').click()
    await expect(float).toHaveAttribute('data-mode', 'mini')

    // 4. busy: another agent holds the device this conversation's agent waits for.
    await app.evaluate(() => {
      ;(globalThis as unknown as { __simFloat: unknown }).__simFloat = {
        mine: null,
        waiting: {
          device: 'iPad Pro',
          holder: '#201 Wrapped 2026 build + launch',
          kind: 'testing',
          line: 'waiting',
          since: 1
        },
        free: [
          { udid: 'A', name: 'iPhone 17 Pro', runtime: 'iOS 27', state: 'Shutdown' },
          { udid: 'B', name: 'iPhone Duo', runtime: 'iOS 27', state: 'Booted' }
        ]
      }
    })
    const busy = float.locator('[data-testid="sim-float-busy"]')
    await expect(busy).toBeVisible({ timeout: 8_000 })
    await expect(busy).toContainText('iPad Pro is busy')
    await expect(busy).toContainText('#201 Wrapped 2026 build + launch')
    await expect(busy).toContainText('running a test')
    await expect(busy).toContainText('2 other devices are free')
    for (const t of themes) {
      await setTheme(t)
      await shot(`float-busy-${t}`)
    }
    await setTheme('dark')
    await busy.click()
    await expect(float).toHaveAttribute('data-mode', 'panel')
    await expect(float.locator('.sim-float-free-row')).toHaveCount(2)
    for (const t of themes) {
      await setTheme(t)
      await shot(`float-busy-panel-${t}`)
    }
    await setTheme('dark')
    await float.locator('.sim-float-title').click()
    await window.keyboard.press('Escape')
    await expect(float).toHaveAttribute('data-mode', 'mini')

    // 5. cost. Back to a live device; frame rate while moving it, CPU idle.
    await app.evaluate(() => {
      ;(globalThis as unknown as { __simFloat: unknown }).__simFloat = {
        mine: 'FAKE-0000-1111-2222-333333333333',
        waiting: null,
        free: []
      }
    })
    await expect(float.locator('.sim-pane')).toBeVisible({ timeout: 8_000 })
    const cpu = async (ms: number): Promise<number> => {
      const read = (): Promise<number> =>
        app.evaluate(({ app: a }) =>
          a
            .getAppMetrics()
            .filter((m) => m.type === 'Tab' || m.type === 'Browser' || m.type === 'GPU')
            .reduce((s, m) => s + m.cpu.percentCPUUsage, 0)
        )
      await read()
      await window.waitForTimeout(ms)
      return read()
    }
    const idle = await cpu(3000)
    const h2 = (await head.boundingBox())!
    const fpsP = window.evaluate(
      () =>
        new Promise<number>((res) => {
          let n = 0
          const t0 = performance.now()
          const tick = (): void => {
            n++
            if (performance.now() - t0 < 2000) requestAnimationFrame(tick)
            else res((n * 1000) / (performance.now() - t0))
          }
          requestAnimationFrame(tick)
        })
    )
    await window.mouse.move(h2.x + 30, h2.y + 10)
    await window.mouse.down()
    for (let i = 0; i < 40; i++) {
      await window.mouse.move(h2.x + 30 - i * 5, h2.y + 10 + (i % 2 ? 20 : 0))
      await window.waitForTimeout(40)
    }
    await window.mouse.up()
    const fps = await fpsP
    console.log(
      `SIMFLOAT_METRICS ${JSON.stringify({ idleCpuPct: +idle.toFixed(1), moveFps: +fps.toFixed(1), expandMs })}`
    )
    expect(fps).toBeGreaterThan(40)
    const frames = await app.evaluate(
      () => (globalThis as unknown as { __frames: number }).__frames
    )
    expect(frames).toBeGreaterThan(0)

    // 6. closing it away: gone, and stays gone for this device.
    await float.locator('[data-testid="sim-float-close"]').click()
    await expect(float).toHaveCount(0)
    await window.waitForTimeout(3500)
    await expect(float).toHaveCount(0)
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})

test('baseline: the docked pane with the same fake stream (cost to compare)', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-simbase-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-simbase-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    await window.setViewportSize({ width: 1440, height: 900 })
    const UDID = 'FAKE-0000-1111-2222-333333333333'
    await app.evaluate(({ ipcMain }, udid) => {
      const g = globalThis as unknown as { __simFloat: Record<string, unknown>; __frames: number }
      g.__simFloat = { mine: udid, waiting: null, free: [] }
      g.__frames = 0
      const swap = (ch: string, fn: (...a: unknown[]) => unknown): void => {
        ipcMain.removeHandler(ch)
        ipcMain.handle(ch, (_e, ...a: unknown[]) => fn(...a))
      }
      swap('sim:list', () => [{ udid, name: 'iPhone 17 Pro', state: 'Booted', runtime: 'iOS 27' }])
      swap('sim:for-chat', () => (g.__simFloat.mine as string | null) ?? null)
      swap('sim:busy-state', () => g.__simFloat)
      swap('sim:take-free', () => true)
      swap('sim:view-attach', () => ({ ok: false, error: 'fake: streamed' }))
      swap('sim:view-detach', () => undefined)
      swap('sim:screens', () => [])
      swap('sim:orientation', () => 'portrait')
      swap('sim:hid-ready', () => true)
      swap('sim:has-input', () => true)
      const svg =
        "<svg xmlns='http://www.w3.org/2000/svg' width='402' height='874'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#3b82f6'/><stop offset='1' stop-color='#a855f7'/></linearGradient></defs><rect width='402' height='874' fill='url(#g)'/><rect x='40' y='120' width='322' height='60' rx='16' fill='white' fill-opacity='.85'/><rect x='40' y='210' width='322' height='160' rx='20' fill='white' fill-opacity='.6'/><rect x='40' y='400' width='322' height='160' rx='20' fill='white' fill-opacity='.6'/></svg>"
      const png = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg)
      const timers = new Map<string, ReturnType<typeof setInterval>>()
      ipcMain.removeAllListeners('sim:stream-start')
      ipcMain.on('sim:stream-start', (e) => {
        const wc = e.sender
        if (timers.has(udid)) clearInterval(timers.get(udid)!)
        timers.set(
          udid,
          setInterval(() => {
            g.__frames++
            if (!wc.isDestroyed())
              wc.send(`sim:frame:${udid}`, { url: png, width: 402, height: 874 })
          }, 50)
        )
      })
      ipcMain.removeAllListeners('sim:stream-stop')
      ipcMain.on('sim:stream-stop', () => {
        if (timers.has(udid)) clearInterval(timers.get(udid)!)
        timers.delete(udid)
      })
    }, UDID)
    await window.evaluate(async (udid) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      for (let i = 0; i < 17; i++) await window.cove.chatCreate(ws.id)
      localStorage.setItem(`cove.simDevice:${ws.id}`, udid)
      localStorage.setItem(`simOpen:${ws.id}`, '1')
    }, UDID)
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.locator('.sidebar-item', { hasText: 'e2e-project' }).first().click()
    await expect(window.locator('.sim-pane')).toBeVisible({ timeout: 20_000 })
    const read = (): Promise<number> =>
      app.evaluate(({ app: a }) =>
        a
          .getAppMetrics()
          .filter((m) => m.type === 'Tab' || m.type === 'Browser' || m.type === 'GPU')
          .reduce((s, m) => s + m.cpu.percentCPUUsage, 0)
      )
    await read()
    await window.waitForTimeout(3000)
    console.log(`SIMFLOAT_BASELINE ${JSON.stringify({ idleCpuPct: +(await read()).toFixed(1) })}`)
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})
