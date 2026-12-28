import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Every line of an agent card starts on one left edge, on a COPY of the user's real stores.
 * 2026-12-21, "did you remove indent?": inside a card the reason sat at 0, the summary 28px in,
 * the ✎ note at 0 and the pictures 42px in. Opt-in:
 *   COVE_PERF_DATA=… LINES_SHOTS=<dir> [LINES_TAG=after|before] [LINES_PROJECT=wepush] [LINES_MAIN=<out/main/index.js>]
 *   npx playwright test e2e/conductor-card-lines-real.spec.ts
 * Each card of the full list is opened (the pointer on it, as people see it) and every visible
 * line (reason, summary, live line, ✎ note, group tag, pictures, ask, question, limit, kept,
 * more) is measured against the tile's left edge, in a wide (1440) and a narrow (1000) window.
 * Pictures of the opened cards of each section, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LINES_SHOTS
const TAG = process.env.LINES_TAG ?? 'after'
const PROJECT = process.env.LINES_PROJECT ?? 'wepush'
const MAIN = process.env.LINES_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')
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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LINES_SHOTS')

const LINES = [
  '.cr-slim-why',
  '.cr-row2',
  '.cr-rest-in > .cr-line',
  '.cr-hand-note',
  '.cr-gtag',
  '.cr-chips',
  '.cr-chips > :first-child',
  '.rm-row > :first-child',
  ':scope > .cr-sim',
  '.cr-pics .at-strip > :first-child',
  '.cr-ask',
  '.cr-question',
  '.cr-limit',
  ':scope > .cd-kept',
  '.cr-more'
]

type Off = { card: string; line: string; dx: number }

async function offsets(page: Page, cardSel: string): Promise<{ off: Off[]; n: number }> {
  return page.evaluate(
    ([s, lines]) => {
      const c = document.querySelector(s) as HTMLElement
      const icon = c.querySelector('.cr-top .cr-icon') as HTMLElement | null
      if (!icon) return { off: [], n: 0 }
      const x = icon.getBoundingClientRect().left
      const off: { card: string; line: string; dx: number }[] = []
      let n = 0
      for (const sel of lines)
        for (const el of c.querySelectorAll<HTMLElement>(sel)) {
          const b = el.getBoundingClientRect()
          if (b.width < 1 || b.height < 1 || getComputedStyle(el).visibility === 'hidden') continue
          n++
          off.push({
            card: c.dataset.chat ?? '',
            line: sel,
            dx: Math.round((b.left - x) * 10) / 10
          })
        }
      return { off, n }
    },
    [cardSel, LINES] as const
  )
}

test('real data: every line of a card starts on the same left edge', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-lines-data-'))
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-lines-fake-'))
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
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b),
        [w, h]
      )
    await size(1440, 900)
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

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    log.rows = await rows.allTextContents()
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const compact = page.locator('[data-testid=conductor-compact]:visible').first()
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1500)
    await page.evaluate(() => {
      const l = [...document.querySelectorAll('.split-main.conductor .cd-list.cards')].find(
        (e) => (e as HTMLElement).getBoundingClientRect().width > 0
      )
      l?.setAttribute('data-lines', 'full')
    })
    const FULL = '[data-lines=full]'

    const all: Off[] = []
    for (const [w, h, name] of [
      [1440, 900, 'wide'],
      [1000, 760, 'narrow']
    ] as const) {
      await size(w, h)
      await page.waitForTimeout(900)
      const ids = await page.$$eval(`${FULL} .cd-tree.cards > .cr`, (cs) =>
        cs.map((c) => (c as HTMLElement).dataset.chat ?? '').filter(Boolean)
      )
      let lines = 0
      const shotSections = new Set<string>()
      for (const id of ids) {
        const sel = `${FULL} .cd-tree.cards > .cr[data-chat="${id}"]`
        const card = page.locator(sel)
        await card.scrollIntoViewIfNeeded()
        await card.locator('.cr-top').hover({ force: true, timeout: 5000 })
        await page.waitForTimeout(650)
        const { off, n } = await offsets(page, sel)
        lines += n
        all.push(...off.map((o) => ({ ...o, line: `${name} ${o.line}` })))
        // One picture per section: the first card that shows more than one line.
        const sec = await page.evaluate((s) => {
          let el = document.querySelector(s)?.previousElementSibling
          while (el && !el.classList.contains('cr-grp-label')) el = el.previousElementSibling
          return (el?.textContent ?? 'top').replace(/[^A-Za-z]+/g, '').toLowerCase()
        }, sel)
        // The person's screenshot (2026-12-21) was a Waiting card with pictures: always shot.
        const pics = (await card.locator('.cr-pics').count()) > 0
        const key = pics ? 'pictures' : sec
        if (n > 1 && !shotSections.has(key)) {
          shotSections.add(key)
          for (const dark of [false, true]) {
            await theme(dark)
            await card.locator('.cr-top').hover({ force: true, timeout: 5000 })
            await page.waitForTimeout(400)
            await card.screenshot({
              path: join(out, `${name}-${key}-${dark ? 'dark' : 'light'}.png`)
            })
          }
          await theme(false)
        }
        await page.mouse.move(5, 5)
      }
      log[`${name}-cards`] = ids.length
      log[`${name}-lines`] = lines
    }
    log.offsets = all
    const off = all.filter((o) => Math.abs(o.dx) > 0.6)
    log.off = off
    if (after) expect(off, "lines not on the tile's left edge").toEqual([])
  } finally {
    writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2))
    await app.close()
  }
})
