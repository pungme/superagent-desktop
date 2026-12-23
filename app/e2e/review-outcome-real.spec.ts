import { test, expect, _electron as electron, type Locator } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A finished reviewer says what it found (2026-12-23, "What do u mean done but verdict fail"): on a clone
 * of the real stores (COVE_PERF_DATA), REVIEW_PROJECT's reviewers in the open list, the compact column at
 * three widths and the opened agent, light and dark (REVIEW_SHOTS). No card says "verdict", "Done" never
 * stands beside a failed review, and problems are never Done's green. REVIEW_DUMP writes the sessions the
 * phone gets (the iOS app's CONDUCTOR_STATES). Every agent CLI is a stand-in; every folder a scratch one.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.REVIEW_SHOTS
const PROJECT = process.env.REVIEW_PROJECT ?? 'opencrew'

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and REVIEW_SHOTS')

test('real reviewers: passed, passed with notes, problems found', async () => {
  test.setTimeout(240_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-review-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude'), join(home, '.local', 'bin')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['claude', 'codex', 'agy']) {
    const p = join(home, '.local', 'bin', f)
    writeFileSync(p, '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.314 (Claude Code)"\nexit 0\n')
    chmodSync(p, 0o755)
  }
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     delete from conductor_watches; delete from routines; delete from queued_sends;`
  ])
  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(home, '.local', 'bin', 'claude'),
      COVE_E2E_AGY_BIN: join(home, '.local', 'bin', 'agy'),
      HOME: home,
      PATH: `${join(home, '.local', 'bin')}:/usr/bin:/bin`,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const sessions = await page.evaluate(async (name) => {
      const find = async (): Promise<string | undefined> =>
        (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === name)?.id
      let id = await find()
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        if (id) break
        await window.cove.spacesSwitch(sp.id)
        id = await find()
      }
      return (await window.cove.conductorGet(id!))!.sessions.filter((s) => s.status !== 'closed')
    }, PROJECT)
    const reviewers = sessions.filter((s) => s.state === 'done' && /^review /.test(s.stateWhy ?? ''))
    for (const s of reviewers) console.log('REVIEWER', s.ticket, s.stateWhy, '|', s.sentBackTo ?? '-', '|', s.title)
    expect(reviewers.length).toBeGreaterThan(0)
    expect(sessions.filter((s) => /verdict/i.test(s.stateWhy ?? ''))).toEqual([])
    if (process.env.REVIEW_DUMP) writeFileSync(process.env.REVIEW_DUMP, JSON.stringify({ 'w-site': reviewers }))
    const failed = reviewers.find((s) => s.stateWhy === 'review found problems' && s.sentBackTo) ?? reviewers[0]

    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const both = async (name: string, el?: Locator): Promise<void> => {
      for (const t of ['light', 'dark']) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(250)
        await (el ?? page).screenshot({ path: join(OUT!, `${PROJECT}-${name}-${t}.png`) })
      }
    }
    // Every reviewer card on screen: its words, and the colour of its dot.
    const check = async (where: string): Promise<void> => {
      const cards = await page.evaluate(
        (ids) =>
          [...document.querySelectorAll('[data-testid=conductor-session]')]
            .filter((c) => (c as HTMLElement).offsetParent && ids.includes(c.getAttribute('data-chat')!))
            .map((c) => ({
              id: c.getAttribute('data-chat')!,
              text: ['.cr-top', '.cr-outcome']
                .map((q) => (c.querySelector(q) as HTMLElement | null)?.innerText ?? '')
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim(),
              // How much of the title is cut off, and whether a pill still sits beside it.
              cut: ((t) => t.scrollWidth - t.clientWidth)(c.querySelector('.cr-title') as HTMLElement),
              pill: !!c.querySelector('.cr-top [data-testid=conductor-pill]'),
              red: !!c.querySelector('.cr-dot.rv-problems')
            })),
        reviewers.map((s) => s.chatId)
      )
      console.log('CARDS', where, JSON.stringify(cards.map((c) => `${c.text} [cut ${c.cut}px]`)))
      expect(cards.length, where).toBeGreaterThan(0)
      for (const c of cards) {
        const s = reviewers.find((x) => x.chatId === c.id)!
        expect(c.text, where).not.toMatch(/verdict|\bDone\b/)
        if (where.startsWith('list')) expect(c.pill, `${where}: ${c.text}`).toBe(false)
        expect(c.red, `${where}: ${c.text}`).toBe(s.stateWhy === 'review found problems')
      }
    }
    const showFailed = (): Promise<void> =>
      page.locator(`[data-testid=conductor-session][data-chat="${failed.chatId}"]:visible`).first().scrollIntoViewIfNeeded()
    const compact = page.locator('[data-testid=conductor-compact]:visible').first()
    const browser = page.getByRole('button', { name: 'Browser', exact: true }).first()
    if (await compact.isVisible()) await browser.click()
    await expect(compact).toHaveCount(0)
    await page.waitForTimeout(1200)
    await showFailed()
    await check('list')
    await both('list')
    // Opened before the auto-close of finished agents comes round.
    await page.evaluate(
      (chatId) => window.dispatchEvent(new CustomEvent('cove:conductor-inspect', { detail: { chatId } })),
      failed.chatId
    )
    const pill = page.getByTestId('agent-status').first()
    await expect(pill).toHaveText('Reviewed · problems found', { timeout: 15_000 })
    // Red by what is drawn, not by the class: another stylesheet's green once won here.
    const [r, g] = await pill.evaluate((el) => {
      const c = document.createElement('canvas').getContext('2d')!
      c.fillStyle = getComputedStyle(el.querySelector('i')!).backgroundColor
      c.fillRect(0, 0, 1, 1)
      return [...c.getImageData(0, 0, 1, 1).data]
    })
    expect(r).toBeGreaterThan(g * 2)
    await expect(page.getByTestId('agent-header').first()).not.toContainText('Done')
    if (failed.sentBackTo)
      await expect(page.getByTestId('agent-sent-back').first()).toHaveText(`Sent back to ${failed.sentBackTo}`)
    await both('opened')
    await page.getByRole('button', { name: 'All agents' }).first().click()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 800))
    await page.waitForTimeout(600)
    await showFailed()
    await check('list narrow')
    await both('list-narrow')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1700, 1000))
    await browser.click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    for (const w of [420, 300, 220]) {
      await compact.evaluate((el, px) => {
        const e = el as HTMLElement
        Object.assign(e.style, { width: `${px}px`, minWidth: `${px}px`, flex: 'none' })
        e.classList.toggle('slim', px < 260)
      }, w)
      await page.waitForTimeout(400)
      await showFailed()
      if (w >= 260) await check(`compact ${w}`)
      await both(`compact-${w}`, compact)
    }
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', tmp])
  }
})
