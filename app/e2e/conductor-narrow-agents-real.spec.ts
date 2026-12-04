import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync, copyFileSync, cpSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The narrow agents column stays readable (the person, 2026-12-04: "this width make 0 sense": the
 * title was cut to "Re…" by the id pill, icon, progress pill and badges on one row). Real data on
 * a CLONE of the stores (COVE_PERF_DATA is cloned with cp -c, never written): every card at column
 * widths 220–420, light and dark; a long title keeps readable room, nothing overflows sideways.
 * Opt-in. NARROWAG_SHOTS=<dir>, NARROWAG_PROJECT (default wepush), NARROWAG_TAG (file prefix),
 * COVE_APP_OUT (an old build inside app/ for the "before" pictures: checks are skipped).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.NARROWAG_SHOTS
const PROJECT = process.env.NARROWAG_PROJECT ?? 'wepush'
const TAG = process.env.NARROWAG_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const BEFORE = !!process.env.COVE_APP_OUT

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-n', model: 'claude-opus-5-5', tools: [] })
process.stdin.on('data', () => {
  out({ type: 'assistant', session_id: 's-n', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'Working on it, reading the card code.' }] } })
})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and NARROWAG_SHOTS')

test('narrow agents column: the title keeps its own line', async () => {
  test.setTimeout(300_000)
  const copy = mkdtempSync(join(tmpdir(), 'cove-narrowag-data-'))
  for (const f of ['cove.db', 'cove.db-wal', 'cove.db-shm', 'transcripts.sqlite', 'transcripts.sqlite-wal', 'transcripts.sqlite-shm'])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(copy, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-narrowag-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: copy,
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1700, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      return { quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId), n: live.length }
    }, PROJECT)
    console.log('NARROWAG agents', info.n)
    // One agent really runs (a stand-in claude that never finishes).
    if (info.quiet[0]) await page.evaluate(([id]) => void window.cove.conductorSend(id, 'Keep going.'), [info.quiet[0]])
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    mkdirSync(OUT!, { recursive: true })
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const compact = page.getByTestId('conductor-compact')
    await expect(compact).toBeVisible({ timeout: 15_000 })
    const theme = (t: string): Promise<void> =>
      page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
    // The real floor, dragged there by hand (the column's own JS decides "slim" from it).
    const hb = await page.locator('.cd-compact-handle').boundingBox()
    if (hb) {
      await page.mouse.move(hb.x + 4, hb.y + 200)
      await page.mouse.down()
      await page.mouse.move(hb.x + 600, hb.y + 200, { steps: 8 })
      await page.mouse.up()
      await page.waitForTimeout(400)
      console.log('NARROWAG real floor width', Math.round((await compact.boundingBox())!.width), await compact.getAttribute('class'))
      for (const t of ['light', 'dark']) {
        await theme(t)
        await page.waitForTimeout(250)
        await compact.screenshot({ path: join(OUT!, `${TAG}-floor-${t}.png`) })
      }
      await theme('light')
      await compact.screenshot({ path: join(OUT!, `${TAG}-floor-light.png`) })
    }
    for (const w of [220, 240, 260, 300, 360, 420]) {
      await compact.evaluate((el, px) => {
        const e = el as HTMLElement
        e.style.width = `${px}px`
        e.style.minWidth = `${px}px`
        e.style.flex = 'none'
        // What the column's own JS does under COMPACT_MIN (260).
        e.classList.toggle('slim', px < 260)
      }, w)
      await page.waitForTimeout(400)
      for (const t of ['light', 'dark']) {
        await theme(t)
        await page.waitForTimeout(250)
        await compact.screenshot({ path: join(OUT!, `${TAG}-${w}-${t}.png`) })
        if (w === 260 || w === 220) {
          for (const [k, frac] of [['mid', 0.5], ['end', 1]] as const) {
            await compact.evaluate((root, f) => {
              const l = root.querySelector('.cd-list.compact') as HTMLElement
              l.scrollTop = (l.scrollHeight - l.clientHeight) * f
            }, frac)
            await page.waitForTimeout(250)
            await compact.screenshot({ path: join(OUT!, `${TAG}-${w}-${t}-${k}.png`) })
          }
          await compact.evaluate((root) => ((root.querySelector('.cd-list.compact') as HTMLElement).scrollTop = 0))
        }
      }
      if (BEFORE) continue
      const m = await compact.evaluate((root) => {
        const list = root.querySelector('.cd-list.compact') as HTMLElement
        const rootR = root.getBoundingClientRect()
        const cards = [...root.querySelectorAll('.cr-compact')] as HTMLElement[]
        const rows = cards.map((c) => {
          const title = c.querySelector('.cr-title') as HTMLElement
          const cr = c.getBoundingClientRect()
          const tr = title.getBoundingClientRect()
          // The wire's dot sits on the card's edge on purpose; words of an ellipsised line are
          // clipped by it.
          const over = [...c.querySelectorAll('.cr-open *')]
            .filter((e) => !e.matches('.cr-dot') && !e.closest('.cr-line'))
            .filter((e) => {
              const r = e.getBoundingClientRect()
              return r.width > 0 && (r.right > cr.right + 0.5 || r.left < cr.left - 0.5)
            })
            .map((e) => `${e.tagName}.${String((e as HTMLElement).className).slice(0, 30)}`)
            .join(' ')
          return { w: Math.round(tr.width), text: title.textContent ?? '', over, h: Math.round(tr.height) }
        })
        return { sideways: list.scrollWidth - list.clientWidth, rootW: rootR.width, rows }
      })
      console.log('NARROWAG', w, 'cards', m.rows.length, 'minTitle', Math.min(...m.rows.map((r) => r.w)))
      expect(m.sideways).toBeLessThanOrEqual(0)
      for (const r of m.rows) {
        expect(r.over, `"${r.text}" overflows its card at ${w}`).toBe('')
        // A title of 12+ characters shows at least ~12 of them: its box is wide enough for that.
        if (r.text.length >= 24) expect(r.w, `"${r.text}" squeezed to ${r.w}px at ${w}`).toBeGreaterThanOrEqual(Math.max(85, w - 140))
      }
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(copy, { recursive: true, force: true })
  }
})
