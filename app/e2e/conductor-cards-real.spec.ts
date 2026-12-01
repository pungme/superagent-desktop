import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The compact agent cards on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding
 * copies of cove.db and transcripts.sqlite; cloned again here, so the folder itself is never
 * written). One agent is set running by a stand-in `claude`. Measures every card's height and
 * that no card or opened agent has an account control; CARDS_SHOTS=<folder> saves the full list
 * (normal and narrow), the compact column beside the browser, and an opened agent, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CARDS_SHOTS
const PROJECT = process.env.CARDS_PROJECT ?? 'superagent'
/** CARDS_BEFORE=1: pictures of the old cards only, without the new checks. */
const BEFORE = !!process.env.CARDS_BEFORE

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-c', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {
  n++
  // A real task list: 2 done + 1 in progress of 4 reads 63%.
  const todos = [
    { content: 'Read the card code', status: 'completed', activeForm: 'Reading' },
    { content: 'Measure every row', status: 'completed', activeForm: 'Measuring' },
    { content: 'Draw the slim rows', status: 'in_progress', activeForm: 'Drawing' },
    { content: 'Check light and dark', status: 'pending', activeForm: 'Checking' }
  ]
  out({ type: 'assistant', session_id: 's-c', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'tool_use', id: 'tu' + n, name: 'TodoWrite', input: { todos } }] } })
  out({ type: 'user', session_id: 's-c', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tu' + n, content: 'Todos have been modified successfully' }] } })
  out({ type: 'assistant', session_id: 's-c', message: { id: 'a' + n, role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'Reading the card layout and measuring every row before changing anything.' }] } })
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CARDS_SHOTS')

test('real data: compact agent cards, no account control, light and dark', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-cards-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  // A copy-on-write clone: the app writes to its store, never to the given folder.
  const data = mkdtempSync(join(tmpdir(), 'cove-cards-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  // 25+ agents on the list: the clone's closed agents are opened again (the clone only).
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    'UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL'
  ])
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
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
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, [a, b]) => {
          BrowserWindow.getAllWindows()[0].setSize(a, b)
        },
        [w, h]
      )
      await page.waitForTimeout(700)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shots = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return {
        live: live.length,
        all: st.sessions.length,
        quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId)
      }
    }, PROJECT)
    console.log('CARDS agents', JSON.stringify(info))
    // Three agents set running (a stand-in that never finishes): with the one already working,
    // about four hero cards over a list of slim rows.
    for (const id of info.quiet.slice(0, 3))
      await page.evaluate(([c]) => void window.cove.conductorSend(c, 'Keep going.'), [id])

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toHaveCount(0, { timeout: 10_000 })
    await page.waitForTimeout(1500)

    const heights = (): Promise<{
      n: number
      hero: number[]
      slim: number[]
      other: number[]
      dotOff: number
    }> =>
      page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid=conductor-session]')].filter(
          (c) => (c as HTMLElement).offsetParent
        ) as HTMLElement[]
        const h = (c: HTMLElement): number => Math.round(c.getBoundingClientRect().height)
        // How far each dot's middle is from its row 1's middle (the wire ends in it).
        let dotOff = 0
        for (const c of cards) {
          const d = c.querySelector('.cr-dot')!.getBoundingClientRect()
          const t = c.querySelector('.cr-top')!.getBoundingClientRect()
          dotOff = Math.max(dotOff, Math.abs(d.top + d.height / 2 - (t.top + t.height / 2)))
        }
        return {
          n: cards.length,
          hero: cards.filter((c) => c.classList.contains('hero')).map(h),
          slim: cards.filter((c) => c.classList.contains('slim')).map(h),
          other: cards
            .filter((c) => !c.classList.contains('hero') && !c.classList.contains('slim'))
            .map(h),
          dotOff
        }
      })
    // Let the turns start, so the working agents show as working.
    if (!BEFORE)
      await expect
        .poll(() => page.locator('.cr.hero').count(), { timeout: 20_000 })
        .toBeGreaterThan(1)
    else await page.waitForTimeout(4000)
    await page.mouse.move(5, 5)
    await page.waitForTimeout(600)
    if (!BEFORE) {
      // Progress in one place: a hero's short bar with its number; no bottom-edge bar anywhere.
      await expect(panel.locator('.cr.hero').getByTestId('agent-progress').first()).toHaveText(
        /^\d+%$/,
        { timeout: 20_000 }
      )
      await expect(panel.locator('.cr .ap-edge')).toHaveCount(0)
      await expect(panel.locator('.cr .cr-when', { hasText: '%' })).toHaveCount(0)
    }
    // No account control anywhere on the cards.
    if (!BEFORE) await expect(page.getByTestId('agent-account-pill')).toHaveCount(0)
    for (const [w, h, name] of [
      [1440, 900, 'list-normal'],
      [1100, 800, 'list-narrow'],
      [960, 760, 'list-narrowest']
    ] as const) {
      await size(w, h)
      const m = await heights()
      console.log(`CARDS ${name}`, JSON.stringify(m))
      if (!BEFORE) {
        expect(Math.max(...m.slim)).toBeLessThanOrEqual(36)
        expect(Math.max(...m.hero)).toBeLessThanOrEqual(88)
        expect(m.dotOff).toBeLessThan(1.5)
      }
      await shots(name)
    }
    await size(1440, 900)
    if (!BEFORE) {
      // The pointer resting on a slim row shows its toolbar and the row stays one line (it used
      // to open to the full card, moving every card below the pointer; 2026-12-01).
      const slimRow = panel.locator('.cr.slim').nth(2)
      const id = await slimRow.getAttribute('data-chat')
      await slimRow.hover()
      const row = panel.locator(`.cr[data-chat="${id}"]`)
      await expect(row).toHaveClass(/\bbar-on\b/, { timeout: 3000 })
      await page.waitForTimeout(400)
      await expect(row).toHaveClass(/\bslim\b/)
      await shots('peek')
      await page.mouse.move(5, 5)
      await expect(row).not.toHaveClass(/\bbar-on\b/, { timeout: 3000 })
    }

    // The compact column beside the browser.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    if (!BEFORE) await expect(page.getByTestId('agent-account-pill')).toHaveCount(0)
    for (const [w, h, name] of [
      [1440, 900, 'compact-normal'],
      [1100, 800, 'compact-narrow']
    ] as const) {
      await size(w, h)
      await shots(name)
    }
    await size(1440, 900)
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toHaveCount(0, { timeout: 5000 })

    // An opened agent: its header has no account control either.
    await panel.locator('.cr .cr-open').first().click()
    await expect(page.getByTestId('agent-docked-chat')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(800)
    if (!BEFORE) await expect(page.getByTestId('agent-account-pill')).toHaveCount(0)
    if (!BEFORE) await expect(page.getByTestId('conductor-inspector-account')).toHaveCount(0)
    await shots('open-agent')
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
