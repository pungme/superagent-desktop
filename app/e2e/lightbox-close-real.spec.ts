import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Real data: a picture opened from an agent's card in the Conductor (the person's screenshot,
 * 2026-12-14: "close button here doesnt work") closes with a real mouse click on its ✕ up in the
 * window's top strip, with Esc and with a click on the backdrop; the ✕ and Download are not window
 * drags, and the file name is clear of the traffic lights. On a CLONE of COVE_PERF_DATA, with a
 * stand-in claude so no agent of the copy wakes. LB_SHOTS=<dir> (light and dark),
 * LB_PROJECT (default: the project whose open agents hold the most pictures).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LB_SHOTS
const PROJECT = process.env.LB_PROJECT
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-lb', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LB_SHOTS')

test('real data: the ✕ of a picture opened from the Conductor closes it', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-lb-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-lb-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })

    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      let best: { name: string; chatId: string; n: number } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        if (want && w.name !== want) continue
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        for (const s of st.sessions) {
          if (s.status === 'closed') continue
          const n = s.images?.length ?? 0
          if (n && (!best || n > best.n)) best = { name: w.name, chatId: s.chatId, n }
        }
      }
      return best
    }, PROJECT)
    console.log('LB pick', JSON.stringify(pick))
    expect(pick).toBeTruthy()

    // On the clone, answered by the stand-in claude: the agent runs, so its card is open.
    await page.evaluate(
      ([id]) => void window.cove.conductorSend(id, 'Carry on, please.'),
      [pick!.chatId]
    )
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: pick!.name }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = page.locator(`[data-testid=conductor-session][data-chat="${pick!.chatId}"]:visible`).last()
    await expect(card).toBeVisible({ timeout: 30_000 })
    // A running agent is a hero card, which shows its pictures (as the pictures spec does).
    // A picture on a card: a question's picture (the person's #248) or the agent's strip.
    const thumb = panel.locator('.ask-img-frame.ready, .at-thumb').first()
    await page.screenshot({ path: join(OUT!, 'conductor-before.png') })
    await expect(thumb).toBeVisible({ timeout: 30_000 })

    const box = page.locator('.easy-lightbox')
    const close = page.locator('.easy-lightbox-btn[aria-label="Close"]')
    const inDrag = (sel: string): Promise<{ under: boolean; hit: boolean }> =>
      page.evaluate((s) => {
        const t = document.querySelector(s)!.getBoundingClientRect()
        const x = t.left + t.width / 2
        const y = t.top + t.height / 2
        let hit = false
        let under = false
        for (const el of document.querySelectorAll('*')) {
          const cs = getComputedStyle(el)
          const region =
            cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region')
          if (region !== 'drag' && region !== 'no-drag') continue
          if (cs.visibility === 'hidden' || cs.display === 'none') continue
          for (const r of el.getClientRects()) {
            if (!r.width || !r.height) continue
            if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
              if (region === 'drag') under = true
              hit = region === 'drag'
            }
          }
        }
        return { under, hit }
      }, sel)

    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await thumb.click()
      await expect(box).toBeVisible()
      await expect(close).toBeVisible()
      const at = await inDrag('.easy-lightbox-btn[aria-label="Close"]')
      const dl = await inDrag('.easy-lightbox-bar .easy-lightbox-btn:not(.icon)')
      const cap = await page.locator('.easy-lightbox-caption').boundingBox()
      console.log('LB', theme, JSON.stringify({ close: at, download: dl, captionX: cap?.x }))
      expect(at.hit).toBe(false)
      expect(dl.hit).toBe(false)
      if (cap) expect(cap.x).toBeGreaterThanOrEqual(80)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(OUT!, `lightbox-conductor-${theme}.png`) })
      // A real mouse click where the ✕ sits.
      const r = (await close.boundingBox())!
      await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2)
      await expect(box).toHaveCount(0)
    }
    await thumb.click()
    await expect(box).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    // Esc closed only the picture: the Conductor is still on screen.
    await expect(panel).toHaveCount(1)
    await thumb.click()
    await expect(box).toBeVisible()
    await page.mouse.click(500, 20)
    await expect(box).toHaveCount(0)
  } finally {
    await app.close()
    for (const dir of [data, fake]) rmSync(dir, { recursive: true, force: true })
  }
})
