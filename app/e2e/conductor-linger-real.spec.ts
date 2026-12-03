import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/** The linger and glide of a card changing section, on a clone of the real stores (COVE_PERF_DATA, LINGER_SHOTS, LINGER_LABEL). Opt-in. */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LINGER_SHOTS
const LABEL = process.env.LINGER_LABEL ?? 'after'
const BEFORE = !!process.env.LINGER_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = 'superagent'
const T = { ask: 168, text: 167, wrong: 174, done: 172, perm: 170 }

const ASK = [
  'The ask-block renderer is in and the relay carries the request.',
  '',
  '```ask',
  JSON.stringify({
    question: 'Run the iPhone capture pass on all 17 screens now?',
    next: 'After you choose, it runs the capture pass and posts the screenshots here.',
    multiple: false,
    options: [
      { label: 'Yes, run it', hint: 'About 4 minutes' },
      { label: 'Only the 5 changed screens' }
    ]
  }),
  '```'
].join('\n')
const TEXT = 'The review notes are in.\n\nShall I start fixing the three findings now?'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] })
process.stdin.on('data', () => {
  out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Working on it.' }] } })
  setInterval(() => {}, 1000)
})
`


test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LINGER_SHOTS')

test('real data: an answered card lingers, then glides to Working and flashes', async () => {
  test.setTimeout(300_000)
  mkdirSync(OUT!, { recursive: true })
  const fake = mkdtempSync(join(tmpdir(), 'cove-lg-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-lg-home-'))
  const data = mkdtempSync(join(tmpdir(), 'cove-lg-data-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const db = join(data, 'cove.db')
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()
  const wsId = sql(`SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`)
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${wsId}'`)
  const idOf = (n: number): string =>
    sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' AND ticketNumber = ${n}`)
  const asks = [12, 14].map((o) => sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' ORDER BY ticketNumber DESC LIMIT 1 OFFSET ${o}`))
  const ask0 = sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' ORDER BY ticketNumber DESC LIMIT 1 OFFSET 12`)
  void idOf
  let ask = asks[0]
  void ask0
  const say = (chat: string, text: string): void => {
    const seq = Number(sql(`SELECT IFNULL(MAX(seq),0)+1 FROM chat_events WHERE chatId='${chat}'`))
    const d = JSON.stringify({ kind: 'assistant', text }).replace(/'/g, "''")
    sql(`INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES('${chat}',${seq},${Date.now()},'assistant','${d}')`)
  }
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId = '${main}'`)
  for (const a of asks) say(a, ASK)
  // A long title, to see the tag never covers it (the clone only).
  for (const a of asks) sql(`UPDATE chats SET title = 'Sunday panel: Teresa Klamert replaces the jury host in every printed piece and the website' WHERE id = '${a}'`)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = (id: string): Locator => panel.locator(`[data-testid=conductor-session][data-chat="${id}"]`)
    await expect(card(asks[0])).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1500)
    const n = await panel.locator('[data-testid=conductor-session]').count()
    console.log('AGENTS', n)
    const theme = (t: string): Promise<void> =>
      page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
    const sec = (id: string): Promise<string | null> =>
      card(id).evaluate((el) => {
        // The section a card is listed in: the nearest label above it in the tree.
        let e: Element | null = el.previousElementSibling
        while (e && !(e as HTMLElement).dataset.motion) e = e.previousElementSibling
        return e ? (e as HTMLElement).dataset.motion! : null
      })
    const shoot = async (name: string, tag: string): Promise<void> => {
      await panel.screenshot({ path: join(OUT!, `${LABEL}-${name}-${tag}.png`) })
    }
    const log: string[] = []
    for (const tag of ['light', 'dark']) {
      await theme(tag)
      await page.waitForTimeout(300)
      ask = asks[tag === 'dark' ? 1 : 0]
      await expect(card(ask)).toHaveAttribute('data-state', 'needs-you', { timeout: 20_000 })
      await card(ask).scrollIntoViewIfNeeded()
      await shoot('0-before', tag)
      const before = await sec(ask)
      const t0 = Date.now()
      await card(ask).getByRole('button', { name: /Yes, run it/ }).click()
      const trail: string[] = []
      for (const at of [120, 500, 900, 1250, 1500, 2300, 3400]) {
        const wait = t0 + at - Date.now()
        if (wait > 0) await page.waitForTimeout(wait)
        const info = await card(ask).evaluate((el) => ({
          state: (el as HTMLElement).dataset.state,
          lingering: el.classList.contains('lingering'),
          arrived: el.classList.contains('arrived'),
          tag: el.querySelector('.cr-linger-pill')?.textContent ?? null,
          vis: (() => { const p = el.querySelector('.cr-linger-pill') as HTMLElement | null; if (!p) return null; const r = p.getBoundingClientRect(); const c = getComputedStyle(p); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} op=${c.opacity} disp=${c.display} vis=${c.visibility} hit=${top === p ? 'self' : (top as HTMLElement | null)?.className}` })(),
          overlap: (() => { const t = el.querySelector('.cr-title') as HTMLElement | null; const p = el.querySelector('.cr-linger-pill') as HTMLElement | null; return t && p ? Math.round(t.getBoundingClientRect().right - p.getBoundingClientRect().left) : null })(),
          anims: el.getAnimations().filter((a) => a.id === 'card-motion').length,
          top: Math.round(el.getBoundingClientRect().top)
        }))
        trail.push(`${Date.now() - t0}ms ${JSON.stringify(info)} section=${await sec(ask)}`)
        await shoot(`${at}`, tag)
        if (at === 120) {
          // the real state changed at once; only the place is held
          expect(info.state).not.toBe('needs-you')
          expect(info.lingering).toBe(true)
          expect(info.tag).toMatch(/→/)
          expect(info.overlap, 'the title ends before the tag').toBeLessThanOrEqual(0)
          expect(await sec(ask)).toBe(before)
        }
        if (at === 2300) expect(info.lingering).toBe(false)
      }
      expect(await sec(ask)).not.toBe(before)
      log.push(tag + ':\n' + trail.join('\n'))
    }
    console.log(log.join('\n'))

    // Several at once: three Waiting/Working agents marked Done together.
    await theme('light')
    const some = await panel.locator('[data-testid=conductor-session]').evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).dataset.state === 'waiting' && (e as HTMLElement).dataset.status !== 'closed').slice(0, 3).map((e) => (e as HTMLElement).dataset.chat!)
    )
    console.log('MOVE TOGETHER', some.length)
    await panel.evaluate((el) => (el.closest('.cd-list') ?? el).scrollTo?.(0, 0))
    const t1 = Date.now()
    await page.evaluate(async ({ ws, ids }) => { for (const id of ids) await window.cove.conductorMark(ws, id, 'done') }, { ws: wsId, ids: some })
    await page.waitForTimeout(300)
    console.log('STATES', JSON.stringify(await Promise.all(some.map((id) => card(id).getAttribute('data-state')))))
    const during = await panel.locator('.cr.lingering').count()
    await shoot('multi-during', 'light')
    await page.waitForTimeout(1500)
    const after = await panel.locator('.cr.lingering').count()
    await shoot('multi-after', 'light')
    console.log('MULTI lingering during', during, 'after', after, 'ms', Date.now() - t1)
    expect(during).toBe(some.length)
    expect(after).toBe(0)

    // The compact column beside the browser: same behaviour.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 10_000 })
    const waitingNow = await compact.locator('[data-testid=conductor-session][data-state=waiting]').first().getAttribute('data-chat')
    if (waitingNow) {
      await page.evaluate(async ({ ws, id }) => { await window.cove.conductorMark(ws, id, 'done') }, { ws: wsId, id: waitingNow })
      await page.waitForTimeout(300)
      expect(await compact.locator('.cr.lingering').count()).toBe(1)
      await compact.screenshot({ path: join(OUT!, `${LABEL}-compact-during-light.png`) })
      await page.waitForTimeout(1600)
      expect(await compact.locator('.cr.lingering').count()).toBe(0)
    }
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [fake, home, data]) rmSync(d, { recursive: true, force: true })
  }
})
