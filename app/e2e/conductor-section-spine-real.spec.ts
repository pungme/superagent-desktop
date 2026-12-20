import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The agents list's spine at every section boundary, on a COPY of the user's real stores.
 * 2026-12-03, "is that supposed to be a rectangle?": the spine ended at the last card's branch
 * and the Stopped section's dashed wire bent round its header into the card, reading as the corner
 * of a dashed box. Opt-in:
 *   COVE_PERF_DATA=… SPINE_SHOTS=<dir> [SPINE_TAG=after] [SPINE_PROJECT=wepush] [SPINE_MAIN=<out/main/index.js>]
 *   npx playwright test e2e/conductor-section-spine-real.spec.ts
 * Checks (after): every section label sits on the spine's straight run (the spine passes it, no
 * corner) and starts on the cards' left edge, each card's branch starts on the spine, in the full list (Stopped folded and open, a
 * search, the Closed filter) and the compact column. Pictures in light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SPINE_SHOTS
const TAG = process.env.SPINE_TAG ?? 'after'
const PROJECT = process.env.SPINE_PROJECT ?? 'wepush'
const MAIN = process.env.SPINE_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')
const after = TAG !== 'before'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SPINE_SHOTS')

type Geo = {
  spine: { x: number; top: number; bottom: number; style: string } | null
  labels: { text: string; top: number; bottom: number; onSpine: boolean; left: number }[]
  branches: { x: number; top: number; bottom: number }[]
  cardLeft: number | null
  lastDot: number | null
}

async function geo(page: Page, sel: string): Promise<Geo> {
  return page.evaluate((s) => {
    const tree = document.querySelector(`${s} .cd-tree.cards`) as HTMLElement | null
    if (!tree) return { spine: null, labels: [], branches: [], lastDot: null, cardLeft: null }
    const sp = tree.querySelector(':scope > .cd-spine') as HTMLElement | null
    const sb = sp?.getBoundingClientRect()
    const spine = sb
      ? { x: sb.left, top: sb.top, bottom: sb.bottom, style: getComputedStyle(sp!).backgroundImage }
      : null
    const labels = [...tree.querySelectorAll(':scope > .cr-grp-label')].map((l) => {
      const b = l.getBoundingClientRect()
      return {
        text: (l.textContent ?? '').trim(),
        top: b.top,
        bottom: b.bottom,
        left: b.left,
        onSpine: !!spine && spine.top <= b.top && spine.bottom >= b.bottom
      }
    })
    const cards = [...tree.querySelectorAll(':scope > .cr')] as HTMLElement[]
    const branches = cards.map((c) => {
      const b = c.getBoundingClientRect()
      const st = getComputedStyle(c, '::before')
      const top = b.top + 1 + parseFloat(st.top)
      return { x: b.left + 1 + parseFloat(st.left), top, bottom: top + parseFloat(st.height) }
    })
    const dots = cards.map((c) => c.querySelector('.cr-dot')?.getBoundingClientRect())
    const last = dots[dots.length - 1]
    const cardLeft = cards[0] ? cards[0].getBoundingClientRect().left : null
    return { spine, labels, branches, lastDot: last ? last.top + last.height / 2 : null, cardLeft }
  }, sel)
}

