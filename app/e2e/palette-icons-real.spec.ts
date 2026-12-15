import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * ⌘K rows wear their project's own icon (2026-12-15, "why no icon here?": the Conductors rows
 * showed the generic folder). Real data: COVE_PERF_DATA = a data_copy (cloned with cp -c),
 * PALI_QUERY (default "sup"), PALI_SHOTS=<folder> for light/dark pictures. Quiet launch, stand-in claude.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PALI_SHOTS
const QUERY = process.env.PALI_QUERY ?? 'sup'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: ⌘K Conductor and agent rows show the project icon', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-palicons-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'), NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    if (process.env.PALI_COLD) {
      await page.evaluate(() => {
        for (const k of Object.keys(localStorage)) if (k.startsWith('cove.projectIcon:')) localStorage.removeItem(k)
      })
    }
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({ timeout: 30_000 })
    // From another Space than the Conductors' projects: the window's tree then lacks them (the
    // 2026-12-15 screenshot). PALI_SPACE=WePush switches there, quickly and several times.
    if (process.env.PALI_SPACE) {
      const ids = await page.evaluate(async (name) => {
        const st = await window.cove.spacesList()
        const all = st.spaces as { id: string; name: string }[]
        return { to: all.find((x) => x.name === name)?.id, back: all.find((x) => x.name !== name)?.id }
      }, process.env.PALI_SPACE)
      expect(ids.to).toBeTruthy()
      for (const id of [ids.back, ids.to, ids.back, ids.to])
        await page.evaluate((i) => window.cove.spacesSwitch(i as string), id)
      await page.waitForTimeout(800)
      const inTree = await page.evaluate(
        () => document.querySelectorAll('.sidebar-conductor-row, [data-testid="sidebar-conductor-row"]').length
      )
      console.log('conductor rows in sidebar after switch', inTree)
    }
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
    })
    await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
    await page.locator('.cmdk-panel input').fill(QUERY)
    await page.waitForTimeout(Number(process.env.PALI_WAIT ?? 1500))
    const info = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.cmdk-item')].map((el) => ({
        kind: el.dataset.kind ?? 'plain',
        text: el.innerText.replace(/\s+/g, ' ').trim().slice(0, 50),
        // a picture (img) vs only a glyph (svg) in the leading icon
        img: !!el.querySelector('.cmdk-ptile img, .cmdk-item-icon img'),
        tile: !!el.querySelector('.cmdk-ptile')
      }))
    )
    console.log(JSON.stringify(info, null, 1))
    if (process.env.PALI_DEBUG) {
      console.log(await page.evaluate(async () => {
        const d = await window.cove.conductorDirectory()
        return JSON.stringify(d.map((c) => [c.name, c.path, c.kind])) + document.querySelector('.cmdk-conductor .cmdk-ptile, [data-kind="conductor"] .cmdk-ptile')?.outerHTML.slice(0, 300)
      }))
    }
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate((d) => {
          document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
          window.cove.setTheme?.(d ? 'dark' : 'light')
        }, dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT, `palette-icons-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    const cond = info.filter((r) => r.kind === 'conductor')
    expect(cond.length).toBeGreaterThan(0)
    for (const r of cond) expect(r.img, r.text).toBe(true)
  } finally {
    await app.close().catch(() => {})
  }
})
