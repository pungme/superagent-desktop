import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The pictures an agent made, on its card: their own strip row under the summary on an open card
 * (as many as fit, newest first, "+N"), none in the meta line and none on a slim row or in the
 * compact column. On a COPY of the real stores (COVE_PERF_DATA; cloned here). Picks agents with 1,
 * about 3 and 8+ pictures in PICS_PROJECT (default: the project with the most pictures), sets the
 * 8+ one running (stand-in `claude`) and opens the other two. PICS_SHOTS=<folder> saves crops,
 * light and dark, at a wide, normal and narrow column; COVE_APP_OUT runs another build (the
 * "before" pictures; PICS_CHECK=0 only draws them).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PICS_SHOTS
const PROJECT = process.env.PICS_PROJECT
const CHECK = process.env.PICS_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-p', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and PICS_SHOTS')

test('real data: an open card shows its pictures in a strip row of their own', async () => {
  test.setTimeout(420_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-pics-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-pics-fake-'))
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
      await page.waitForTimeout(900)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })

    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      const all = tree.flatMap((g) => g.workspaces)
      let best: {
        name: string
        total: number
        live: { chatId: string; title: string; n: number }[]
      } | null = null
      for (const w of all) {
        if (want && w.name !== want) continue
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        const live = st.sessions
          .filter((s) => s.status !== 'closed')
          .map((s) => ({ chatId: s.chatId, title: s.title, n: s.images?.length ?? 0 }))
        const total = live.reduce((a, s) => a + s.n, 0)
        if (!best || total > best.total) best = { name: w.name, total, live }
      }
      if (!best) return null
      const byN = (f: (n: number) => boolean): (typeof best.live)[number] | undefined =>
        best!.live.find((s) => f(s.n))
      const many = byN((n) => n >= 8)
      const three = byN((n) => n === 3) ?? byN((n) => n >= 2 && n <= 5 && n !== 1)
      const one = byN((n) => n === 1)
      return { project: best.name, agents: best.live.length, total: best.total, many, three, one }
    }, PROJECT)
    console.log('PICS pick', JSON.stringify(pick))
    expect(pick?.many).toBeTruthy()
    const picked = [pick!.many!, pick!.three, pick!.one].filter(Boolean) as {
      chatId: string
      title: string
      n: number
    }[]

    // The 8+ one runs: a hero card. The others are opened with their chevron.
    await page.evaluate(
      ([id]) => void window.cove.conductorSend(id, 'Carry on, please.'),
      [pick!.many!.chatId]
    )
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: pick!.project }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const compact = page.getByTestId('conductor-compact')
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const card = (id: string): ReturnType<typeof page.locator> =>
      page.locator(`[data-testid=conductor-session][data-chat="${id}"]:visible`).last()
    await expect(card(pick!.many!.chatId)).toHaveClass(/hero/, { timeout: 30_000 })
    await page.mouse.move(5, 5)

    // Slim rows with pictures show none (checked before anything is opened).
    if (CHECK) {
      const slimThumbs = await panel.locator('.cr.slim .at-thumb').count()
      console.log('PICS slim thumbs', slimThumbs)
      expect(slimThumbs).toBe(0)
    }
    const heights: Record<string, number[]> = {}
    for (const a of picked.slice(1)) {
      const c = card(a.chatId)
      await c.scrollIntoViewIfNeeded()
      await c.getByRole('button', { name: 'Show details' }).first().click()
      await page.waitForTimeout(60)
      // The strip's row is there at full height from the first frame, before any picture loaded.
      heights[a.chatId] = [
        await c.evaluate(
          (el) => el.querySelector('.cr-pics .at-strip')?.getBoundingClientRect().height ?? 0
        ),
        await c.evaluate((el) => el.querySelectorAll('.cr-pics .at-thumb img').length)
      ]
    }
    await page.mouse.move(5, 5)
    await page.waitForTimeout(2500)

    const facts = async (id: string): Promise<Record<string, unknown>> =>
      card(id).evaluate((el) => {
        const r = el.getBoundingClientRect()
        const strip = el.querySelector('.cr-pics .at-strip')
        const tiles = [...el.querySelectorAll('.cr-pics .at-thumb, .cr-pics .at-more')].map((t) => {
          const b = t.getBoundingClientRect()
          return {
            w: Math.round(b.width),
            h: Math.round(b.height),
            top: Math.round(b.top),
            right: b.right
          }
        })
        return {
          compact: !!el.closest('.cd-tree.compact'),
          height: Math.round(r.height),
          stripH: strip ? Math.round(strip.getBoundingClientRect().height) : 0,
          thumbs: el.querySelectorAll('.cr-pics .at-thumb').length,
          loaded: el.querySelectorAll('.cr-pics .at-thumb img').length,
          more: el.querySelector('.cr-pics .at-more')?.textContent ?? '',
          inMeta: el.querySelectorAll('.cr-when .at-thumb, .cr-row2 .at-thumb').length,
          sizes: [...new Set(tiles.map((t) => `${t.w}x${t.h}`))],
          rows: [...new Set(tiles.map((t) => t.top))].length,
          outside: tiles.filter((t) => t.right > r.right - 4).length
        }
      })

    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.mouse.move(5, 5)
        for (const a of picked) {
          const c = card(a.chatId)
          await c.scrollIntoViewIfNeeded()
          await page.waitForTimeout(300)
          const b = (await c.boundingBox())!
          await page.screenshot({
            path: join(OUT!, `${name}-${a.n}pics-${dark ? 'dark' : 'light'}.png`),
            clip: {
              x: Math.max(0, b.x - 14),
              y: Math.max(0, b.y - 10),
              width: b.width + 28,
              height: b.height + 20
            }
          })
        }
        await panel.screenshot({ path: join(OUT!, `${name}-panel-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    for (const [w, name] of [
      [1800, 'wide'],
      [1440, 'normal'],
      [1180, 'narrow'],
      [1040, 'slim-column']
    ] as const) {
      await size(w, 900)
      await shoot(name)
      const tiles = new Set<string>()
      for (const a of picked) {
        const f = await facts(a.chatId)
        console.log('PICS', name, a.n, a.title.slice(0, 40), JSON.stringify(f))
        if (!CHECK) continue
        expect(f.inMeta).toBe(0)
        // Too small a window shows the compact cards (agentsSlim): no strip there.
        if (f.compact) {
          expect(f.thumbs).toBe(0)
          continue
        }
        for (const x of f.sizes as string[]) tiles.add(x)
        expect(f.stripH).toBe(62)
        expect(f.rows).toBe(1)
        expect((f.sizes as string[]).length).toBe(1)
        expect(f.outside).toBe(0)
      }
      // One tile size for every card of the column, whatever its picture count.
      if (CHECK) expect(tiles.size).toBeLessThanOrEqual(1)
    }
    if (CHECK) {
      await size(1440, 900)
      for (const a of picked.slice(1)) {
        console.log(
          'PICS strip at open',
          a.n,
          'height',
          heights[a.chatId][0],
          'loaded',
          heights[a.chatId][1]
        )
        expect(heights[a.chatId][0]).toBe(62)
      }
      // A click opens the viewer at that picture and the arrows go through all of them.
      const m = card(pick!.many!.chatId)
      await m.getByTestId('agent-thumb').nth(1).click()
      const lb = page.getByTestId('lightbox')
      await expect(lb).toBeVisible()
      await expect(lb.getByTestId('lightbox-count')).toHaveText(/^2 \/ \d+$/)
      await page.keyboard.press('ArrowRight')
      await expect(lb.getByTestId('lightbox-count')).toHaveText(/^3 \/ \d+$/)
      await page.screenshot({ path: join(OUT!, 'viewer.png') })
      await page.keyboard.press('Escape')
      await expect(lb).toHaveCount(0)
      // "+N" opens the first hidden one.
      const more = m.getByTestId('agent-thumbs-more')
      if (await more.count()) {
        const shown = await m.getByTestId('agent-thumb').count()
        await more.click()
        await expect(lb.getByTestId('lightbox-count')).toHaveText(
          new RegExp(`^${shown + 1} / \\d+$`)
        )
        await page.keyboard.press('Escape')
      }
    }
    // The compact column beside the browser: no strips.
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(600)
    if (CHECK) expect(await compact.locator('.at-thumb').count()).toBe(0)
    await compact.screenshot({ path: join(OUT!, 'compact-light.png') })
  } finally {
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