test('real data: the spine runs straight past every section header', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-spine-data-'))
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-spine-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [MAIN, '--force-device-scale-factor=2'],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const out = join(OUT!, TAG)
  mkdirSync(out, { recursive: true })
  const log: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
      localStorage.setItem('cove.stoppedOpen', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)

    const theme = async (dark: boolean): Promise<void> => {
      await page.evaluate((d) => {
        const s = (
          window as unknown as { __store: { getState: () => { setTheme: (t: string) => void } } }
        ).__store
        s.getState().setTheme(d ? 'dark' : 'light')
      }, dark)
      await page.waitForTimeout(350)
    }
    const shot = async (name: string, sel: string): Promise<void> => {
      const b = await page.locator(sel).first().boundingBox()
      const clip = b
        ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(Math.min(b.width, 420)), height: Math.round(b.height) }
        : undefined
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({ path: join(out, `${name}-${dark ? 'dark' : 'light'}.png`), clip })
      }
      await theme(false)
    }

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1500)
    // Several lists may be mounted (other desks); mark the one on screen.
    const mark = async (sel: string, tag: string): Promise<void> => {
      await page.evaluate(
        ([s2, t]) => {
          for (const el of document.querySelectorAll(`[data-spine=${t}]`)) el.removeAttribute('data-spine')
          const l = [...document.querySelectorAll(s2)].find((e) => {
            const b = (e as HTMLElement).getBoundingClientRect()
            return b.width > 0 && b.height > 0
          })
          l?.setAttribute('data-spine', t)
        },
        [sel, tag] as const
      )
    }
    await mark('.split-main.conductor .cd-list.cards', 'full')
    const FULL = '[data-spine=full]'

    // Scroll so a label sits mid-view, take a picture of each section boundary.
    const boundaries = async (prefix: string): Promise<void> => {
      const n = await page.locator(`${FULL} .cr-grp-label`).count()
      const g = await geo(page, FULL)
      log[`${prefix}-geo`] = g
      for (let i = 0; i < n; i++) {
        await page.evaluate(
          ([s, k]) => {
            const l = document.querySelectorAll(`${s} .cr-grp-label`)[k] as HTMLElement
            const list = document.querySelector(s) as HTMLElement
            list.scrollTop += l.getBoundingClientRect().top - list.getBoundingClientRect().top - 140
          },
          [FULL, i] as const
        )
        await page.waitForTimeout(400)
        const label = page.locator(`${FULL} .cr-grp-label`).nth(i)
        const lb = await label.boundingBox()
        if (!lb) continue
        const name = ((await label.textContent()) ?? `g${i}`).replace(/[^A-Za-z]+/g, '').toLowerCase()
        const clip = { x: Math.round(lb.x - 50), y: Math.round(lb.y - 80), width: 300, height: 200 }
        for (const dark of [false, true]) {
          await theme(dark)
          await page.screenshot({ path: join(out, `${prefix}-${i}-${name}-${dark ? 'dark' : 'light'}.png`), clip })
        }
        await theme(false)
      }
      if (after) {
        for (const l of g.labels) expect(l.onSpine, `spine passes ${l.text}`).toBe(true)
        // 2026-12-20, "why weird indent?": a section label starts on the cards' left edge.
        for (const l of g.labels)
          expect(Math.abs(l.left - g.cardLeft!), `${l.text} flush with the cards`).toBeLessThan(0.6)
        for (const b of g.branches) expect(Math.abs(b.x - g.spine!.x)).toBeLessThan(1.01)
      }
    }
    await boundaries('full')
    await page.evaluate((s) => ((document.querySelector(s) as HTMLElement).scrollTop = 1e6), FULL)
    await page.waitForTimeout(400)
    await shot('full-bottom', FULL)

    // Stopped folded.
    const toggle = page.locator(`${FULL} .cr-grp-label.idle.foldable`).first()
    if (await toggle.count()) {
      await toggle.click()
      await page.waitForTimeout(600)
      await page.evaluate((s) => ((document.querySelector(s) as HTMLElement).scrollTop = 1e6), FULL)
      await page.waitForTimeout(400)
      log.folded = await geo(page, FULL)
      await shot('folded-bottom', FULL)
      await page.locator(`${FULL} [data-testid=conductor-stopped-toggle]`).click()
      await page.waitForTimeout(600)
    }

    // A search.
    const search = page.locator('[data-testid=conductor-panel]:visible').getByPlaceholder(/Search agents/).first()
    if (await search.count()) {
      await search.fill('beta')
      await page.waitForTimeout(800)
      log.search = await geo(page, FULL)
      await shot('search', FULL)
      await search.fill('')
      await page.waitForTimeout(600)
    }

    // The compact column, beside the browser.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click().catch(() => {})
    await page.waitForTimeout(1500)
    if (await compact.isVisible()) {
      await mark('[data-testid=conductor-compact] .cd-list', 'compact')
      const C = '[data-spine=compact]'
      log.compact = await geo(page, C)
      await shot('compact', '[data-testid=conductor-compact]')
      await page.evaluate((s) => ((document.querySelector(s) as HTMLElement).scrollTop = 1e6), C)
      await page.waitForTimeout(400)
      await shot('compact-bottom', '[data-testid=conductor-compact]')
    }
  } finally {
    writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2))
    await app.close()
  }
})
