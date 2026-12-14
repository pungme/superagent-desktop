import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { shortWhy, stateLabelShort } from '../src/shared/conductor'

/**
 * Every Waiting card says why (2026-12-14, the person on WD-374 "Digest 9 Dec run check", whose
 * progress pill read only "Waiting 86%": "it should also say why it is in waiting state?"). On a
 * CLONE of the real stores (COVE_PERF_DATA), the WAIT_PROJECT Conductor: the agent WAIT_KEY's
 * slim row, its hover peek, the expanded card's meter, and the compact column at its normal and
 * narrow width, light and dark (WAIT_SHOTS). Every Waiting pill / meter on screen must hold more
 * than the bare word. COVE_APP_OUT + WAIT_CHECK=0 records an older build.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WAIT_SHOTS
const PROJECT = process.env.WAIT_PROJECT ?? 'wepush'
const KEY = process.env.WAIT_KEY ?? 'WD-374'
const CHECK = process.env.WAIT_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and WAIT_SHOTS')

test('real data: a Waiting card says why, on every card and the peek', async () => {
  test.setTimeout(300_000)
  const copy = mkdtempSync(join(tmpdir(), 'cove-wait-data-'))
  for (const f of ['cove.db', 'cove.db-wal', 'cove.db-shm', 'transcripts.sqlite', 'transcripts.sqlite-wal', 'transcripts.sqlite-shm'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(copy, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-wait-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: copy,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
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
    const info = await page.evaluate(
      async ([name, key]) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        const live = st.sessions.filter((s) => s.status !== 'closed')
        const t = live.find((s) => s.key === key || s.title.startsWith(key))
        return {
          n: live.length,
          waiting: live.filter((s) => s.state === 'waiting').map((s) => `${s.key ?? '#' + s.ticket}: ${s.stateWhy}`),
          target: t ? { chatId: t.chatId, why: t.stateWhy, state: t.state, pct: t.progress?.pct } : null
        }
      },
      [PROJECT, KEY]
    )
    console.log('WAIT agents', JSON.stringify(info, null, 1))
    expect(info.target?.state).toBe('waiting')
    const target = info.target!.chatId
    // What every card must say: the short reason (the whole one is the tooltip).
    const reason = shortWhy(info.target!.why)
    const label = stateLabelShort({ status: 'idle', state: 'waiting', stateWhy: info.target!.why })
    // The narrow list and slim rows show the reason alone (the group label says Waiting).
    const bit = /^already happened/i.test(info.target!.why) ? 'already happened' : reason.slice(0, 12)
    const has = (t: string, want: string): boolean =>
      t.replace(/\s+/g, ' ').toLowerCase().includes(want.replace(/…$/, '').toLowerCase())
    console.log('WAIT expects', JSON.stringify({ reason, label }))

    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible()) await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(1500)
    const theme = (t: string): Promise<void> =>
      page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
    const both = async (name: string, el?: import('@playwright/test').Locator): Promise<void> => {
      for (const t of ['light', 'dark']) {
        await theme(t)
        await page.waitForTimeout(300)
        if (el) await el.screenshot({ path: join(OUT!, `${name}-${t}.png`) })
        else await page.screenshot({ path: join(OUT!, `${name}-${t}.png`) })
      }
      await theme('light')
    }
    // Every Waiting pill or meter on screen says more than "Waiting".
    const bareWaits = (root: import('@playwright/test').Locator): Promise<string[]> =>
      root.evaluate((r) =>
        [...r.querySelectorAll('[data-state=waiting] [data-testid=conductor-pill], .cr-compact .cd-pill.waiting')]
          .filter((p) => (p as HTMLElement).offsetParent)
          .map((p) => (p.querySelector('.cr-meter-w, .cr-pill-t') ?? p).textContent!.replace(/\s+/g, ' ').trim())
          .filter((t) => /^waiting$/i.test(t))
      )

    // 1. The full list: the slim row.
    const card = panel.locator(`[data-chat="${target}"]`)
    await card.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(500)
    const slimText = await card.getByTestId('conductor-pill').first().innerText()
    console.log('WAIT slim pill:', slimText)
    await both('list-slim')
    if (CHECK) {
      expect(has(slimText, reason)).toBe(true)
      expect(await bareWaits(panel)).toEqual([])
    }

    // 2. Its hover peek.
    const peek = page.locator('[data-testid=agent-hover-peek].on')
    const wantTitle = (await card.locator('.cr-title').innerText()).trim()
    for (let i = 0; i < 4; i++) {
      await page.mouse.move(5, 5)
      await page.waitForTimeout(400)
      await card.scrollIntoViewIfNeeded()
      const cb = (await card.boundingBox())!
      await page.mouse.move(cb.x + 80, cb.y + cb.height / 2)
      await expect(peek).toHaveCount(1, { timeout: 5000 })
      await page.waitForTimeout(400)
      if ((await peek.locator('.hpk-title').innerText()).trim() === wantTitle) break
    }
    expect((await peek.locator('.hpk-title').innerText()).trim()).toBe(wantTitle)
    const peekText = await peek.locator('.hpk-head .cd-pill').innerText()
    console.log('WAIT peek pill:', peekText)
    await both('peek')
    if (CHECK) expect(peekText).toBe(label)

    // 3. Expanded: the open card with its progress meter.
    await card.locator('.cr-act').first().click()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(800)
    const meter = card.locator('.cr-meter')
    const meterText = (await meter.count()) ? await meter.first().innerText() : '(no meter)'
    console.log('WAIT open meter:', meterText.replace(/\s+/g, ' '))
    await both('list-open')
    await both('list-open-card', card)
    if (CHECK && (await meter.count())) {
      expect(has(meterText, bit)).toBe(true)
      expect(meterText).toMatch(/\d+%/)
    }

    // 3b. A wider window: the agents column has room for the whole "Waiting for …" meter.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(2200, 1100))
    await page.waitForTimeout(900)
    await card.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(500)
    const wide = (await meter.count()) ? await meter.first().innerText() : '(no meter)'
    console.log('WAIT open meter wide:', wide.replace(/\s+/g, ' '))
    await both('list-open-wide')
    await both('list-open-wide-card', card)
    if (CHECK && (await meter.count())) expect(has(wide, bit)).toBe(true)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.waitForTimeout(900)

    // 4. The compact column beside the browser, normal then narrow.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(1000)
    for (const w of [360, 260]) {
      await compact.evaluate((el, px) => {
        const e = el as HTMLElement
        e.style.width = `${px}px`
        e.style.minWidth = `${px}px`
        e.style.flex = 'none'
      }, w)
      await page.waitForTimeout(500)
      const cc = compact.locator(`[data-chat="${target}"]`)
      await cc.scrollIntoViewIfNeeded()
      await page.mouse.move(5, 5)
      await page.waitForTimeout(400)
      const ct = await cc.getByTestId('conductor-pill').first().innerText()
      const pillBox = (await cc.getByTestId('conductor-pill').first().boundingBox())!
      const cardBox = (await cc.boundingBox())!
      console.log(`WAIT compact ${w}:`, ct.replace(/\s+/g, ' '), 'pill', Math.round(pillBox.width), 'card', Math.round(cardBox.width))
      await both(`compact-${w}`, compact)
      if (CHECK) {
        expect(has(ct, label)).toBe(true)
        expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5)
        expect(await bareWaits(compact)).toEqual([])
      }
    }
  } finally {
    await app.close()
  }
})
