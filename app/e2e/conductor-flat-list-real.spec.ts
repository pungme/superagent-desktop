import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The agents list as a flat list, on a COPY of the user's real stores. 2026-12-20, "why weird
 * indent?": the cards sat to the right of the Conductor's wire (spine, branch, dot), so a card read
 * as nested under something. Opt-in:
 *   COVE_PERF_DATA=… FLAT_SHOTS=<dir> [FLAT_TAG=after|before] [FLAT_PROJECT=wepush] [FLAT_MAIN=<out/main/index.js>]
 *   npx playwright test e2e/conductor-flat-list-real.spec.ts
 * Checks (after): no wire is drawn, every section label starts on the cards' left edge, and the
 * cards start one margin in from the list's edge, wide (1440) and narrow (1000) window, plus the
 * compact column beside the browser. Pictures of the Waiting label and its first card (the
 * person's screenshot) and of the compact column, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FLAT_SHOTS
const TAG = process.env.FLAT_TAG ?? 'after'
const PROJECT = process.env.FLAT_PROJECT ?? 'wepush'
const MAIN = process.env.FLAT_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')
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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FLAT_SHOTS')

type Geo = {
  listLeft: number
  cardLeft: number | null
  cards: number
  labels: { text: string; left: number }[]
  wires: number
}

async function geo(page: Page, sel: string): Promise<Geo> {
  return page.evaluate((s) => {
    const list = document.querySelector(s) as HTMLElement
    const tree = list.querySelector('.cd-tree.cards') as HTMLElement
    const cards = [...tree.querySelectorAll(':scope > .cr')] as HTMLElement[]
    const shown = (el: Element | null, pseudo?: string): boolean => {
      if (!el) return false
      const st = getComputedStyle(el, pseudo)
      if (pseudo && (st.content === 'none' || st.content === 'normal')) return false
      return st.display !== 'none' && st.visibility !== 'hidden'
    }
    let wires = 0
    if (shown(tree.querySelector(':scope > .cd-spine'))) wires++
    if (shown(tree.querySelector(':scope > .cd-root'))) wires++
    for (const c of cards) {
      if (shown(c.querySelector('.cr-dot'))) wires++
      if (shown(c, '::before')) wires++
    }
    return {
      listLeft: list.getBoundingClientRect().left,
      cardLeft: cards[0] ? cards[0].getBoundingClientRect().left : null,
      cards: cards.length,
      labels: [...tree.querySelectorAll(':scope > .cr-grp-label')].map((l) => ({
        text: (l.textContent ?? '').trim(),
        left: l.getBoundingClientRect().left
      })),
      wires
    }
  }, sel)
}

test('real data: the agents list is a flat list, cards flush under their labels', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-flat-data-'))
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-flat-fake-'))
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
    const both = async (
      name: string,
      clip?: { x: number; y: number; width: number; height: number }
    ): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({ path: join(out, `${name}-${dark ? 'dark' : 'light'}.png`), clip })
      }
      await theme(false)
    }

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1500)
    const mark = async (sel: string, tag: string): Promise<void> => {
      await page.evaluate(
        ([s2, t]) => {
          for (const el of document.querySelectorAll(`[data-flat=${t}]`))
            el.removeAttribute('data-flat')
          const l = [...document.querySelectorAll(s2)].find((e) => {
            const b = (e as HTMLElement).getBoundingClientRect()
            return b.width > 0 && b.height > 0
          })
          l?.setAttribute('data-flat', t)
        },
        [sel, tag] as const
      )
    }

    const check = (g: Geo, where: string): void => {
      log[where] = g
      if (!after) return
      expect(g.wires, `${where}: no wire drawn`).toBe(0)
      for (const l of g.labels)
        expect(
          Math.abs(l.left - g.cardLeft!),
          `${where}: ${l.text} flush with the cards`
        ).toBeLessThan(0.6)
      expect(g.cardLeft! - g.listLeft, `${where}: cards one margin in`).toBeLessThan(20)
    }

    for (const [w, h, name] of [
      [1440, 900, 'wide'],
      [1000, 760, 'narrow']
    ] as const) {
      await size(w, h)
      await page.waitForTimeout(900)
      await mark('.split-main.conductor .cd-list.cards', 'full')
      const FULL = '[data-flat=full]'
      check(await geo(page, FULL), name)
      // The person's spot: the Waiting label and the card under it.
      const label = page.locator(`${FULL} .cr-grp-label`, { hasText: /waiting/i }).first()
      if (await label.count()) {
        await page.evaluate((s) => {
          const l = [...document.querySelectorAll(`${s} .cr-grp-label`)].find((e) =>
            /waiting/i.test(e.textContent ?? '')
          ) as HTMLElement
          const list = document.querySelector(s) as HTMLElement
          list.scrollTop += l.getBoundingClientRect().top - list.getBoundingClientRect().top - 120
        }, FULL)
        await page.waitForTimeout(500)
        const lb = (await label.boundingBox())!
        const list = (await page.locator(FULL).boundingBox())!
        await both(`${name}-waiting`, {
          x: Math.round(list.x),
          y: Math.round(lb.y - 40),
          width: Math.round(Math.min(list.width, 520)),
          height: 260
        })
      }
      const list = (await page.locator(FULL).boundingBox())!
      await both(`${name}-list`, {
        x: Math.round(list.x - 40),
        y: Math.round(list.y),
        width: Math.round(list.width + 40),
        height: Math.round(list.height)
      })
    }

    // The compact column, beside the browser.
    await size(1440, 900)
    await page
      .getByRole('button', { name: 'Browser', exact: true })
      .first()
      .click()
      .catch(() => {})
    await page.waitForTimeout(1500)
    if (await compact.isVisible()) {
      await mark('[data-testid=conductor-compact] .cd-list', 'compact')
      check(await geo(page, '[data-flat=compact]'), 'compact')
      const b = (await compact.boundingBox())!
      await both('compact', {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(Math.min(b.height, 700))
      })
    }
  } finally {
    writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2))
    await app.close()
  }
})
