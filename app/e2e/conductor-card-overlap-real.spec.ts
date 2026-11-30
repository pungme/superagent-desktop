import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * A working card whose agent has pictures and was just given a new instruction: its second row
 * holds the agent's line, the "New instruction" note, the meta and the tiny pictures, and none of
 * them may touch another at any width. On a COPY of the real stores (COVE_PERF_DATA; cloned here).
 * The agent with the most pictures is set running by a stand-in `claude`. OVERLAP_SHOTS=<folder>
 * saves crops of that card, light and dark, in the full list and the compact column;
 * COVE_APP_OUT runs another build (the "before" pictures; OVERLAP_CHECK=0 only draws them).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.OVERLAP_SHOTS
const PROJECT = process.env.OVERLAP_PROJECT ?? 'superagent'
const CHECK = process.env.OVERLAP_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-o', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and OVERLAP_SHOTS')

test('real data: a working card with pictures and a new instruction overlaps nothing', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-ovl-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-ovl-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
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
        ({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b),
        [w, h]
      )
      await page.waitForTimeout(800)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })

    const pick = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      const best = [...live].sort((a, b) => (b.images?.length ?? 0) - (a.images?.length ?? 0))[0]
      return { chatId: best.chatId, title: best.title, pics: best.images?.length ?? 0 }
    }, PROJECT)
    console.log('OVERLAP agent', JSON.stringify(pick))
    expect(pick.pics).toBeGreaterThan(2)
    await page.evaluate(
      ([id]) => void window.cove.conductorSend(id, 'Carry on, please.'),
      [pick.chatId]
    )

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()

    const card = (): ReturnType<typeof page.locator> =>
      page.locator(`[data-testid=conductor-session][data-chat="${pick.chatId}"]:visible`).last()
    await expect(card()).toBeVisible({ timeout: 30_000 })
    await expect(card().locator('.cr-new-instr')).toHaveCount(1, { timeout: 30_000 })
    await page.mouse.move(5, 5)

    // Every visible piece of the card's content, as boxes: no two may overlap.
    const overlaps = async (): Promise<string[]> =>
      card().evaluate((el) => {
        const pieces: [string, Element][] = []
        const add = (name: string, sel: string): void =>
          el.querySelectorAll(sel).forEach((e, i) => pieces.push([`${name}${i || ''}`, e]))
        add('title', '.cr-title')
        add('progress', '.ap-inline')
        add('pill', '.cr-pill')
        add('menu', '.asm-btn')
        add('actions', '.cr-actions')
        add('line', '.cr-row2 .cr-line')
        add('note', '.cr-new-instr')
        add('meta', '.cr-when .cr-m')
        add('thumb', '.at-thumb')
        add('more', '.at-more')
        const boxes = pieces
          .map(([n, e]) => [n, e.getBoundingClientRect(), getComputedStyle(e)] as const)
          .filter(([, r, s]) => r.width > 0 && r.height > 0 && s.visibility !== 'hidden')
          .filter(([, r, s]) => Number(s.opacity) > 0.05 && r.width > 1)
        const card = el.getBoundingClientRect()
        const bad: string[] = []
        for (let i = 0; i < boxes.length; i++) {
          const [n, a] = boxes[i]
          if (a.right > card.right + 0.5 || a.left < card.left - 0.5)
            bad.push(`${n} leaves the card`)
          for (let j = i + 1; j < boxes.length; j++) {
            const [m, b] = boxes[j]
            const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
            const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
            if (x > 0.5 && y > 0.5) bad.push(`${n} x ${m} (${x.toFixed(1)}x${y.toFixed(1)})`)
          }
        }
        return bad
      })
    const crop = async (path: string): Promise<void> => {
      const b = (await card().boundingBox())!
      await page.screenshot({
        path,
        clip: {
          x: Math.max(0, b.x - 14),
          y: Math.max(0, b.y - 10),
          width: b.width + 28,
          height: b.height + 20
        }
      })
    }
    const both = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(350)
        await page.mouse.move(5, 5)
        await crop(join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`))
        const bad = await overlaps()
        console.log('OVERLAP', name, dark ? 'dark' : 'light', JSON.stringify(bad))
        if (CHECK) expect(bad).toEqual([])
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    for (const [w, name] of [
      [1600, 'list-1600'],
      [1440, 'list-1440'],
      [1280, 'list-1280'],
      [1100, 'list-1100'],
      [960, 'list-960']
    ] as const) {
      await size(w, 900)
      await both(name)
    }
    // Beside the browser: the compact column, at its default and narrower.
    await size(1440, 900)
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    for (const [w, name] of [
      [1440, 'compact-1440'],
      [1100, 'compact-1100']
    ] as const) {
      await size(w, 900)
      await both(name)
    }
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
