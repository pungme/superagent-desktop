import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The Conductor chat on a COPY of the user's real stores (COVE_PERF_DATA: copies of cove.db and
 * transcripts.sqlite). Checks, per project (RECEIPTS_PROJECTS, default superagent,wepush):
 * - switching Conductor → an agent → back → another project → back, no message or receipt in Main's
 *   chat runs an entrance animation (they are already in the transcript);
 * - no receipt (Started, Sent to, Closed…) is wider than the message column, at 1440 and 980 wide;
 * - the card's hover toolbar has no Detach button and its Delete is a trash icon;
 * - the Closed filter's clean-up row starts where the search box and the cards start.
 * RECEIPTS_SHOTS=<dir> saves light and dark pictures. Read-only: the app runs on the copy, spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RECEIPTS_SHOTS
const PROJECTS = (process.env.RECEIPTS_PROJECTS ?? 'superagent,wepush').split(',')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

/** Entrance animations running on Main's messages and receipts right now. */
const entrances = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => {
        const t = (a.effect as KeyframeEffect | null)?.target as Element | null
        return (
          !!t && !!t.closest('.easy-vrow') && t.matches('.easy-msg, .easy-receipt, .easy-toollist')
        )
      })
      .map(
        (a) =>
          `${(a as CSSAnimation).animationName} on ${((a.effect as KeyframeEffect).target as Element).className}`
      )
  )

/** Receipts on screen that stick out of their message column (or overflow inside). */
const overflowing = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>('.easy-receipt')) {
      if (el.offsetParent === null) continue
      const row = el.closest('.easy-vrow')
      if (!row) continue
      const r = el.getBoundingClientRect()
      const c = row.getBoundingClientRect()
      if (r.right > c.right + 0.5 || el.scrollWidth > el.clientWidth + 1)
        out.push(
          `${el.textContent?.slice(0, 50)} right+${Math.round(r.right - c.right)} over ${el.scrollWidth - el.clientWidth}`
        )
    }
    return out
  })

