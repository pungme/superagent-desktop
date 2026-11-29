import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The honest agent states on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding
 * copies of cove.db and transcripts.sqlite). The copy predates the states, so this also checks that
 * they are judged again on load. Opt-in; STATES_SHOTS=<folder> saves the pictures (light and dark).
 * Read-only for the real data: the app runs on the copy and spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STATES_SHOTS
const PROJECT = process.env.STATES_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
// A turn: stays "running" for a while, so the list has a Working agent (STATES_RUN).
setTimeout(() => process.exit(0), 90_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and STATES_SHOTS')

test('real data: no unfinished agent sits under Done', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-st-fake-'))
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
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const ov = (await window.cove.conductorOverview()).find((o) => o.workspaceId === w.id)!
      return {
        ws: w.id,
        overview: ov,
        sessions: st.sessions
          .filter((s) => s.status !== 'closed')
          .map((s) => ({
            id: s.chatId,
            title: s.title,
            state: s.state,
            why: s.stateWhy ?? '',
            note: s.keepNote ?? '',
            action: !!(s.ask || s.approval),
            check: s.check ?? ''
          }))
      }
    }, PROJECT)
    for (const s of info.sessions)
      console.log(`STATE ${String(s.state).padEnd(9)} ${s.title.slice(0, 44).padEnd(44)} ${s.why}`)
    console.log('OVERVIEW', JSON.stringify(info.overview))

    // Every live agent was judged (the copy had no states): none is left without one, none is a
    // bare "idle", and every Waiting one says why.
    expect(info.sessions.every((s) => !!s.state && s.state !== 'idle')).toBe(true)
    for (const s of info.sessions) if (s.state === 'waiting') expect(s.why, s.title).not.toBe('')
    // Needs you only with its action on the card (an ask, a plain question, an approval); never
    // because of a note or a word alone (2026-11-29).
    for (const s of info.sessions)
      if (s.state === 'needs-you')
        expect(s.action, `${s.title} is amber with nothing to click`).toBe(true)
    // The three finished agents from that report.
    for (const t of [
      'Foldable & iPad: Conductor split view',
      'iPhone transcript jumps on scroll-up',
      'Agent status: stop marking unfinished as Done'
    ]) {
      const a = info.sessions.find((s) => s.title === t)
      if (a) expect(a.state, t).toBe('done')
    }
    // The two cards from the report.
    const monitoring = info.sessions.find((s) => s.title === 'monitoring')
    if (monitoring) expect(monitoring.state).not.toBe('done')
    const badge = info.sessions.find((s) => /Recommendation score badge/.test(s.title))
    if (badge) expect(badge.state).not.toBe('done')
    // The sidebar/phone counts are the list's states.
    const n = (k: string): number => info.sessions.filter((s) => s.state === k).length
    expect(info.overview.needsYou).toBe(n('needs-you'))
    expect(info.overview.working).toBe(n('working'))
    expect(info.overview.waiting).toBe(n('waiting'))
    expect(info.overview.idle).toBe(n('idle'))
    expect(info.overview.done).toBe(n('done'))

    // A running agent beside the rest: one Waiting agent gets a message (in the copy only).
    const run = info.sessions.find((s) => s.state === 'waiting')
    if (run) {
      await page.evaluate((id) => window.cove.conductorSend(id, 'status?'), run.id)
      await page.waitForTimeout(1500)
    }

    // The list.
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    // The groups, in their order.
    const pills = await panel.getByTestId('conductor-pill').allTextContents()
    console.log('PILLS', JSON.stringify(pills))
    // No card whose pill says Done carries a "Needs you" line.
    const doneWithNote = await panel
      .locator('[data-testid=conductor-session][data-state=done] .cd-kept.warn')
      .allTextContents()
    expect(doneWithNote.filter((t) => /needs you/i.test(t))).toEqual([])
    // Every amber card shows what to do, on the card.
    const amber = panel.locator('[data-testid=conductor-session][data-state=needs-you]')
    for (let i = 0; i < (await amber.count()); i++)
      await expect(
        amber.nth(i).locator('[data-testid=conductor-card-ask], [data-testid=conductor-approval]')
      ).toHaveCount(1)
    // The progress line never repeats the pill.
    expect(await panel.getByTestId('agent-progress').allTextContents()).not.toContainEqual(
      expect.stringMatching(/needs you/)
    )
    for (const s of info.sessions)
      if (s.id !== run?.id)
        await expect(
          panel.locator(`[data-testid=conductor-session][data-chat="${s.id}"]`)
        ).toHaveAttribute('data-state', s.state!)
    console.log('WORKING', await panel.locator('[data-state=working]').count())

    mkdirSync(OUT!, { recursive: true })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    await theme(false)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'states-list-light.png') })
    await theme(true)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'states-list-dark.png') })
    // Scroll to the end of the list (Idle and Done).
    await panel.locator('[data-testid=conductor-session]').last().scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'states-list-end-dark.png') })
    await theme(false)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'states-list-end-light.png') })

    // A card the classifier thinks may need you but has nothing to click: the quiet link.
    const check = panel.getByTestId('conductor-check').first()
    if (await check.count()) {
      const cardOf = check.locator('xpath=ancestor::*[@data-testid="conductor-session"][1]')
      await cardOf.scrollIntoViewIfNeeded()
      await theme(true)
      await page.waitForTimeout(300)
      await cardOf.screenshot({ path: join(OUT!, 'check-card-dark.png') })
      await theme(false)
      await page.waitForTimeout(300)
      await cardOf.screenshot({ path: join(OUT!, 'check-card-light.png') })
    }

    // The sidebar row: every count is there, in the order of the list.
    const row = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first()
    const line = row.getByTestId('sidebar-conductor-count')
    console.log(
      'SIDEBAR',
      await row.locator('.sidebar-conductor-name').textContent(),
      '|',
      (await line.locator('.sc-part').allTextContents()).join(' / '),
      '| fit',
      await line.getAttribute('data-fit')
    )
    await row.screenshot({ path: join(OUT!, 'states-sidebar-row.png') })

    // An opened agent: the fleet strip's counts.
    const first = info.sessions.find((s) => s.state === 'needs-you') ?? info.sessions[0]
    await panel.locator(`.cr[data-chat="${first.id}"] .cr-open`).click()
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${first.id}"]`)
    ).toBeVisible()
    await page.waitForTimeout(900)
    await page.screenshot({ path: join(OUT!, 'states-open-light.png') })
    await theme(true)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(OUT!, 'states-open-dark.png') })

    // A plain-text question's Reply opens that agent with the cursor in ITS composer.
    await page.getByTestId('conductor-panel').first().isVisible()
    const back = page
      .locator('[data-testid=conductor-inspector]:visible [aria-label="Back to the agents"]')
      .first()
    if (await back.count()) await back.click()
    const reply = page.locator('[data-testid=conductor-card-reply]:visible').first()
    if (await reply.count()) {
      const id = await reply
        .locator('xpath=ancestor::*[@data-testid="conductor-session"][1]')
        .getAttribute('data-chat')
      await reply.click()
      await expect(
        page.locator(`[data-testid=conductor-inspector][data-chat="${id}"]`)
      ).toBeVisible()
      await expect
        .poll(
          () =>
            page.evaluate((cid) => !!document.activeElement?.closest(`[data-desk="${cid}"]`), id),
          { timeout: 5000 }
        )
        .toBe(true)
      await theme(false)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT!, 'reply-opened-light.png') })
    }
  } finally {
    await app.close()
  }
})
