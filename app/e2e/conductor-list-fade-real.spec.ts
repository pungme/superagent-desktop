import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The agents list's bottom edge fades instead of slicing a card (2026-12-17, "this part is cut can
 * u fade out please"), on a COPY of the user's real stores (cloned per run, never written). Opt-in:
 *   COVE_PERF_DATA=… FADE_SHOTS=<dir> [FADE_PROJECT=wepush] npx playwright test e2e/conductor-list-fade-real.spec.ts
 * Checks, in the full list and the compact column, light and dark: 28px of fade while more is
 * below, none at the very end (the last card whole), a click in the faded band still reaches a card.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FADE_SHOTS
const PROJECT = process.env.FADE_PROJECT ?? 'superagent'
const MAIN = join(__dirname, '..', 'out', 'main', 'index.js')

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and FADE_SHOTS')

type Fade = {
  fade: number
  fadeTop: number
  mask: string
  scrollable: boolean
  hitCard: boolean
  lastBottom: number
  listBottom: number
  left?: number
  inline?: string
}

async function measure(page: Page, sel: string): Promise<Fade> {
  return page.evaluate((s) => {
    const l = ([...document.querySelectorAll(s)] as HTMLElement[]).find(
      (e) => e.getBoundingClientRect().height > 0
    ) as HTMLElement
    const cs = getComputedStyle(l)
    const lb = l.getBoundingClientRect()
    const cards = [...l.querySelectorAll('.cd-tree.cards > .cr')] as HTMLElement[]
    const last = cards[cards.length - 1]?.getBoundingClientRect()
    // A point inside the faded band, over the cards' column.
    const x = lb.left + lb.width * 0.6
    const hit = document.elementFromPoint(x, lb.bottom - 10)
    return {
      fade: parseFloat(cs.getPropertyValue('--fade-b')) || 0,
      fadeTop: parseFloat(cs.getPropertyValue('--fade-t')) || 0,
      mask: cs.maskImage,
      scrollable: l.scrollHeight > l.clientHeight + 1,
      hitCard: !!hit?.closest('.cr'),
      lastBottom: last ? last.bottom : 0,
      listBottom: lb.bottom,
      left: l.scrollHeight - l.clientHeight - l.scrollTop,
      inline: l.style.getPropertyValue('--fade-b')
    }
  }, sel)
}

