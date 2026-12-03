import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { orderAgents, type ConductorSession } from '../src/shared/conductor'

/**
 * The agents search made fuzzy (2026-12-03, "is search here good? fuzzy?" … "Make it fuzzy"), on a
 * COPY of the user's real stores (COVE_PERF_DATA, cloned again here so the folder is never written).
 * Types the person's own kind of queries into "Search agents, #142 or WD-299" and ⌘K on the real
 * agents of SEARCH_PROJECT (default superagent; all of them, closed ones too, under All), checks
 * what comes first, times every keystroke in the window and the ranking on every project's agents
 * (×2, 300+), and saves light and dark pictures to SEARCH_SHOTS.
 * SEARCH_BEFORE=1 with COVE_APP_OUT=<an old build inside app/>: pictures and results only.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SEARCH_SHOTS
const PROJECT = process.env.SEARCH_PROJECT ?? 'superagent'
const BEFORE = !!process.env.SEARCH_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

/** Query → a word the first result's title must contain (after); null = nothing unrelated. */
const QUERIES: [string, string | null][] = [
  ['statstics', 'Statistics'],
  ['stat ic', 'Statistics'],
  ['cmdk', 'Cmd-K'],
  ['ipad', 'iPad'],
  ['beta94', 'beta.94'],
  ['login expired', 'Expired login'],
  ['conductr', 'Conductor'],
  ['#280', 'Cmd-K'],
  ['wepush', null]
]
const SHOTS = ['statstics', 'stat ic', 'cmdk', 'beta94']

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SEARCH_SHOTS')

test('real data: the agents search is fuzzy, ranked, marked and fast', async () => {
  test.setTimeout(400_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-search-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-search-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const tag = BEFORE ? 'before' : 'after'
  const report: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const shots = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT!, `${tag}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    // Every project's agents, as the window gets them: the ranking on 300+ of them.
    const all = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const out: unknown[] = []
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        if (st) out.push(...st.sessions)
      }
      return out
    })
    const many = [...all, ...all].map((s, i) => ({ ...(s as ConductorSession), chatId: `x${i}` }))
    const t0 = performance.now()
    let keys = 0
    for (const [q] of QUERIES)
      for (let n = 1; n <= q.length; n++) {
        orderAgents(many, 'active', q.slice(0, n))
        keys++
      }
    report.ranking = { agents: many.length, msPerKey: +((performance.now() - t0) / keys).toFixed(2) }
    console.log('SEARCH ranking', JSON.stringify(report.ranking))

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(2500)
    const search = panel.getByPlaceholder('Search agents, #142 or WD-299')
    const results = (): Promise<{ titles: string[]; marks: number }> =>
      panel.evaluate((root) => {
        const cards = [...root.querySelectorAll<HTMLElement>('.cr')].filter((c) => c.offsetParent)
        return {
          titles: cards.map((c) => c.querySelector('.cr-title')?.textContent ?? ''),
          marks: root.querySelectorAll('.cr-title mark.mt-hit').length
        }
      })
    const found: Record<string, string[]> = {}
    for (const [q, want] of QUERIES) {
      await search.fill(q)
      await page.waitForTimeout(300)
      await page.mouse.move(5, 5)
      const r = await results()
      found[q] = r.titles.slice(0, 5)
      console.log(`SEARCH ${tag} ${JSON.stringify(q)} → ${r.titles.length}: ${JSON.stringify(r.titles.slice(0, 4))}`)
      if (!BEFORE) {
        if (want) {
          expect(r.titles[0], q).toContain(want)
          if (!q.startsWith('#')) expect(r.marks, q).toBeGreaterThan(0)
        } else for (const t of r.titles) expect(t.toLowerCase(), q).toContain(q)
      }
      if (SHOTS.includes(q)) await shots(`list-${q.replace(/\W+/g, '')}`)
    }
    report.found = found

    // Each keystroke typed for real, to the list redrawn (two frames).
    await search.fill('')
    await search.focus()
    const perKey: number[] = []
    for (const ch of 'statstics icons') {
      const t = Date.now()
      await page.keyboard.type(ch)
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
      )
      perKey.push(Date.now() - t)
    }
    report.typing = { maxMs: Math.max(...perKey), avgMs: +(perKey.reduce((a, b) => a + b, 0) / perKey.length).toFixed(1) }
    console.log('SEARCH typing', JSON.stringify(report.typing))
    if (!BEFORE) expect(Math.max(...perKey)).toBeLessThan(150)
    await search.fill('')

    // ⌘K: the same words.
    for (const q of ['statstics', 'cmdk']) {
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
      )
      await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
      await page.locator('.cmdk-input').fill(q)
      await page.waitForTimeout(400)
      const agents = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.cmdk-item[data-kind="agent"] .cmdk-item-label')].map(
          (e) => e.textContent ?? ''
        )
      )
      console.log(`SEARCH ${tag} ⌘K ${q} → ${JSON.stringify(agents.slice(0, 4))}`)
      if (!BEFORE) expect(agents[0], q).toContain(q === 'cmdk' ? 'Cmd-K' : 'Statistics')
      await shots(`cmdk-${q}`)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
    }
    writeFileSync(join(OUT!, `${tag}-report.json`), JSON.stringify(report, null, 2))
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
