import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The small simulator on an agent's card, turned from one side to the other: its frame follows at once
 * when the turn is known in Superagent (made in, or read by, the live panel), and when the window shows
 * again, and it still asks the device no more often than every 30 s. No real device: main answers with
 * pictures and directions of the test's own, and slowly, as on a busy Mac.
 */
test('a card’s small simulator follows a turn from one side to the other', async () => {
  test.setTimeout(120_000)
  const UDID = 'FAKE-0000-1111-2222-333333333333'
  const data = mkdtempSync(join(tmpdir(), 'cove-turn-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-turn-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const app = await electron.launch({
    args: [
      join(__dirname, '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 900 })
    const chat = await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: 'Checkout screen' })
      await window.cove.conductorEnable(w.id, [id])
      return id
    })
    await app.evaluate(
      ({ ipcMain, nativeImage }, { udid, chat }) => {
        const g = globalThis as unknown as { __turn: string; __asked: number; __slow: number }
        g.__turn = 'right'
        g.__asked = 0
        g.__slow = 0
        const swap = (ch: string, fn: (c?: unknown) => unknown): void => {
          ipcMain.removeHandler(ch)
          ipcMain.handle(ch, (_e, c) => fn(c))
        }
        const flat = (w: number, h: number): string =>
          nativeImage
            .createFromBitmap(Buffer.alloc(w * h * 4, 180), { width: w, height: h })
            .toDataURL()
        const model = 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
        swap('sim:list', () => [
          { udid, name: 'iPhone 17', state: 'Booted', runtime: 'iOS 27', deviceTypeIdentifier: model }
        ])
        swap('sim:holders', () => ({ [chat]: { udid, name: 'iPhone 17', model } }))
        swap('sim:thumb', () => ({ url: flat(200, 92), width: 200, height: 92 }))
        swap('sim:orientation', async () => {
          g.__asked++
          await new Promise((r) => setTimeout(r, g.__slow))
          return g.__turn
        })
        swap('sim:screens', () => [])
        // Only the agent's: the Conductor's own chat would show a pane too, and ask for itself.
        swap('sim:for-chat', (c) => (c === chat ? udid : null))
        swap('sim:busy-state', (c) => ({ mine: c === chat ? udid : null, waiting: null, free: [] }))
        swap('sim:view-attach', () => ({ ok: false, error: 'test: streamed' }))
        swap('sim:hid-ready', () => false)
        swap('sim:has-input', () => true)
        swap('sim:input', () => ({ ok: true }))
        ipcMain.removeAllListeners('sim:stream-start')
        ipcMain.on('sim:stream-start', (e) =>
          e.sender.send(`sim:frame:${udid}`, { url: flat(402, 874), width: 402, height: 874 })
        )
      },
      { udid: UDID, chat }
    )
    const device = (turn: string, slow = 0): Promise<void> =>
      app.evaluate(
        (_x, [turn, slow]) => {
          Object.assign(globalThis, { __turn: turn, __slow: slow })
        },
        [turn, slow] as const
      )
    const asked = (): Promise<number> =>
      app.evaluate(() => (globalThis as unknown as { __asked: number }).__asked)

    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const thumb = page.getByTestId('conductor-sim-thumb').filter({ visible: true }).first()
    const frame = thumb.locator('.df')
    await expect(frame).toHaveAttribute('data-turn', 'right', { timeout: 20_000 })
    expect(await asked()).toBe(1)

    // 1. The panel reads that the device lies on its other side. Closed again, the card knows already,
    // while its own question would still wait for an answer.
    await device('left')
    await thumb.click()
    const panel = page.locator('[data-testid="sim-float"][data-mode="panel"]')
    await expect(panel.locator('.df')).toHaveAttribute('data-turn', 'left', { timeout: 15_000 })
    await device('left', 6000)
    await page.getByTestId('sim-float-close').first().click()
    await expect(frame).toHaveAttribute('data-turn', 'left', { timeout: 1500 })

    // 2. Turned while the window is hidden: nothing is asked then, once when it shows again.
    await page.waitForTimeout(6500)
    await device('right')
    const before = await asked()
    const hide = (on: boolean): Promise<void> =>
      page.evaluate((on) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => on })
        document.dispatchEvent(new Event('visibilitychange'))
      }, on)
    await hide(true)
    await page.waitForTimeout(31_000)
    expect(await asked()).toBe(before)
    await hide(false)
    await expect(frame).toHaveAttribute('data-turn', 'right', { timeout: 2000 })
    expect(await asked()).toBe(before + 1)
    // Showing the window again costs nothing when no check was missed.
    await hide(true)
    await hide(false)
    await page.waitForTimeout(500)
    expect(await asked()).toBe(before + 1)
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})