test('real data: the agents list fades at its bottom edge', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-fade-data-'))
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-fade-fake-'))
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
  mkdirSync(OUT!, { recursive: true })
  const log: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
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
    const shots = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    const scroll = async (sel: string, where: 'top' | 'bottom'): Promise<void> => {
      const go = (): Promise<void> =>
        page.evaluate(
          ([s, w]) => {
            const l = ([...document.querySelectorAll(s)] as HTMLElement[]).find(
              (e) => e.getBoundingClientRect().height > 0
            ) as HTMLElement
            l.scrollTop = w === 'top' ? 0 : l.scrollHeight
          },
          [sel, where] as const
        )
      // Cards still settling (a picture strip loading) grow the list after a scroll: again until
      // the end stays the end.
      for (let i = 0; i < 6; i++) {
        await go()
        await page.waitForTimeout(400)
        const left = await page.evaluate((s) => {
          const l = ([...document.querySelectorAll(s)] as HTMLElement[]).find(
            (e) => e.getBoundingClientRect().height > 0
          ) as HTMLElement
          return l.scrollHeight - l.clientHeight - l.scrollTop
        }, sel)
        if (where === 'top' || left < 1) break
      }
    }

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    log.conductors = await page.locator('.sidebar-conductor-name').allInnerTexts()
    await page
      .locator('.sidebar-conductor-name')
      .filter({ hasText: new RegExp(PROJECT, 'i') })
      .first()
      .click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    // Every mounted Conductor has its own compact column: the one on screen.
    const compact = page.getByTestId('conductor-compact').locator('visible=true').first()
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1500)

    const FULL = '.split-main.conductor .cd-list.cards'
    await scroll(FULL, 'top')
    log.fullTop = await measure(page, FULL)
    await shots('full-top')
    await scroll(FULL, 'bottom')
    log.fullBottom = await measure(page, FULL)
    await shots('full-bottom')

    const top = log.fullTop as Fade
    const bottom = log.fullBottom as Fade
    expect(top.scrollable).toBe(true)
    expect(top.mask).toContain('linear-gradient')
    expect(top.fade).toBeCloseTo(28, 0)
    expect(bottom.fade).toBeCloseTo(0, 0)
    // The top edge the same way (2026-12-29): whole at the start, faded once scrolled.
    expect(top.fadeTop).toBe(0)
    expect(bottom.fadeTop).toBeCloseTo(28, 0)
    // A card straddling the edge (the person's screenshot): faded, and a click there still reaches it.
    await page.evaluate((sel) => {
      const l = ([...document.querySelectorAll(sel)] as HTMLElement[]).find(
        (e) => e.getBoundingClientRect().height > 0
      )!
      l.scrollTop = 0
      const lb = l.getBoundingClientRect()
      const cards = [...l.querySelectorAll('.cd-tree.cards > .cr')] as HTMLElement[]
      const c = cards.find((x) => x.getBoundingClientRect().top > lb.bottom - 30)!
      l.scrollTop += c.getBoundingClientRect().top - (lb.bottom - 30)
    }, FULL)
    await page.waitForTimeout(400)
    log.fullCut = await measure(page, FULL)
    await shots('full-cut')
    expect((log.fullCut as Fade).fade).toBeCloseTo(28, 0)
    expect((log.fullCut as Fade).hitCard).toBe(true)
    expect(bottom.lastBottom).toBeLessThanOrEqual(bottom.listBottom + 0.5)

    // A card scrolled up under the pinned source: its branch and dot are fading (no longer a
    // scroll-driven animation, lib/list-fade.ts), dots past the line are gone, the ones below whole.
    const wires = async (): Promise<{
      mid: number
      gone: number
      whole: number
      minAbove: number
    }> =>
      page.evaluate((sel) => {
        const l = ([...document.querySelectorAll(sel)] as HTMLElement[]).find(
          (e) => e.getBoundingClientRect().height > 0
        )!
        const cs = getComputedStyle(l)
        const line =
          l.getBoundingClientRect().top +
          l.clientTop +
          (parseFloat(cs.getPropertyValue('--sticky-y')) || 0) +
          (parseFloat(cs.getPropertyValue('--node-y')) || 0) +
          18
        let mid = -1
        let gone = 0
        let whole = 0
        let minAbove = 1
        for (const c of l.querySelectorAll<HTMLElement>('.cd-tree.cards > .cr')) {
          const d = c.querySelector<HTMLElement>('.cr-dot')!.getBoundingClientRect()
          const fm = /opacity\(([\d.]+)\)/.exec(
            getComputedStyle(c.querySelector('.cr-dot')!).filter
          )
          const f = fm ? Number(fm[1]) : 1
          const o = c.dataset.wireFade === undefined ? 1 : Number(c.dataset.wireFade)
          if (d.bottom <= line) {
            if (o === 0 && f === 0) gone++
            minAbove = Math.min(minAbove, o)
          } else if (d.top >= line + 18) {
            if (o === 1) whole++
          } else mid = o
        }
        return { mid, gone, whole, minAbove }
      }, FULL)
    await page.evaluate((sel) => {
      const l = ([...document.querySelectorAll(sel)] as HTMLElement[]).find(
        (e) => e.getBoundingClientRect().height > 0
      )!
      l.scrollTop = 0
      const cs = getComputedStyle(l)
      const line =
        l.getBoundingClientRect().top +
        (parseFloat(cs.getPropertyValue('--sticky-y')) || 0) +
        (parseFloat(cs.getPropertyValue('--node-y')) || 0) +
        18
      const dots = [...l.querySelectorAll<HTMLElement>('.cd-tree.cards > .cr .cr-dot')]
      // A card's dot 6px below the line, inside the band: the lowest one the list can still
      // scroll that far (a card near the end sits past the list's scroll end).
      const max = l.scrollHeight - l.clientHeight
      const need = dots
        .map((x) => x.getBoundingClientRect().top - (line + 6))
        .filter((n) => n > 0 && n <= max - 1)
      l.scrollTop = need[need.length - 1] ?? 0
    }, FULL)
    await page.waitForTimeout(400)
    log.wires = await wires()
    await shots('wire-fade')
    const w = log.wires as { mid: number; gone: number; whole: number; minAbove: number }
    expect(w.mid).toBeGreaterThan(0)
    expect(w.mid).toBeLessThan(1)
    expect(w.gone).toBeGreaterThan(0)
    expect(w.minAbove).toBe(0)
    expect(w.whole).toBeGreaterThan(0)

    // The compact column, beside the browser.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1500)
    const COMPACT = '.cd-list.compact'
    if (await page.locator(COMPACT).first().isVisible()) {
      await scroll(COMPACT, 'top')
      log.compactTop = await measure(page, COMPACT)
      await shots('compact-top')
      await scroll(COMPACT, 'bottom')
      log.compactBottom = await measure(page, COMPACT)
      const ct = log.compactTop as Fade
      if (ct.scrollable) expect(ct.fade).toBeCloseTo(28, 0)
      expect((log.compactBottom as Fade).fade).toBeCloseTo(0, 0)
    }
  } finally {
    writeFileSync(join(OUT!, 'fade.json'), JSON.stringify(log, null, 2))
    await app.close()
  }
})
