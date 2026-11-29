import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'

/**
 * A conversation with twelve screenshots across three replies: the enlarged view steps through
 * them with the side arrows, ← / →, and a sideways two-finger swipe, says "5 / 12" and the file's
 * name, stops at either end, and closes on Esc.
 *
 * REAL_SHOTS=<folder of PNGs> uses those (real screenshots) instead of drawn ones;
 * SHOT=<folder> saves the view in light and dark.
 */

/** A flat PNG of one colour. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

let app: ElectronApplication
let window: Page
let data: string
let proj: string
const names = Array.from({ length: 12 }, (_, i) => `shot-${String(i + 1).padStart(2, '0')}.png`)

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'cove-gal-data-'))
  proj = mkdtempSync(join(tmpdir(), 'cove-gal-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const shots = join(proj, 'shots')
  mkdirSync(shots)
  const real = process.env.REAL_SHOTS
    ? readdirSync(process.env.REAL_SHOTS)
        .filter((f) => f.endsWith('.png'))
        .sort()
    : []
  names.forEach((n, i) => {
    if (real.length)
      copyFileSync(join(process.env.REAL_SHOTS!, real[i % real.length]), join(shots, n))
    else writeFileSync(join(shots, n), png(480, 300, [40 + i * 17, 120, 220 - i * 13]))
  })
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  const md = (from: number, to: number): string =>
    names
      .slice(from, to)
      .map((n) => `![${n}](${join(shots, n)})`)
      .join('\n\n')
  await window.evaluate(
    async (texts) => {
      const tree = await window.cove.storeTree()
      const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const chatId = await window.cove.chatCreate(wsId)
      window.cove.chatSave(
        chatId,
        JSON.stringify([
          { kind: 'msg', msg: { id: 'u1', role: 'user', text: 'Show me every screen.' } },
          ...texts.map((text, i) => ({
            kind: 'msg',
            msg: { id: `a${i + 1}`, role: 'assistant', text, at: Date.now() }
          }))
        ])
      )
    },
    [`Before:\n\n${md(0, 3)}`, `During:\n\n${md(3, 7)}`, `After:\n\n${md(7, 12)}`]
  )
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await expect(window.locator('.md-img-thumb:visible')).toHaveCount(12, { timeout: 20_000 })
})

test.afterAll(async () => {
  await app?.close()
  for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
})

test('arrows, keys and a swipe step through the conversation’s screenshots', async () => {
  // The second picture of the second reply: the fifth of the conversation.
  await window.locator('.md-img-thumb:visible').nth(4).click()
  const box = window.getByTestId('lightbox')
  const count = box.getByTestId('lightbox-count')
  const name = box.getByTestId('lightbox-name')
  const img = box.locator('img')
  await expect(count).toHaveText('5 / 12')
  await expect(name).toHaveText('shot-05.png')
  const src5 = await img.getAttribute('src')

  // Keys.
  await window.keyboard.press('ArrowRight')
  await expect(count).toHaveText('6 / 12')
  await expect(name).toHaveText('shot-06.png')
  await expect.poll(() => img.getAttribute('src')).not.toBe(src5)
  await window.keyboard.press('ArrowLeft')
  await expect(count).toHaveText('5 / 12')
  await expect(img).toHaveAttribute('src', src5!)

  // The side buttons.
  await box.getByTestId('lightbox-next').click()
  await expect(count).toHaveText('6 / 12')
  await box.getByTestId('lightbox-next').click()
  await expect(count).toHaveText('7 / 12')
  await box.getByTestId('lightbox-prev').click()
  await expect(count).toHaveText('6 / 12')
  // A click on a button never closes the view.
  await expect(box).toBeVisible()

  // A two-finger swipe: one gesture, one step, however many events it sends.
  const vp = window.viewportSize() ?? { width: 1200, height: 800 }
  await window.mouse.move(vp.width / 2, vp.height / 2)
  for (let i = 0; i < 6; i++) await window.mouse.wheel(40, 0)
  await expect(count).toHaveText('7 / 12')
  await window.waitForTimeout(350)
  for (let i = 0; i < 6; i++) await window.mouse.wheel(-40, 0)
  await expect(count).toHaveText('6 / 12')
  await window.waitForTimeout(350)
  // Up and down is not a swipe.
  await window.mouse.wheel(0, 200)
  await window.waitForTimeout(100)
  await expect(count).toHaveText('6 / 12')

  // It stops at the ends: no wrap, and the arrow at that end is off.
  for (let i = 0; i < 8; i++) await window.keyboard.press('ArrowRight')
  await expect(count).toHaveText('12 / 12')
  await expect(name).toHaveText('shot-12.png')
  await expect(box.getByTestId('lightbox-next')).toBeDisabled()
  await window.keyboard.press('ArrowRight')
  await expect(count).toHaveText('12 / 12')
  for (let i = 0; i < 12; i++) await window.keyboard.press('ArrowLeft')
  await expect(count).toHaveText('1 / 12')
  await expect(box.getByTestId('lightbox-prev')).toBeDisabled()
  await expect(box.getByTestId('lightbox-next')).toBeEnabled()

  if (process.env.SHOT) {
    mkdirSync(process.env.SHOT, { recursive: true })
    await window.keyboard.press('ArrowRight')
    await window.keyboard.press('ArrowRight')
    await expect(count).toHaveText('3 / 12')
    for (const theme of ['dark', 'light']) {
      await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await window.waitForTimeout(200)
      await window.screenshot({ path: join(process.env.SHOT, `lightbox-gallery-${theme}.png`) })
    }
  }

  await window.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
})
