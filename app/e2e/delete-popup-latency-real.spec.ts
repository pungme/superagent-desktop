import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Click-to-popup time of one agent's Delete, on a CLONE of the real stores (COVE_PERF_DATA, cloned
 * with cp -c; COVE_E2E_BULK_READ so the plan really reads the agents' folders and the project's
 * checkout). LAT_SHOTS=<folder> saves light and dark pictures of the sheet while it checks and after.
 * LAT_PROJECT picks the project (default wepush). For each open agent: the click, when the first
 * surface (the sheet, in its checking state) is on screen, and when main's answer arrived (which is
 * when the popup used to appear, since nothing was drawn before it). Opt-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LAT_SHOTS
const PROJECT = process.env.LAT_PROJECT ?? 'wepush'
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-del', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {})
setInterval(() => {
  n++
  out({ type: 'assistant', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5', content: [
    { type: 'text', text: 'Working on step ' + n + '.' }
  ] } })
}, 900)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LAT_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
test('real data: click-to-popup of Delete', async () => {
  test.setTimeout(420_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-lat-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-lat-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const outMain = join(__dirname, '..', 'out', 'main')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(outMain, 'quiet.cjs'))
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(outMain, 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_BULK_READ: '1',
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    const cards = panel.locator('[data-testid=conductor-session]')
    await expect(cards.first()).toBeVisible({ timeout: 60_000 })
    const sessions: any[] = await page.evaluate(async (proj) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g: any) => g.workspaces).find((x: any) => x.name === proj)
      const st = await window.cove.conductorGet(w.id)
      return st.sessions
    }, PROJECT)
    const open = sessions.filter((s) => s.status !== 'closed')
    console.log('AGENTS', sessions.length, 'OPEN', open.length)

    // Page-side stopwatch: the click (capture), the first surface drawn, main's answer (the old popup time).
    await page.evaluate(() => {
      const w = window as any
      w.__t = { click: 0, surface: 0, answer: 0, kind: '' }
      document.addEventListener(
        'click',
        (e) => {
          if ((e.target as HTMLElement).closest('[data-testid=conductor-delete]')) {
            w.__t = { click: performance.now(), surface: 0, answer: 0, kind: '' }
          }
        },
        true
      )
      const seen = (): void => {
        const t = w.__t
        if (t.click && !t.surface && document.querySelector('[data-testid=delete-choose]'))
          t.surface = performance.now()
        if (t.click && !t.surface && document.querySelector('[data-testid=bulk-toast]'))
          t.surface = performance.now()
      }
      new MutationObserver(seen).observe(document.body, { childList: true, subtree: true })
      const ans = (kind: string) => (): void => {
        if (w.__t.click && !w.__t.answer) {
          w.__t.answer = performance.now()
          w.__t.kind = kind
        }
      }
      window.addEventListener('cove:delete-agent-close', ans('close'))
      window.addEventListener('cove:delete-agent-choose', (e: any) => {
        if (!e.detail.checking) ans('choose')()
      })
    })

    const rowsOut: string[] = []
    let shot = false
    const toastL = page.getByTestId('bulk-toast')
    for (const s of open.slice(0, 8)) {
      const card = panel.locator(`[data-chat="${s.chatId}"]`)
      if (!(await card.count())) continue
      await page.waitForTimeout(4800)
      await card.scrollIntoViewIfNeeded()
      const b = (await card.boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + 14, { steps: 6 })
      await page.waitForTimeout(350)
      const trash = card.getByTestId('conductor-delete')
      if (!(await trash.isVisible()) || (await trash.getAttribute('aria-disabled')) === 'true')
        continue
      const t = (await trash.boundingBox())!
      await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 4 })
      await page.waitForTimeout(500)
      await trash.click()
      // Picture of the checking state, taken at once, in both themes (once).
      if (!shot) {
        const sheet = page.getByTestId('delete-choose')
        if (await sheet.isVisible().catch(() => false)) {
          for (const th of ['light', 'dark'] as const) {
            await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), th)
            await page.screenshot({ path: join(OUT!, `checking-${th}.png`) })
          }
          await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
          shot = true
        }
      }
      await page.waitForFunction(() => (window as any).__t.answer > 0, null, { timeout: 30_000 })
      await page.waitForTimeout(500)
      const r = await page.evaluate(() => (window as any).__t)
      const sheetUp = await page.getByTestId('delete-choose').isVisible()
      const info = `${s.ticket} popup@${(r.surface - r.click).toFixed(0)}ms  answer@${(r.answer - r.click).toFixed(0)}ms (${r.kind}) surface=${sheetUp ? 'sheet' : (await toastL.isVisible()) ? 'toast' : 'card/none'}`
      console.log('LAT', info)
      rowsOut.push(info)
      if (sheetUp) {
        await page.screenshot({ path: join(OUT!, `choose-${s.ticket}.png`) })
        await page.getByTestId('delete-choose-cancel').click()
      } else if (await toastL.isVisible()) {
        await page
          .getByTestId('bulk-undo')
          .click()
          .catch(() => {})
      } else if (await page.getByTestId('bulk-confirm').isVisible()) {
        await page.getByTestId('bulk-cancel').click()
      }
    }
    writeFileSync(join(OUT!, 'latency.txt'), rowsOut.join('\n') + '\n')
  } finally {
    await app.close()
  }
})
