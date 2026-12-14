import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The sidebar Conductor card keeps its whole border and even left/right margins at every sidebar
 * width, light and dark, on a COPY of the real stores (COVE_PERF_DATA). EDGES_SHOTS=<folder> saves
 * the whole sidebar at each width and theme. Opt-in; quiet run, no visible window.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.EDGES_SHOTS
const TAG = process.env.EDGES_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and EDGES_SHOTS')

test('real data: the Conductor card is not cut at the sides', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-edges-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-edges-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(fake, 'claude'), NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const row = page.getByTestId('sidebar-conductor-row').first()
    await expect(row).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(3000)
    mkdirSync(OUT!, { recursive: true })
    for (const width of [196, 244, 320])
      for (const dark of [false, true]) {
        await page.evaluate(([d, w]) => {
          document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
          document.documentElement.style.setProperty('--sidebar-width', `${w}px`)
        }, [dark, width] as [boolean, number])
        await page.mouse.move(900, 600)
        await page.waitForTimeout(500)
        const m = await row.evaluate((el) => {
          const out: string[] = []
          let n: HTMLElement | null = el as HTMLElement
          let rowBox = el.getBoundingClientRect()
          for (let i = 0; n && i < 7; i++, n = n.parentElement) {
            const r = n.getBoundingClientRect()
            const cs = getComputedStyle(n)
            out.push(`${n.className.toString().slice(0, 40)} L${r.left.toFixed(1)} R${r.right.toFixed(1)} w${r.width.toFixed(1)} ov:${cs.overflowX} pad:${cs.paddingLeft}/${cs.paddingRight} mar:${cs.marginLeft}/${cs.marginRight}`)
          }
          return { rowBox: { l: rowBox.left, r: rowBox.right }, chain: out }
        })
        const sb = await page.locator('.sidebar').first().boundingBox()
        console.log(`[${width} ${dark ? 'dark' : 'light'}] sidebar L${sb?.x} R${sb ? sb.x + sb.width : 0}\n  ` + m.chain.join('\n  '))
        await page.screenshot({ path: join(OUT!, `${TAG}-${width}-${dark ? 'dark' : 'light'}.png`), clip: { x: 0, y: 0, width: width + 60, height: 420 } })
        // Even margins: the card sits inside its ancestors' clip box with equal gaps either side.
        const parent = await row.evaluate((el) => {
          const p = el.parentElement!.getBoundingClientRect(); const r = el.getBoundingClientRect()
          return { left: r.left - p.left, right: p.right - r.right }
        })
        expect(parent.left).toBeGreaterThanOrEqual(0)
        expect(parent.right).toBeGreaterThanOrEqual(0)
        expect(Math.abs(parent.left - parent.right)).toBeLessThan(1.5)
      }
  } finally {
    await app.close()
  }
})
