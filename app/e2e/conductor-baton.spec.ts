import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { decide } from './decide'

/**
 * The conductor's baton: when the Conductor instructs an agent a pulse runs down the wire and the
 * row blooms (`cued`); a fresh agent grows in (`fresh`); an agent that changes status sends a pulse
 * back (`reported`, its dot crossfades); a worker that needs you breathes; a working one flows.
 * SHOT=<folder> saves mid-animation frames.
 */
async function boot(titles: string[]): Promise<{
  app: Awaited<ReturnType<typeof electron.launch>>
  page: Page
  ids: string[]
  ws: string
  mcp: string
  cleanup: () => void
}> {
  const data = mkdtempSync(join(tmpdir(), 'cove-baton-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-baton-proj-'))
  writeFileSync(join(proj, 'README.md'), '# baton\n')
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  const made = await page.evaluate(async (names) => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
    const ids: string[] = []
    for (const n of names) {
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: n })
      ids.push(id)
    }
    await window.cove.conductorEnable(w.id, ids)
    return { ws: w.id, ids }
  }, titles)
  return {
    app,
    page,
    ...made,
    mcp: readFileSync(urlFile, 'utf8'),
    cleanup: () => {
      for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
    }
  }
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  await page.screenshot({ path: join(process.env.SHOT, `baton-${name}.png`) })
}

// The same event the Conductor's send / spawn tools broadcast from the main process.
const cue = (
  t: { app: Awaited<ReturnType<typeof electron.launch>>; ws: string },
  chatId: string,
  kind: 'send' | 'spawn'
): Promise<void> =>
  t.app.evaluate(
    ({ BrowserWindow }, p) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('conductor:cue', p)
    },
    { workspaceId: t.ws, chatId, kind }
  )

for (const [label, count] of [
  ['small', 3],
  ['wepush-17', 17]
] as const) {
  test(`${label}: instructed rows bloom, pulses run, reports come back`, async () => {
    test.setTimeout(120_000)
    const names = Array.from({ length: count }, (_, i) =>
      i === 0 ? 'Fix the header' : i === 1 ? 'Pricing page' : `WD-${200 + i} Agent number ${i}`
    )
    const t = await boot(names)
    const { page } = t
    try {
      await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
      await expect(page.getByTestId('conductor-session')).toHaveCount(count, { timeout: 15_000 })

      // Three at once: staggered pulses, each row blooms after its pulse lands.
      for (const id of t.ids.slice(0, 3)) await cue(t, id, 'send')
      await expect(page.getByTestId('conductor-pulse')).toHaveCount(3)
      await expect(page.locator('.cr.cued')).toHaveCount(3)
      const delays = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.cd-pulse')].map((e) =>
          parseInt(e.style.getPropertyValue('--delay'))
        )
      )
      expect(delays.sort((a, b) => a - b)).toEqual([0, 100, 200])
      await page.waitForTimeout(450)
      await shot(page, `${label}-light-mid`)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      for (const id of t.ids.slice(0, 2)) await cue(t, id, 'send')
      await page.waitForTimeout(500)
      await shot(page, `${label}-dark-mid`)
      await page.waitForTimeout(1000)
      await shot(page, `${label}-dark-held`)
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))

      // The glow holds a few seconds, then the class is gone.
      await expect(page.locator('.cr.cued')).toHaveCount(0, { timeout: 8000 })
      await expect(page.getByTestId('conductor-pulse')).toHaveCount(0)

      // A worker that needs you: its row breathes, a pulse goes back, its dot changes.
      const ask = fetch(`${t.mcp}?ws=${t.ws}&chat=${t.ids[0]}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'permission_prompt',
            arguments: { tool_name: 'Edit', input: { file_path: '/p/a.ts' } }
          }
        })
      }).then((r) => r.text())
      ask.catch(() => undefined)
      const needs = page.locator('.cr.needs-you').first()
      await expect(needs).toBeVisible({ timeout: 10_000 })
      await expect(needs).toHaveClass(/reported/)
      await expect(page.locator('.cd-pulse.back')).toHaveCount(1)
      const breathing = await needs.evaluate((el) => getComputedStyle(el, '::after').animationName)
      expect(breathing).toBe('cr-breathe')
      await page.waitForTimeout(350)
      await shot(page, `${label}-needs-you-back`)
      await decide(page, 'approve')
      await ask

      // A fresh agent: the row grows in and the wire draws first.
      const fresh = await page.evaluate(async (ws) => {
        const id = await window.cove.chatCreate(ws)
        await window.cove.chatUpdate(id, { title: 'Brand new agent' })
        await window.cove.conductorConnect(ws, id)
        return id
      }, t.ws)
      await expect(page.locator('.cr.fresh')).toHaveCount(1)
      await cue(t, fresh, 'spawn')
      await page.waitForTimeout(500)
      await shot(page, `${label}-spawn-mid`)
      await expect(page.locator('.cr.fresh')).toHaveCount(0, { timeout: 6000 })
    } finally {
      await t.app.close()
      t.cleanup()
    }
  })
}

test('reduced motion: an instant highlight, no pulse travels', async () => {
  test.setTimeout(90_000)
  const t = await boot(['Fix the header', 'Pricing page'])
  try {
    await t.page.emulateMedia({ reducedMotion: 'reduce' })
    await t.page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    await expect(t.page.getByTestId('conductor-session')).toHaveCount(2, { timeout: 15_000 })
    await cue(t, t.ids[0], 'send')
    await expect(t.page.locator('.cr.cued')).toHaveCount(1)
    await expect(t.page.getByTestId('conductor-pulse')).toHaveCount(0)
    const o = await t.page
      .locator('.cr.cued .cr-bloom')
      .evaluate((el) => getComputedStyle(el).opacity)
    expect(o).toBe('1')
  } finally {
    await t.app.close()
    t.cleanup()
  }
})
