import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The Conductor's number (#205) on every one-line agent row, on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding
 * copies of cove.db and transcripts.sqlite; cloned again here, so the folder itself is never
 * written). Three agents are set running by a stand-in `claude`. Every slim row (the full list) and
 * every compact card (beside the browser, and the narrow column) must show its whole number right
 * after its title, on one line, the status words at the row's right edge. NUMBER_SHOTS=<folder>
 * saves the list (wide and narrow), the compact column (normal and narrow), light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NUMBER_SHOTS
const PROJECT = process.env.NUMBER_PROJECT ?? 'wepush'
/** NUMBER_BEFORE=1 (with COVE_APP_OUT for an old build): pictures only, no checks. */
const BEFORE = !!process.env.NUMBER_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and NUMBER_SHOTS')

test('real data: every one-line agent row shows its #number', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-num-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-num-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    'UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL'
  ])
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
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
    const shots = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return { live: live.length, quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId) }
    }, PROJECT)
    console.log('NUMBER agents', JSON.stringify({ live: info.live }))
    expect(info.live).toBeGreaterThanOrEqual(17)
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
    await page.waitForTimeout(4000)
    await page.mouse.move(5, 5)
    await page.waitForTimeout(600)

    // Per one-line row: its number whole and on row 1, the title the only thing that is cut,
    // and the status words ending at the same right edge on every row.
    const measure = (sel: string): Promise<{
      rows: number
      missing: string[]
      clipped: string[]
      wrapped: string[]
      pillRight: number[]
      pillCut: string[]
      titleW: number[]
      heights: number[]
    }> =>
      page.evaluate((sel) => {
        const cards = [...document.querySelectorAll(sel)].filter(
          (c) => (c as HTMLElement).offsetParent && c.getBoundingClientRect().height > 0
        ) as HTMLElement[]
        const out = { pillCut: [] as string[], rows: cards.length, missing: [] as string[], clipped: [] as string[], wrapped: [] as string[], pillRight: [] as number[], titleW: [] as number[], heights: [] as number[] }
        for (const c of cards) {
          // The old build has no .cr-title-t: its .cr-title is the words.
          const title = (c.querySelector('.cr-title-t') ?? c.querySelector('.cr-title')) as HTMLElement
          const num = c.querySelector('.cr-tnum') as HTMLElement | null
          const top = c.querySelector('.cr-top') as HTMLElement
          const name = title?.textContent ?? '?'
          out.heights.push(Math.round(c.getBoundingClientRect().height))
          // Only a title that is cut counts: a short one ("analytics") is narrow on its own.
          if (title.scrollWidth > title.clientWidth + 1) out.titleW.push(Math.round(title.getBoundingClientRect().width))
          if (!num || !num.offsetParent) { out.missing.push(name); continue }
          const nr = num.getBoundingClientRect()
          const tr = top.getBoundingClientRect()
          if (num.scrollWidth > num.clientWidth + 1 || nr.right > tr.right + 0.5) out.clipped.push(name)
          if (Math.abs(nr.top + nr.height / 2 - (title.getBoundingClientRect().top + title.getBoundingClientRect().height / 2)) > 3) out.wrapped.push(name)
          const pill = top.querySelector('.cr-pill') as HTMLElement | null
          if (pill && pill.offsetParent && pill.textContent?.trim()) {
            out.pillRight.push(Math.round(pill.getBoundingClientRect().right))
            // Status words cut below their cap while the title is whole: the row had room and
            // gave it away. (A long status is capped at a share of the row, as it always was.)
            const cs = getComputedStyle(pill)
            const cap = cs.maxWidth.endsWith('%') ? ((top.clientWidth - parseFloat(getComputedStyle(top).paddingLeft) - parseFloat(getComputedStyle(top).paddingRight)) * parseFloat(cs.maxWidth)) / 100 : Infinity
            if (pill.scrollWidth > pill.clientWidth + 1 && pill.getBoundingClientRect().width < cap - 2 && title.scrollWidth <= title.clientWidth + 1) {
              out.pillCut.push(`${name}: ${pill.clientWidth}/${pill.scrollWidth} flex ${cs.flex} w ${cs.width} mw ${cs.maxWidth} title ${Math.round(title.parentElement!.getBoundingClientRect().width)}`)
            }
          }
        }
        return out
      }, sel)

    for (const [w, h, name] of [
      [1440, 900, 'list-wide'],
      [1100, 800, 'list-narrow']
    ] as const) {
      await size(w, h)
      await page.mouse.move(5, 5)
      await page.waitForTimeout(500)
      const m = await measure('[data-testid=conductor-panel] .cr.slim')
      console.log(`NUMBER ${name}`, JSON.stringify(m))
      if (!BEFORE) {
        expect(m.rows).toBeGreaterThan(10)
        expect(m.missing).toEqual([])
        expect(m.clipped).toEqual([])
        expect(m.wrapped).toEqual([])
        expect(m.pillCut).toEqual([])
        expect(Math.max(...m.heights)).toBeLessThanOrEqual(36)
        // The status words end on one right edge.
        expect(Math.max(...m.pillRight) - Math.min(...m.pillRight)).toBeLessThanOrEqual(1)
        // A title keeps room to be read: never squeezed under ~6 characters.
        expect(Math.min(999, ...m.titleW)).toBeGreaterThanOrEqual(60)
      }
      await shots(name)
    }
    await size(1440, 900)

    // The compact column beside the browser, and the narrow one (no summary line there).
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    for (const [w, h, name] of [
      [1440, 900, 'compact-normal'],
      [1100, 800, 'compact-narrow']
    ] as const) {
      await size(w, h)
      await page.waitForTimeout(500)
      const m = await measure('[data-testid=conductor-compact] .cr.cr-compact')
      console.log(`NUMBER ${name}`, JSON.stringify(m))
      if (!BEFORE) {
        expect(m.rows).toBeGreaterThan(5)
        expect(m.missing).toEqual([])
        expect(m.clipped).toEqual([])
        expect(m.wrapped).toEqual([])
      }
      await shots(name)
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
