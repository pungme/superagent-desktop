import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync, copyFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The agents search stays reachable at every width (the person, 2026-12-15: "why is the search gone
 * when its narrow like this?", the wepush Conductor's 35 agents in the narrow list with no box).
 * Real data on a CLONE (COVE_PERF_DATA, cloned with cp -c): the compact column at 240–420px and the
 * narrow full list (a small window), light and dark: the magnifier opens the quick search, as ⌘K does
 * (the person, 2026-12-31); ⌘F opens the list's own box in place, focused; typing narrows the cards;
 * Esc folds it back with every card. The wide list keeps its box. Opt-in. NSEARCH_SHOTS=<dir>, NSEARCH_PROJECT (default wepush), NSEARCH_TAG,
 * COVE_APP_OUT (an old build inside app/ for "before" pictures: checks are skipped).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NSEARCH_SHOTS
const PROJECT = process.env.NSEARCH_PROJECT ?? 'wepush'
const TAG = process.env.NSEARCH_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const BEFORE = !!process.env.COVE_APP_OUT

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-n', model: 'claude-opus-5-5', tools: [] })
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and NSEARCH_SHOTS')

let findMenu: () => Promise<void> = async () => {}

async function theme(page: Page, t: string): Promise<void> {
  await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
  await page.waitForTimeout(250)
}

/**
 * The header's filter, search icon and status dot are whole: inside the list and not cut off by a box
 * around them. The filter and the icon share a line, the heading's own when `oneLine`.
 */
async function headerWhole(root: Locator, label: string, oneLine?: boolean): Promise<void> {
  const seen = await root.evaluate((el) => {
    const list = el.matches('.cd-list') ? el : el.querySelector('.cd-list')!
    const cut = (sel: string): number => {
      const e = list.querySelector(sel)
      if (!e) return -1
      const r = e.getBoundingClientRect()
      let over = 0
      for (let p = e.parentElement; p; p = p === list ? null : p.parentElement) {
        if (p !== list && getComputedStyle(p).overflowX === 'visible') continue
        const b = p.getBoundingClientRect()
        const left = b.left + p.clientLeft
        over = Math.max(over, left - r.left, r.right - (left + p.clientWidth))
      }
      return over
    }
    const mid = (sel: string): number => {
      const r = list.querySelector(sel)!.getBoundingClientRect()
      return r.top + r.height / 2
    }
    return {
      filter: cut('.af-menu-face'),
      icon: cut('.cd-search-open'),
      dot: cut('.mac-status > i'),
      apart: Math.abs(mid('.af-menu-face') - mid('.cd-search-open')),
      under: mid('.cd-search-open') - mid('.cd-h2')
    }
  })
  for (const part of ['filter', 'icon', 'dot'] as const) {
    expect(seen[part], `${part} drawn at ${label}`).toBeGreaterThanOrEqual(0)
    expect(seen[part], `${part} cut off at ${label}`).toBeLessThanOrEqual(0.5)
  }
  expect(seen.apart, `filter and icon on one line at ${label}`).toBeLessThan(4)
  if (oneLine) expect(seen.under, `no extra line at ${label}`).toBeLessThan(4)
}

/** The icon in `root` opens the quick search; ⌘F the list's own box: type a word, Esc it away; checks the cards narrow and come back. */
async function trySearch(page: Page, root: Locator, word: string, label: string): Promise<void> {
  const cards = root.locator('.cr-card, .cr-compact')
  const all = await cards.count()
  const icon = root.getByTestId('agents-search-open')
  await expect(icon, `search icon at ${label}`).toBeVisible()
  const ib = (await icon.boundingBox())!
  const rb = (await root.boundingBox())!
  expect(ib.x + ib.width, `icon inside the list at ${label}`).toBeLessThanOrEqual(rb.x + rb.width + 0.5)
  const box = root.getByTestId('agents-search')
  // The icon opens the quick search, as ⌘K does, and leaves the list as it was.
  await expect(icon).toHaveAttribute('title', 'Search (⌘K)')
  await icon.click()
  const quick = page.locator('.cmdk-input')
  await expect(quick, `quick search at ${label}`).toBeFocused()
  await expect(box).toHaveCount(0)
  await quick.press('Escape')
  await expect(quick).toHaveCount(0)
  await expect(cards).toHaveCount(all)
  // ⌘F (Edit → Find…, a menu accelerator) opens the list's own box in place.
  await findMenu()
  await expect(box).toBeVisible()
  await expect(box).toBeFocused()
  await box.pressSequentially(word)
  await page.waitForTimeout(300)
  const found = await cards.count()
  console.log('NSEARCH', label, 'cards', all, '→', found, `for "${word}"`)
  expect(found).toBeGreaterThan(0)
  expect(found).toBeLessThan(all)
  if (OUT) await root.screenshot({ path: join(OUT, `${TAG}-${label}-typed.png`) })
  await box.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(icon).toBeVisible()
  await expect(cards).toHaveCount(all)
}

test('agents search: reachable at every width of the narrow list', async () => {
  test.setTimeout(300_000)
  const copy = mkdtempSync(join(tmpdir(), 'cove-nsearch-data-'))
  for (const f of ['cove.db', 'cove.db-wal', 'cove.db-shm', 'transcripts.sqlite', 'transcripts.sqlite-wal', 'transcripts.sqlite-shm'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(copy, f)])
  // One agent of the project asks, whoever waits today: "needs you" is never empty.
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(copy, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const asker = sql(`SELECT c.id FROM chats c JOIN workspaces w ON c.conductorParentId = w.conductorChatId
    WHERE w.name = '${PROJECT.replace(/'/g, "''")}' AND c.conductorClosedAt IS NULL ORDER BY c.updatedAt DESC LIMIT 1`)
  expect(asker).not.toBe('')
  const words = 'Two headers are ready.\n\n```ask\n{"question":"Which header should the pricing page get?","options":[{"label":"The short one"},{"label":"The tall one"}]}\n```'
  sql(`UPDATE chats SET conductorState = NULL, conductorStateBy = NULL WHERE id = '${asker}';
    INSERT INTO chat_events (chatId, seq, ts, kind, data) SELECT '${asker}', COALESCE(MAX(seq), 0) + 1, ${Date.now()}, 'assistant',
    '${JSON.stringify({ kind: 'assistant', text: words })}' FROM chat_events WHERE chatId = '${asker}'`)
  const fake = mkdtempSync(join(tmpdir(), 'cove-nsearch-fake-'))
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
  findMenu = async () => {
    await app.evaluate(({ Menu, BrowserWindow }) => {
      const walk = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
        for (const it of items) {
          if (it.label === 'Find…') return it
          const sub = it.submenu ? walk(it.submenu.items) : undefined
          if (sub) return sub
        }
        return undefined
      }
      const it = walk(Menu.getApplicationMenu()!.items)!
      it.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never)
    })
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1700, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(1500)
    if (!(await page.locator('.sidebar').isVisible())) {
      await page.screenshot({ path: join(OUT!, `${TAG}-start.png`) })
      console.log('NSEARCH sidebar hidden; classes', await page.evaluate(() => document.querySelector('.app, #root > div')?.className))
    }
    // A word from a real agent's title: the first long word of an open agent.
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      const t = live.map((s) => s.title).find((x) => /[A-Za-z]{6,}/.test(x)) ?? ''
      return { n: live.length, word: (t.match(/[A-Za-z]{6,}/) ?? [''])[0] }
    }, PROJECT)
    const word = info.word
    console.log('NSEARCH agents', info.n, 'word', word)
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    mkdirSync(OUT!, { recursive: true })
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    // The wide list: the box as before.
    for (const t of ['light', 'dark']) {
      await theme(page, t)
      await panel.screenshot({ path: join(OUT!, `${TAG}-full-${t}.png`) })
    }
    await theme(page, 'light')
    if (!BEFORE) {
      // A wide list shows the box; a narrow one (the person's screenshot) the magnifier.
      if (await panel.locator('.cd-list.compact').count()) await trySearch(page, panel.locator('.cd-list'), word, 'full')
      else await expect(panel.getByTestId('agents-search')).toBeVisible()
    }

    // The narrow full list: a small window, where the agents pane turns into compact cards.
    for (const ww of [900, 1000]) {
      await app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows()[0].setSize(a, 800), ww)
      await page.waitForTimeout(800)
      const list = page.locator('.cd-list.compact:visible').first()
      if (!(await list.count())) {
        console.log('NSEARCH window', ww, 'no compact list')
        await page.screenshot({ path: join(OUT!, `${TAG}-window${ww}-whole.png`) })
        continue
      }
      for (const t of ['light', 'dark']) {
        await theme(page, t)
        await list.screenshot({ path: join(OUT!, `${TAG}-window${ww}-${t}.png`) })
      }
      await theme(page, 'light')
      if (!BEFORE) await trySearch(page, list, word, `window${ww}`)
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1700, 1000))
    await page.waitForTimeout(800)

    // The compact column beside a page, 240–420px.
    // Other projects' columns stay mounted, hidden.
    const compact = page.locator('[data-testid="conductor-compact"]:visible')
    // The person's Conductor may already have its page open (then the column is up).
    if (!(await compact.isVisible())) await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    // 300 is the column's own width (COMPACT_DEFAULT).
    for (const w of [240, 260, 300, 322, 360, 420]) {
      await compact.evaluate((el, px) => {
        const e = el as HTMLElement
        e.style.width = `${px}px`
        e.style.minWidth = `${px}px`
        e.style.flex = 'none'
        e.classList.toggle('slim', px < 260)
      }, w)
      await page.waitForTimeout(400)
      for (const t of ['light', 'dark']) {
        await theme(page, t)
        await compact.screenshot({ path: join(OUT!, `${TAG}-col${w}-${t}.png`) })
      }
      await theme(page, 'light')
      if (BEFORE) continue
      await headerWhole(compact, `col${w}`, w >= 360)
      // Every filter's name, the longest too.
      const menu = compact.getByTestId('conductor-filter-menu')
      for (const f of ['needs', 'working', 'waiting', 'later', 'ready', 'done', 'stopped', 'closed']) {
        await menu.selectOption(f)
        await expect(menu).toHaveValue(f)
        await headerWhole(compact, `col${w} ${f}`)
        if (f !== 'needs') continue
        // The question and its Decide stand inside the card, in line with its text.
        const rooms = await compact.locator('.cr-decide:visible').evaluateAll((els) =>
          els.map((el) => {
            const [r, c] = [el, el.closest('.cr')!].map((x) => x.getBoundingClientRect())
            return Math.min(r.left - c.left, c.right - r.right, c.bottom - r.bottom)
          })
        )
        expect(rooms.length).toBeGreaterThan(0)
        expect(Math.min(...rooms), `room around Decide at col${w}`).toBeGreaterThanOrEqual(6)
        for (const t of ['light', 'dark']) {
          await theme(page, t)
          await compact.screenshot({ path: join(OUT!, `${TAG}-col${w}-needs-${t}.png`) })
        }
        await theme(page, 'light')
      }
      await menu.selectOption('active')
      await page.waitForTimeout(300)
      await trySearch(page, compact, word, `col${w}`)
      // The open box, as the person sees it, light and dark.
      await findMenu()
      await expect(compact.getByTestId('agents-search')).toBeFocused()
      for (const t of ['light', 'dark']) {
        await theme(page, t)
        await compact.screenshot({ path: join(OUT!, `${TAG}-col${w}-open-${t}.png`) })
      }
      await theme(page, 'light')
      await compact.getByTestId('agents-search').press('Escape')
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(copy, { recursive: true, force: true })
  }
})
