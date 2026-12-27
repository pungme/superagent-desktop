import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Nothing in the agents list is hidden or folded by default, on a COPY of the user's real stores.
 * 2026-12-21, "why are we hiding anything man? wtf": Stopped sat collapsed below Done, so "Agents
 * 18" stood over a list that showed fewer cards. Opt-in:
 *   COVE_PERF_DATA=… HIDDEN_SHOTS=<dir> [HIDDEN_TAG=after|before] [HIDDEN_PROJECTS=superagent,supercut] [HIDDEN_MAIN=…]
 *   npx playwright test e2e/conductor-nothing-hidden-real.spec.ts
 * Each project starts with no remembered state (no Stopped toggle, the All filter): the header's
 * count, the cards drawn and the project's open agents are one number, in a wide (1440) and narrow
 * (1000) window and the compact column; no fold toggle anywhere; Stopped cards are listed. Then a
 * filter is picked and the count follows the cards. Pictures of the top and the bottom (Done and
 * Stopped), light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HIDDEN_SHOTS
const TAG = process.env.HIDDEN_TAG ?? 'after'
const PROJECTS = (process.env.HIDDEN_PROJECTS ?? 'superagent,supercut').split(',')
const MAIN = process.env.HIDDEN_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')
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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and HIDDEN_SHOTS')

type Seen = {
  header: number | null
  cards: number
  labels: string[]
  toggles: number
  idle: number
}

async function seen(page: Page, sel: string): Promise<Seen> {
  return page.evaluate((s) => {
    const list = document.querySelector(s) as HTMLElement
    const tree = list.querySelector('.cd-tree.cards') as HTMLElement | null
    const kids = tree ? ([...tree.children] as HTMLElement[]) : []
    const cards = kids.filter((k) => k.classList.contains('cr'))
    const head =
      list
        .closest('[data-testid=conductor-panel]')
        ?.querySelector('[data-testid=conductor-agents-count]') ?? list.querySelector('.cd-count')
    const n = (head?.textContent ?? '').match(/\d+/)
    return {
      header: n ? Number(n[0]) : null,
      cards: cards.length,
      labels: kids
        .filter((k) => k.classList.contains('cr-grp-label'))
        .map((k) => (k.textContent ?? '').trim()),
      toggles: list.querySelectorAll(
        '[data-testid=conductor-stopped-toggle], .cr-grp-label.foldable'
      ).length,
      idle: cards.filter((c) => c.dataset.state === 'idle').length
    }
  }, sel)
}

test('real data: every agent is listed, the count is the cards shown', async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-hidden-data-'))
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-hidden-fake-'))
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
    // A fresh window: nothing remembered (the old Stopped toggle, a filter).
    await page.evaluate(() => {
      for (const k of Object.keys(localStorage))
        if (k === 'cove.stoppedOpen' || k.startsWith('cove.conductor.filter:'))
          localStorage.removeItem(k)
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    const sizeOnce = async (w: number, h: number): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, [a, b]) => {
          const win =
            BrowserWindow.getAllWindows().find((x) => x.isVisible()) ??
            BrowserWindow.getAllWindows()[0]
          win.setSize(a, b)
          return true
        },
        [w, h]
      )
    }
    const size = async (w: number, h: number): Promise<void> => {
      for (let i = 1; ; i++)
        try {
          await sizeOnce(w, h)
          return
        } catch (e) {
          if (i >= 3) throw e
          await page.waitForTimeout(500)
        }
    }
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
    const shoot = async (name: string, sel: string, end: 'top' | 'bottom'): Promise<void> => {
      await page.evaluate(
        ([s, e]) => {
          const l = document.querySelector(s) as HTMLElement
          l.scrollTop = e === 'top' ? 0 : l.scrollHeight
        },
        [sel, end] as const
      )
      await page.waitForTimeout(500)
      const b = (await page.locator(sel).boundingBox())!
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({
          path: join(out, `${name}-${end}-${dark ? 'dark' : 'light'}.png`),
          clip: {
            x: Math.round(b.x),
            y: Math.round(b.y),
            width: Math.round(b.width),
            height: Math.round(Math.min(b.height, 820))
          }
        })
      }
      await theme(false)
    }
    const mark = async (sel: string, tag: string): Promise<string> => {
      await page.evaluate(
        ([s2, t]) => {
          for (const el of document.querySelectorAll(`[data-h=${t}]`)) el.removeAttribute('data-h')
          const l = [...document.querySelectorAll(s2)].find(
            (e) => (e as HTMLElement).getBoundingClientRect().width > 0
          )
          l?.setAttribute('data-h', t)
        },
        [sel, tag] as const
      )
      return `[data-h=${tag}]`
    }

    for (const project of PROJECTS) {
      const ws = await page.evaluate(async (p) => {
        const tree = await window.cove.storeTree()
        return tree.flatMap((g) => g.workspaces).find((w) => w.name === p)?.id ?? null
      }, project)
      if (!ws) continue
      const open = await page.evaluate(
        async (w) =>
          (await window.cove.conductorGet(w))!.sessions.filter((x) => x.status !== 'closed').length,
        ws
      )
      log[`${project}-open`] = open
      await size(1440, 900)
      const rows = page.getByTestId('sidebar-conductor-row')
      await rows.filter({ hasText: project }).first().locator('.sidebar-conductor-name').click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
      const compact = page.locator('[data-testid=conductor-compact]:visible').first()
      if (await compact.isVisible())
        await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
      await page.waitForTimeout(1800)

      for (const [w, h, name] of [
        [1440, 900, 'wide'],
        [1000, 760, 'narrow']
      ] as const) {
        await size(w, h)
        await page.waitForTimeout(900)
        const FULL = await mark('.split-main.conductor .cd-list.cards', 'full')
        const g = await seen(page, FULL)
        log[`${project}-${name}`] = g
        await shoot(`${project}-${name}`, FULL, 'top')
        await shoot(`${project}-${name}`, FULL, 'bottom')
        if (after) {
          expect(g.toggles, `${project} ${name}: no fold`).toBe(0)
          expect(g.cards, `${project} ${name}: every open agent listed`).toBe(open)
          expect(g.header, `${project} ${name}: header = cards`).toBe(g.cards)
        }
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
        const C = await mark('[data-testid=conductor-compact] .cd-list', 'compact')
        const g = await seen(page, C)
        log[`${project}-compact`] = g
        await shoot(`${project}-compact`, C, 'bottom')
        if (after) {
          expect(g.cards, `${project} compact: every open agent listed`).toBe(open)
          expect(g.header, `${project} compact: header = cards`).toBe(g.cards)
        }
        await page
          .getByRole('button', { name: 'Browser', exact: true })
          .first()
          .click()
          .catch(() => {})
        await page.waitForTimeout(1200)
      }

      // A filter picked: the count follows the cards listed.
      if (after) {
        const FULL = await mark('.split-main.conductor .cd-list.cards', 'full')
        const done = page.locator(`${FULL} [data-testid=conductor-filter-done]`).first()
        if (await done.count()) {
          await done.click({ force: true })
          await page.waitForTimeout(600)
          const g = await seen(page, FULL)
          log[`${project}-done-filter`] = g
          expect(g.header).toBe(g.cards)
          await page
            .locator(`${FULL} [data-testid=conductor-filter-active]`)
            .first()
            .click({ force: true })
          await page.waitForTimeout(600)
        }
      }
    }
  } finally {
    writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2))
    await app.close()
  }
})