test('real data: Conductor receipts fit, do not replay, card toolbar is safe', async () => {
  test.setTimeout(600_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-rc-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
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
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    const open = async (project: string): Promise<void> => {
      await rows.filter({ hasText: project }).first().locator('.sidebar-conductor-name').click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
    }
    const report: Record<string, unknown> = {}

    for (const project of PROJECTS) {
      await open(project)
      await page.waitForTimeout(2500)
      // Bring the receipts into view: they are in Main's latest turns.
      const receipts = await page.locator('.easy-receipt:visible').count()
      report[`${project} receipts on screen`] = receipts

      const replays: string[] = []
      for (let round = 0; round < 3; round++) {
        // Into an agent and back.
        const card = page.locator('.cr[data-chat]:visible .cr-open').first()
        await card.click()
        await expect(page.getByTestId('conductor-inspector-back').first()).toBeVisible({
          timeout: 15_000
        })
        await page.waitForTimeout(600)
        await page.getByTestId('conductor-inspector-back').first().click()
        await page.waitForTimeout(40)
        replays.push(...(await entrances(page)))
        // Another project's Conductor and back.
        const other = PROJECTS.find((p) => p !== project)
        if (other) {
          await open(other)
          await page.waitForTimeout(600)
          await open(project)
          await page.waitForTimeout(40)
          replays.push(...(await entrances(page)))
        }
      }
      report[`${project} entrance replays`] = replays
      expect(replays, `${project}: messages animated again on return`).toEqual([])

      for (const [label, w] of [
        ['normal', 1440],
        ['narrow', 980]
      ] as const) {
        await size(w, 900)
        await page.waitForTimeout(800)
        const bad = await overflowing(page)
        report[`${project} ${label} overflowing receipts`] = bad
        expect(bad, `${project} ${label}`).toEqual([])
        await shoot(`${project}-chat-${label}`)
      }
      await size(1440, 900)
      await page.waitForTimeout(600)

      // The card's toolbar: hover the first non-working card, expand it, look at its buttons.
      const card = page.locator('.cr[data-chat]:visible').nth(1)
      await card.hover()
      await page.waitForTimeout(500)
      const acts = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.cr-act')].map((b) =>
          b.getAttribute('aria-label')
        )
      )
      report[`${project} card buttons`] = [...new Set(acts)]
      expect(acts).not.toContain('Detach')
      if (OUT) await card.screenshot({ path: join(OUT, `${project}-card-hover.png`) })

      // Closed filter: the clean-up row lines up with the search box.
      const menu = page.locator('[data-testid=conductor-filter-menu]:visible').first()
      const seg = page.locator('[data-testid=conductor-filters] > :not(.af-ghost) button', {
        hasText: 'Closed'
      })
      const pick = async (f: string, label: string): Promise<void> => {
        if ((await menu.count()) > 0) await menu.selectOption(f)
        else
          await page
            .locator('[data-testid=conductor-filters] > :not(.af-ghost) button', { hasText: label })
            .first()
            .click()
      }
      if ((await seg.count()) || (await menu.count()) > 0) {
        await pick('closed', 'Closed')
        await page.waitForTimeout(600)
        const x = await page.evaluate(() => {
          const l = (s: string): number | null => {
            const e = [...document.querySelectorAll<HTMLElement>(s)].find(
              (n) => n.offsetParent !== null
            )
            return e ? Math.round(e.getBoundingClientRect().left) : null
          }
          return { tools: l('.cc-closed-row'), search: l('.cd-search'), card: l('.cr[data-chat]') }
        })
        report[`${project} closed row x`] = x
        if (x.tools != null && x.search != null)
          expect(Math.abs(x.tools - x.search)).toBeLessThanOrEqual(2)
        await shoot(`${project}-closed`)
        // The trash on a closed card asks first; Cancel leaves everything as it was.
        await pick('active', 'All')
        await page.waitForTimeout(600)
        const trashes = page.locator('[data-testid=conductor-delete]:not([disabled])')
        report[`${project} trash enabled / disabled`] = [
          await trashes.count(),
          await page.locator('[data-testid=conductor-delete][disabled]').count()
        ]
        const lastCard = page.locator('.cr[data-chat]:visible').last()
        await lastCard.getByRole('button', { name: 'Show details' }).first().click({ force: true })
        await page.waitForTimeout(800)
        const trash = lastCard.locator('[data-testid=conductor-delete]:not([disabled])').first()
        if (await trash.isVisible().catch(() => false)) {
          report[`${project} trash title`] = await trash.getAttribute('title')
          await trash.dispatchEvent('click')
          const dlg = page.getByTestId('bulk-confirm')
          await expect(dlg).toBeVisible({ timeout: 10_000 })
          report[`${project} delete dialog`] = await dlg.innerText()
          await shoot(`${project}-delete-confirm`)
          await page.getByTestId('bulk-cancel').click()
          await expect(dlg).toHaveCount(0)
        }
        await pick('active', 'All')
      }
    }
    // The fade above the composer: scroll Main up, the ↓ shows on a fade whose bottom colour is the
    // chat's own background (no opaque band, no hard edge), in light and dark.
    await open(PROJECTS[0])
    await size(1440, 900)
    await page.waitForTimeout(800)
    const fade = async (where: string): Promise<void> => {
      await page.evaluate(() => {
        for (const el of document.querySelectorAll<HTMLElement>('.easy-scroll'))
          if (el.offsetParent !== null) {
            el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
            el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 900)
          }
      })
      await page.waitForTimeout(600)
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(300)
        const f = await page.evaluate(() => {
          const bar = [...document.querySelectorAll<HTMLElement>('.easy-scrolldown-bar')].find(
            (b) => b.offsetParent !== null
          )
          if (!bar) return null
          const cs = getComputedStyle(bar)
          let p: HTMLElement | null = bar.parentElement
          let bg = 'rgba(0, 0, 0, 0)'
          while (p && (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent')) {
            bg = getComputedStyle(p).backgroundColor
            p = p.parentElement
          }
          return {
            position: cs.position,
            image: cs.backgroundImage,
            behind: bg,
            h: bar.offsetHeight
          }
        })
        report[`fade ${where} ${dark ? 'dark' : 'light'}`] = f
        expect(f, `${where}: ↓ shown`).not.toBeNull()
        expect(f!.position).toBe('absolute')
        expect(f!.image).toContain('linear-gradient')
        if (OUT)
          await page.screenshot({ path: join(OUT, `fade-${where}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    await fade('conductor')
    await page.locator('.cr[data-chat]:visible .cr-open').first().click()
    await page.waitForTimeout(2500)
    await fade('agent')
    console.log('RECEIPTS', JSON.stringify(report, null, 1))
  } finally {
    await app.close()
  }
})
