import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A snip on a simulator that lies on its side: the frozen picture stays exactly in its frame, the right
 * way up, and the crop is the part that was selected. Upright, left and right; streamed (the frozen
 * frame is the framebuffer, upright whatever the device does), streamed with the sharper still (simctl
 * draws that one the way the device is held) and embedded (only the still).
 *
 * No real device. The picture is a colour map: red says how far across a point is, green how far down,
 * as the device is held, so any pixel tells where it came from. SNIP_SHOTS=<dir>: pictures, light and dark.
 */
const UDID = 'FAKE-0000-1111-2222-333333333333'
type Turn = 'portrait' | 'left' | 'right'
type Source = 'stream' | 'still' | 'embedded'

/** Pixel of a picture, 0–1 across and down. */
const pixel = (page: Page, url: string, u: number, v: number): Promise<number[]> =>
  page.evaluate(
    async ([url, u, v]) => {
      const img = new Image()
      img.src = url as string
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0)
      const at = (s: number, n: number): number => Math.min(n - 1, Math.floor(s * n))
      return [...g.getImageData(at(u as number, c.width), at(v as number, c.height), 1, 1).data]
    },
    [url, u, v] as const
  )

test('a snip on a turned simulator: in its frame, right way up, the part selected', async () => {
  test.setTimeout(180_000)
  const shots = process.env.SNIP_SHOTS
  if (shots) mkdirSync(shots, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'cove-snip-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-snip-proj-'))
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
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(async (udid) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      localStorage.setItem(`cove.simDevice:${ws.id}`, udid)
      localStorage.setItem(`simOpen:${ws.id}`, '1')
    }, UDID)

    const hold = (turn: Turn, source: Source): Promise<void> =>
      app.evaluate(
        ({ ipcMain, nativeImage }, { udid, turn, source }) => {
          const swap = (ch: string, fn: () => unknown): void => {
            ipcMain.removeHandler(ch)
            ipcMain.handle(ch, () => fn())
          }
          const [W, H] = [402, 874]
          /** `up`: the framebuffer. Otherwise drawn the way the device is held. */
          const picture = (up: boolean, k: number): string => {
            const flat = !up && turn !== 'portrait'
            const w = (flat ? H : W) * k
            const h = (flat ? W : H) * k
            const px = Buffer.alloc(w * h * 4)
            for (let y = 0; y < h; y++)
              for (let x = 0; x < w; x++) {
                const [a, b] = [(x + 0.5) / w, (y + 0.5) / h]
                const [u, v] =
                  flat || turn === 'portrait' ? [a, b] : turn === 'left' ? [1 - b, a] : [b, 1 - a]
                px.set([90, Math.round(v * 255), Math.round(u * 255), 255], (y * w + x) * 4)
              }
            return nativeImage.createFromBitmap(px, { width: w, height: h }).toDataURL()
          }
          const frame = picture(true, 1)
          const still = picture(false, 2)
          swap('sim:list', () => [
            {
              udid,
              name: 'iPhone 17',
              state: 'Booted',
              runtime: 'iOS 27',
              deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17'
            }
          ])
          swap('sim:view-attach', () =>
            source === 'embedded'
              ? { ok: true, width: W, height: H, screens: 1, device: 'iPhone 17' }
              : { ok: false, error: 'test: streamed' }
          )
          swap('sim:view-detach', () => undefined)
          swap('sim:screens', () => [])
          swap('sim:orientation', () => turn)
          swap('sim:screenshot', () => (source === 'stream' ? null : still))
          swap('sim:hid-ready', () => false)
          swap('sim:has-input', () => true)
          ipcMain.removeAllListeners('sim:stream-start')
          ipcMain.on('sim:stream-start', (e) =>
            e.sender.send(`sim:frame:${udid}`, { url: frame, width: W, height: H })
          )
          ipcMain.removeAllListeners('sim:stream-stop')
          ipcMain.on('sim:stream-stop', () => undefined)
        },
        { udid: UDID, turn, source }
      )

    const wrong: string[] = []
    for (const turn of ['left', 'right', 'portrait'] as Turn[])
      for (const source of ['stream', 'still', 'embedded'] as Source[]) {
        const say = `${turn} ${source}`
        await hold(turn, source)
        await page.reload()
        await page.waitForSelector('.sidebar', { timeout: 20_000 })
        await page.locator('.sidebar-item', { hasText: 'e2e-project' }).first().click()
        const pane = page.locator('.sim-pane').filter({ visible: true }).first()
        await pane.locator('.sim-screen').waitFor({ timeout: 20_000 })
        await expect(pane.locator('.df')).toHaveAttribute('data-turn', turn, { timeout: 10_000 })
        await page.evaluate(() => {
          const w = window as unknown as { __snip: string | null }
          w.__snip = null
          window.addEventListener(
            'cove:attach-image',
            (e) => (w.__snip = (e as CustomEvent<{ url: string }>).detail.url)
          )
        })
        await page.waitForTimeout(500)
        await pane.getByTitle(/Snip a region/).click()
        const layer = pane.locator('.sim-snip')
        await layer.waitFor({ timeout: 10_000 })
        // The still has been swapped in, and nothing is still rising into place.
        await page.waitForTimeout(700)

        const box = (sel: string): Promise<number[]> =>
          pane.locator(sel).evaluate((e) => {
            const r = e.getBoundingClientRect()
            return [r.x, r.y, r.width, r.height]
          })
        const [hole, shot, over] = [await box('.df-screen'), await box('.sim-screen'), await box('.sim-snip')]
        const off = (a: number[]): number => Math.max(...a.map((n, i) => Math.abs(n - hole[i])))
        if (off(shot) > 1) wrong.push(`${say}: picture ${off(shot).toFixed(1)}px off its frame`)
        if (off(over) > 1) wrong.push(`${say}: selection layer ${off(over).toFixed(1)}px off`)

        if (shots && source !== 'embedded')
          for (const t of ['light', 'dark']) {
            await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), t)
            await page.waitForTimeout(200)
            await page.screenshot({ path: join(shots, `map-${turn}-${source}-${t}.png`) })
          }

        // What is on the screen now: the dimmed picture, right way up. (The dimmer keeps 72 % of it.)
        const seen = `data:image/png;base64,${(
          await page.screenshot({ clip: { x: hole[0], y: hole[1], width: hole[2], height: hole[3] } })
        ).toString('base64')}`
        for (const [u, v] of [
          [0.25, 0.3],
          [0.7, 0.75]
        ]) {
          const p = await pixel(page, seen, u, v)
          const want = [u, v].map((n) => n * 255 * 0.72 + 4)
          if (Math.abs(p[0] - want[0]) > 12 || Math.abs(p[1] - want[1]) > 12)
            wrong.push(`${say}: at ${u},${v} the screen shows ${p.slice(0, 2)}, not ${want.map(Math.round)}`)
        }

        // Select 20–50 % across, 30–80 % down.
        const [x0, x1, y0, y1] = [0.2, 0.5, 0.3, 0.8]
        await page.mouse.move(hole[0] + x0 * hole[2], hole[1] + y0 * hole[3])
        await page.mouse.down()
        await page.mouse.move(hole[0] + x1 * hole[2], hole[1] + y1 * hole[3], { steps: 4 })
        await page.mouse.up()
        const got = (): Promise<string | null> =>
          page.evaluate(() => (window as unknown as { __snip: string | null }).__snip)
        await expect.poll(got, { timeout: 5000 }).toBeTruthy()
        const crop = (await got())!
        for (const [a, b] of [
          [0.05, 0.05],
          [0.95, 0.1],
          [0.5, 0.95]
        ]) {
          const p = await pixel(page, crop, a, b)
          const want = [x0 + a * (x1 - x0), y0 + b * (y1 - y0)].map((n) => n * 255)
          if (Math.abs(p[0] - want[0]) > 5 || Math.abs(p[1] - want[1]) > 5)
            wrong.push(`${say}: the crop at ${a},${b} is ${p.slice(0, 2)}, not ${want.map(Math.round)}`)
        }
        const size = await page.evaluate(async (url) => {
          const i = new Image()
          i.src = url
          await i.decode()
          return i.naturalWidth / i.naturalHeight
        }, crop)
        const shape = ((x1 - x0) * hole[2]) / ((y1 - y0) * hole[3])
        if (Math.abs(size / shape - 1) > 0.02) wrong.push(`${say}: the crop is stretched`)
        await expect(layer).toHaveCount(0)
      }
    expect(wrong).toEqual([])
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})
