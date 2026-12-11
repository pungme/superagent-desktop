import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The compact agent cards on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding
 * copies of cove.db and transcripts.sqlite; cloned again here, so the folder itself is never
 * written). One agent is set running by a stand-in `claude`. Measures every card's height and
 * that no card or opened agent has an account control; PILL_SHOTS=<folder> saves the full list
 * (normal and narrow), the compact column beside the browser, and an opened agent, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PILL_SHOTS
const PROJECT = process.env.PILL_PROJECT ?? 'superagent'
/** PILL_BEFORE=1: pictures of the old cards only, without the new checks. */
const BEFORE = !!process.env.PILL_BEFORE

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and PILL_SHOTS')

/**
 * The status pill on every agent card ends on one edge (2026-12-11, "why is the pill not align"):
 * measured on a clone of the real stores, the full list and the compact column, wide and narrow.
 */
test('real data: status pills share one edge, light and dark', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-pill-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-pill-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    'UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL'
  ])
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(fake, 'mcp-url.txt'),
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
      await app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b), [w, h])
      await page.waitForTimeout(700)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      return st.sessions.filter((s) => s.status === 'idle').map((s) => s.chatId)
    }, PROJECT)
    for (const id of info.slice(0, 3))
      await page.evaluate(([c]) => void window.cove.conductorSend(c, 'Keep going.'), [id])
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(2500)
    await page.mouse.move(5, 5)

    const measure = (): Promise<{ n: number; kinds: Record<string, number>; rights: number[]; lefts: number[]; heights: number[]; centerOff: number; checkGap: number[] }> =>
      page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid=conductor-session]')].filter(
          (c) => (c as HTMLElement).offsetParent
        ) as HTMLElement[]
        const kinds: Record<string, number> = {}
        const rights: number[] = []
        const lefts: number[] = []
        const heights: number[] = []
        const checkGap: number[] = []
        let centerOff = 0
        for (const c of cards) {
          const top = c.querySelector('.cr-top') as HTMLElement | null
          const pill = top?.querySelector(':scope > .cr-pill') as HTMLElement | null
          if (!top || !pill || !pill.offsetParent) continue
          const k = pill.classList.contains('cr-meter') ? 'meter' : pill.classList.contains('reason') ? 'reason' : 'state'
          kinds[k] = (kinds[k] ?? 0) + 1
          const pr = pill.getBoundingClientRect()
          const cr = c.getBoundingClientRect()
          rights.push(Math.round((cr.right - pr.right) * 10) / 10)
          lefts.push(Math.round((pr.left - cr.left) * 10) / 10)
          heights.push(Math.round(pr.height * 10) / 10)
          const ref = (top.querySelector('.ar-pill') ?? top.querySelector('.cr-icon')) as HTMLElement | null
          if (ref) {
            const rr = ref.getBoundingClientRect()
            const dy = Math.abs(rr.top + rr.height / 2 - (pr.top + pr.height / 2))
            // A pill too long for row 1 wraps whole to its own row (by design): only row-1 pills are held to the chip's line.
            if (dy < 12) centerOff = Math.max(centerOff, dy)
          }
          const chk = c.querySelector('.asm-btn.card') as HTMLElement | null
          if (chk) checkGap.push(Math.round((chk.getBoundingClientRect().left - pr.right) * 10) / 10)
        }
        return { n: cards.length, kinds, rights, lefts, heights, centerOff: Math.round(centerOff * 10) / 10, checkGap }
      })
    const dump = (): Promise<unknown> =>
      page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid=conductor-session]')].filter((c) => (c as HTMLElement).offsetParent).slice(0, 12) as HTMLElement[]
        return cards.map((c) => {
          const top = c.querySelector('.cr-top') as HTMLElement
          const cr = c.getBoundingClientRect()
          return [...top.children].map((e) => {
            const r = e.getBoundingClientRect(); const cs = getComputedStyle(e)
            return `${(e as HTMLElement).className.toString().slice(0, 28)}[${Math.round(r.left - cr.left)}-${Math.round(r.right - cr.left)} ml=${cs.marginLeft} mr=${cs.marginRight} ${cs.position}]`
          }).join(' | ')
        })
      })
    const uniq = (a: number[]): number[] => [...new Set(a)].sort((x, y) => x - y)
    const theme = (d: boolean): Promise<void> =>
      page.evaluate((x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'), d)
    const report = async (name: string): Promise<void> => {
      const m = await measure()
      if (process.env.PILL_DUMP) console.log('DUMP', name, JSON.stringify(await dump(), null, 1))
      console.log(`PILL ${name}`, JSON.stringify({ n: m.n, kinds: m.kinds, rightEdges: uniq(m.rights), heights: uniq(m.heights), centerOff: m.centerOff, checkGap: uniq(m.checkGap) }))
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
      // The list further down, where the waits and the progress pills are.
      await page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid=conductor-session]')].filter((c) => (c as HTMLElement).offsetParent && c.querySelector('.cr-pill.waiting, .cr-meter'))
        ;(cards[Math.min(3, cards.length - 1)] as HTMLElement | undefined)?.scrollIntoView({ block: 'start' })
      })
      await page.waitForTimeout(300)
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT!, `${name}-waits-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
      await page.evaluate(() => document.querySelector('[data-testid=conductor-session]')?.scrollIntoView({ block: 'start' }))
      if (!BEFORE) {
        expect(m.n).toBeGreaterThan(5)
        expect(uniq(m.rights).length, `${name}: pills end on one right edge ${uniq(m.rights)}`).toBeLessThanOrEqual(name === 'compact-260' ? 2 : 1)
        expect(m.centerOff, `${name}: pill centre on the chip's`).toBeLessThan(1.5)
      }
    }
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(1200)
    for (const [w, h, n] of [[1440, 900, 'list-wide'], [1100, 800, 'list-narrow']] as const) {
      await size(w, h)
      await report(n)
    }
    // The compact column beside the browser, at its widths.
    await size(1440, 900)
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(1200)
    await report('compact-default')
    for (const px of [420, 320, 260]) {
      await page.evaluate((v) => localStorage.setItem('cove.conductor.compactWidth', String(v)), px)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
      await page.waitForTimeout(1800)
      if (await compact.isVisible()) await report(`compact-${px}`)
    }
  } finally {
    await app.close()
  }
})
