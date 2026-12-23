import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { SUPERAGENT_MARK } from '../src/shared/superagent-mark'

/**
 * The Default workspace wears the app icon chosen in Settings ("The default icon should change the color
 * if user change the color in settings", 2026-12-23), on a CLONE of the person's real stores
 * (COVE_PERF_DATA, never the live files). WS_SHOTS=<folder> saves light and dark pictures. Checks the
 * original, a named colour, any colour and a picture: at once in the button and the menu, the same after a
 * reload and a real restart, other workspaces untouched, the accent has no say. Agent CLIs are stand-ins.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA')

const SWITCH = '[data-testid=workspace-switcher]'
const MENU = '[data-testid=workspace-menu]'

test('real data: the Default workspace wears the app icon chosen in Settings', async () => {
  test.setTimeout(420_000)
  const home = mkdtempSync(join(tmpdir(), 'cove-wsicon-'))
  const data = join(home, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const b of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, b), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, b), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const launch = (): Promise<ElectronApplication> =>
    electron.launch({
      args: [entry],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${fake}:${process.env.PATH}`,
        COVE_E2E_QUIET: '1',
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        COVE_E2E_AGY_BIN: join(fake, 'agy'),
        NODE_ENV: 'production'
      }
    })
  let app = await launch()
  let page: Page = await app.firstWindow()
  const ready = async (): Promise<void> => {
    await expect(page.locator(`${SWITCH} img`)).toBeVisible({ timeout: 90_000 })
  }
  const badge = (): Promise<string> =>
    page.locator(`${SWITCH} img`).evaluate((e) => (e as HTMLImageElement).src)
  /** The badge's own pixel between its edge and the white square: "r,g,b". */
  const colour = (): Promise<string> =>
    page.locator(`${SWITCH} img`).evaluate(async (e) => {
      const img = e as HTMLImageElement
      await img.decode()
      const c = document.createElement('canvas')
      c.width = c.height = 100
      const x = c.getContext('2d')!
      x.drawImage(img, 0, 0, 100, 100)
      return [...x.getImageData(20, 50, 1, 1).data].slice(0, 3).join(',')
    })
  /** Settings open while `fn` runs, closed with Done. */
  const settings = async (fn: () => Promise<void>): Promise<void> => {
    await page.click('.sidebar-settings[title="Settings"]')
    await expect(page.getByLabel('Original icon')).toBeVisible()
    await fn()
    await page.locator('.settings-done').click()
    await expect(page.getByLabel('Original icon')).toHaveCount(0)
  }
  /** Every icon in the open menu, by workspace name; pictures on the way. */
  const menu = async (name: string): Promise<Record<string, string>> => {
    await page.locator(SWITCH).click()
    await expect(page.locator(MENU)).toBeVisible()
    const icons = await page.locator(`${MENU} .ws-switch-pick`).evaluateAll((rows) =>
      Object.fromEntries(
        rows.map((r) => {
          const i = r.querySelector('[data-testid=space-icon]')!
          return [(r as HTMLElement).title, i.getAttribute('src') ?? i.outerHTML]
        })
      )
    )
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        // A page capture has no sidebar vibrancy: draw its colour, for the pictures only.
        await page.evaluate((t) => {
          document.documentElement.setAttribute('data-theme', t)
          document.getElementById('shot-dress')?.remove()
          const el = document.createElement('style')
          el.id = 'shot-dress'
          el.textContent = `.sidebar,body{background:${t === 'dark' ? '#26272e' : '#ececef'}!important}`
          document.head.appendChild(el)
        }, theme)
        await page.waitForTimeout(400)
        const side = (await page.locator('.sidebar').boundingBox())!
        await page.screenshot({
          path: join(OUT, `mac-${name}-${theme}.png`),
          clip: { x: 0, y: 0, width: side.x + side.width, height: 420 }
        })
      }
    }
    await page.locator(SWITCH).click()
    await expect(page.locator(MENU)).toHaveCount(0)
    return icons
  }
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      return window.cove.spacesSwitch('default')
    })
    await page.reload()
    await ready()
    const def = await page.evaluate(
      async () => (await window.cove.spacesList()).spaces.find((s) => s.id === 'default')!.name
    )
    expect(await badge()).toBe(SUPERAGENT_MARK)
    const before = await menu('original')
    expect(before[def]).toBe(SUPERAGENT_MARK)
    expect(Object.keys(before).length).toBeGreaterThan(1)
    const same = (now: Record<string, string>): void => {
      for (const [n, src] of Object.entries(before)) if (n !== def) expect(now[n]).toBe(src)
    }

    // A colour: at once, behind the open Settings; the accent alone changes nothing.
    await settings(async () => {
      await page.getByLabel('Pick any colour for the accent').fill('#e0568c')
      expect(await badge()).toBe(SUPERAGENT_MARK)
      await page.getByLabel('violet icon').click()
      await expect.poll(colour, { timeout: 3000 }).toBe('124,108,240')
    })
    const violet = await badge()
    const m = await menu('violet')
    expect(m[def]).toBe(violet)
    same(m)
    await page.reload()
    await ready()
    await expect.poll(badge).toBe(violet)

    // Any colour, and it survives a real restart.
    await settings(async () => {
      await page.getByLabel('Pick any colour for the icon').fill('#00aa88')
      await expect.poll(colour, { timeout: 3000 }).toBe('0,170,136')
    })
    same(await menu('own-colour'))
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await ready()
    await expect.poll(colour).toBe('0,170,136')

    // A picture: a sunset drawn here, nobody's photo.
    const bytes = await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = c.height = 600
      const x = c.getContext('2d')!
      const g = x.createLinearGradient(0, 0, 0, 600)
      g.addColorStop(0, '#2b3a8f')
      g.addColorStop(0.55, '#f0785a')
      g.addColorStop(1, '#ffd27a')
      x.fillStyle = g
      x.fillRect(0, 0, 600, 600)
      return c.toDataURL('image/png').split(',')[1]
    })
    const pic = join(home, 'picture.png')
    writeFileSync(pic, Buffer.from(bytes, 'base64'))
    const own = await badge()
    await settings(async () => {
      await page.locator('input[type="file"][accept="image/*"]').setInputFiles(pic)
      const use = page.getByRole('button', { name: 'Use this icon' })
      await expect(use).toBeVisible()
      expect(await badge()).toBe(own)
      await use.click()
      await expect.poll(badge).not.toBe(own)
    })
    const photo = await badge()
    expect(photo).toBe(await page.evaluate(() => localStorage.getItem('cove.iconThumb')))
    same(await menu('picture'))
    await page.reload()
    await ready()
    await expect.poll(badge).toBe(photo)

    // Original brings the shipped mark back, for good.
    await settings(async () => {
      await page.getByLabel('Original icon').click()
      await expect.poll(badge).toBe(SUPERAGENT_MARK)
    })
    await page.reload()
    await ready()
    await page.waitForTimeout(1500)
    expect(await badge()).toBe(SUPERAGENT_MARK)
  } finally {
    await app.close().catch(() => undefined)
  }
})
