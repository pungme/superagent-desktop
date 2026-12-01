import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A slim agent row's hover peek (HoverPeek.tsx), on a COPY of the user's real stores
 * (COVE_PERF_DATA, cloned per run with `cp -c`). One agent is kept running against a stand-in
 * claude that streams, so the list re-renders live. Real mouse moves (Playwright input).
 *
 * Checks, light and dark, at a wide and a narrow window:
 * - resting ~400 ms on a slim row shows its peek beside the row, never over it;
 * - no card in the list moves while a peek shows (every row's top, before and after);
 * - a quick sweep down the list shows no peek; moving to the next row after one is up swaps it
 *   with no frame of none; it goes ~200 ms after the pointer leaves; Esc and the wheel hide it;
 * - the arrow keys show the selected row's peek; an expanded card or a working one shows none;
 * - a click on a row still opens the agent.
 *
 * PEEK_SHOTS=<folder> for the pictures and metrics.json; PEEK_PROJECT picks the project (default:
 * the one with the most agents); PEEK_WIDTHS="1440,1000". Launched through quiet.cjs. Opt-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PEEK_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
// A window width, and "w" for a wide agents column (Main's chat at its 440px minimum).
const LAYOUTS = (process.env.PEEK_LAYOUTS ?? '1440,1440w,1000').split(',')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-peek', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {})
setInterval(() => {
  n++
  const id = 'tu' + n
  out({ type: 'assistant', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5', content: [
    { type: 'text', text: 'Checking step ' + n + ' of the hover peek on the real cards.' },
    { type: 'tool_use', id, name: 'Bash', input: { command: 'echo step ' + n, description: 'Run step ' + n } }
  ] } })
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'step ' + n }] } })
}, 700)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and PEEK_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */

type Box = { top: number; h: number; kind: string; anim: boolean }
/** Every card's top, height and kind (slim / full / hero, its state) in the list, by id. */
async function tops(panel: Locator): Promise<Record<string, Box>> {
  return panel.evaluate((root) => {
    const o: Record<string, { top: number; h: number; kind: string; anim: boolean }> = {}
    for (const c of root.querySelectorAll<HTMLElement>('[data-testid=conductor-session]')) {
      const r = c.getBoundingClientRect()
      o[c.dataset.chat!] = {
        top: Math.round(r.top * 2) / 2,
        h: Math.round(r.height * 2) / 2,
        kind: `${['slim', 'full', 'hero'].filter((k) => c.classList.contains(k)).join()}:${c.dataset.state}`,
        // A card gliding to a new place in the list (useCardMotion), not one the pointer moved.
        anim:
          c.getAnimations().some((a) => a.playState === 'running') ||
          (getComputedStyle(c).transform !== 'none' && getComputedStyle(c).transform !== '')
      }
    }
    return o
  })
}

/** Cards that moved. */
function moved(a: Record<string, Box>, b: Record<string, Box>): string[] {
  return Object.keys(a).filter((k) => b[k] != null && Math.abs(a[k].top - b[k].top) > 0.5)
}

/**
 * Moves the pointer cannot have caused: a card above it changed height or kind because its agent
 * changed (a streaming agent, a state turning), or the list's set of cards changed. What is left
 * is a move the peek caused.
 */
function unexplained(a: Record<string, Box>, b: Record<string, Box>): string[] {
  const ka = Object.keys(a).sort().join()
  const kb = Object.keys(b).sort().join()
  if (ka !== kb) return []
  // The list reordered itself (an agent's activity moved it): live data.
  const order = (x: Record<string, Box>): string =>
    Object.keys(x)
      .sort((m, n) => x[m].top - x[n].top)
      .join()
  if (order(a) !== order(b)) return []
  return moved(a, b).filter(
    (k) =>
      !a[k].anim &&
      !b[k].anim &&
      !Object.keys(a).some(
        (o) => a[o].top < a[k].top && (a[o].h !== b[o].h || a[o].kind !== b[o].kind)
      )
  )
}

/** Records per frame which peek shows (data-chat) until stopped. */
async function startFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    w.__pk = { on: true, frames: [] as (string | null)[] }
    const tick = (): void => {
      if (!w.__pk.on) return
      const p = document.querySelector<HTMLElement>('[data-testid=agent-hover-peek].on')
      w.__pk.frames.push(p ? p.dataset.chat! : null)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
async function stopFrames(page: Page): Promise<(string | null)[]> {
  return page.evaluate(() => {
    const w = window as any
    w.__pk.on = false
    return w.__pk.frames
  })
}

async function glide(
  page: Page,
  a: [number, number],
  b: [number, number],
  pxPerSec: number
): Promise<void> {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1])
  const steps = Math.max(1, Math.round((d / pxPerSec) * 60))
  for (let i = 1; i <= steps; i++) {
    const t0 = Date.now()
    await page.mouse.move(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps)
    const left = 16 - (Date.now() - t0)
    if (left > 0) await page.waitForTimeout(left)
  }
}

const overlap = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

test('real data: a slim row shows its detail in a floating peek, nothing moves', async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-peek-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-peek-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(APP_OUT, 'main', 'quiet.cjs'))
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, any> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })

    // The project with the most open agents, unless one is named.
    const pick = await page.evaluate(async (named) => {
      const tree = await window.cove.storeTree()
      const all = tree.flatMap((g: any) => g.workspaces)
      let best: any = null
      const seen: string[] = []
      for (const w of all) {
        if (named && w.name !== named) continue
        const st = await window.cove.conductorGet(w.id).catch(() => null)
        const open = st?.sessions.filter((x: any) => x.status !== 'closed') ?? []
        const pics = open.filter((x: any) => (x.images ?? []).length > 0).length
        const asks = open.filter((x: any) => x.ask).length
        seen.push(`${w.name}:${open.length}/${st?.sessions.length ?? 0}`)
        if (!best || (st?.sessions.length ?? 0) > best.all)
          best = {
            id: w.id,
            name: w.name,
            open: open.length,
            all: st?.sessions.length ?? 0,
            pics,
            asks
          }
      }
      return { ...best, seen: seen.join(' ') }
    }, process.env.PEEK_PROJECT ?? '')
    console.log('PROJECT', JSON.stringify(pick))
    report.project = pick
    // The busiest real project has fewer open agents than a busy day: reopen closed ones (in the
    // copy) until at least PEEK_MIN (22) are open, so the list is long.
    const want = Number(process.env.PEEK_MIN ?? 22)
    report.reopened = await page.evaluate(
      async ({ wsId, want }) => {
        const st = await window.cove.conductorGet(wsId)
        let open = st.sessions.filter((x: any) => x.status !== 'closed').length
        let n = 0
        for (const s of st.sessions) {
          if (open >= want) break
          if (s.status !== 'closed') continue
          await window.cove.conductorReopen(wsId, s.chatId)
          open++
          n++
        }
        return n
      },
      { wsId: pick.id, want }
    )
    const openNow = await page.evaluate(async (wsId) => {
      const st = await window.cove.conductorGet(wsId)
      return st.sessions.filter((x: any) => x.status !== 'closed').length
    }, pick.id)
    report.open = openNow
    console.log('OPEN', openNow, 'reopened', report.reopened)
    expect(openNow).toBeGreaterThanOrEqual(Math.min(want, pick.all))

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: pick.name }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    const cards = panel.locator('[data-testid=conductor-session]')
    await expect(cards.first()).toBeVisible({ timeout: 60_000 })

    // One agent runs and streams.
    const running = await page.evaluate(async (wsId) => {
      const st = await window.cove.conductorGet(wsId)
      const s = st?.sessions.find(
        (x: any) => x.status !== 'closed' && x.state !== 'needs-you' && !x.ask
      )
      if (!s) return null
      const r = await window.cove.conductorSend(s.chatId, 'Carry on, please.')
      return r.ok ? s.chatId : null
    }, pick.id)
    if (running)
      await expect(panel.locator(`[data-chat="${running}"].hero`)).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(2000)
    report.cards = await cards.count()
    report.running = running

    const peek = page.locator('[data-testid=agent-hover-peek].on')
    const away = async (): Promise<void> => {
      await page.mouse.move(5, 450)
      await page.waitForTimeout(500)
    }

    let wideNow = false
    for (const layout of LAYOUTS) {
      const width = parseInt(layout, 10)
      const wide = layout.endsWith('w')
      if (wide !== wideNow) {
        // The chat's width is read when the desk mounts: set it, reload, open the project again.
        await page.evaluate((w) => {
          if (w) localStorage.setItem('cove.conductor.chatWidth', '440')
          else localStorage.removeItem('cove.conductor.chatWidth')
        }, wide)
        await page.reload()
        await page.waitForSelector('.sidebar', { timeout: 60_000 })
        await page
          .getByTestId('sidebar-conductor-row')
          .filter({ hasText: pick.name })
          .first()
          .locator('.sidebar-conductor-name')
          .click()
        await expect(cards.first()).toBeVisible({ timeout: 60_000 })
        wideNow = wide
      }
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900),
        width
      )
      await page.waitForTimeout(800)
      for (const theme of ['light', 'dark'] as const) {
        const tag = `${layout}-${theme}`
        const r: Record<string, any> = {}
        report[tag] = r
        await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), theme)
        await away()
        const list = panel.locator('.cd-list').first()
        await list.evaluate((e) => (e.scrollTop = 0))
        await page.waitForTimeout(300)
        r.listWidth = Math.round((await list.boundingBox())!.width)

        // Slim rows worth showing: with pictures, with a question, then the first ones.
        const slimIds: string[] = await panel.evaluate((root) =>
          Array.from(
            root.querySelectorAll<HTMLElement>('[data-testid=conductor-session].slim')
          ).map((c) => c.dataset.chat!)
        )
        r.slimRows = slimIds.length
        expect(slimIds.length).toBeGreaterThan(3)
        const info = await page.evaluate(
          async ({ wsId, ids }) => {
            const st = await window.cove.conductorGet(wsId)
            return ids.map((id: string) => {
              const s = st.sessions.find((x: any) => x.chatId === id)
              return {
                id,
                pics: (s?.images ?? []).length,
                ask: !!s?.ask,
                run: (s?.running ?? []).length,
                len: (s?.summary ?? '').length
              }
            })
          },
          { wsId: pick.id, ids: slimIds }
        )
        const chosen = [
          info.find((x) => x.pics > 0),
          info.find((x) => x.ask),
          info.find((x) => x.run > 0),
          [...info].sort((a, b) => b.len - a.len)[0],
          info[0]
        ]
          .filter(Boolean)
          .map((x) => x!.id)
          .filter((id, i, a) => a.indexOf(id) === i)
        r.shown = []

        // 1. Rest on each chosen row: the peek shows beside it and nothing in the list moves.
        for (const [i, id] of chosen.entries()) {
          await away()
          const row = panel.locator(`[data-chat="${id}"]`)
          await row.scrollIntoViewIfNeeded()
          await page.waitForTimeout(300)
          const before = await tops(panel)
          const rb = (await row.boundingBox())!
          await page.mouse.move(rb.x + rb.width * 0.4, rb.y + rb.height / 2)
          await page.waitForTimeout(150)
          const early = await peek.count()
          await page.waitForTimeout(450)
          await expect(peek).toHaveAttribute('data-chat', id)
          const after = await tops(panel)
          const pb = (await peek.boundingBox())!
          const x = info.find((q) => q.id === id)!
          r.shown.push({
            id: id.slice(0, 8),
            pics: x.pics,
            ask: x.ask,
            run: x.run,
            earlyBefore400ms: early,
            moved: moved(before, after).length,
            movedByPeek: unexplained(before, after).length,
            rowHeightChanged: before[id].h !== after[id].h,
            overRow: overlap(pb, rb),
            peek: {
              x: Math.round(pb.x),
              y: Math.round(pb.y),
              w: Math.round(pb.width),
              h: Math.round(pb.height)
            },
            hasPic: await peek.getByTestId('agent-hover-peek-pic').count(),
            hasRun: await peek.getByTestId('running-mini').count()
          })
          expect(early).toBe(0)
          if (moved(before, after).length)
            console.log(
              'LIVE MOVE',
              JSON.stringify(moved(before, after).map((k) => [k.slice(0, 6), before[k], after[k]]))
            )
          expect(unexplained(before, after)).toEqual([])
          expect(before[id].h).toBe(after[id].h)
          expect(overlap(pb, rb)).toBe(false)
          if (x.pics > 0) await page.waitForTimeout(500)
          await page.screenshot({ path: join(OUT!, `${tag}-peek-${i + 1}.png`) })
        }

        // 2. Next row: swapped at once, never a frame with none (two neighbouring slim rows).
        await away()
        const pair: [string, string] = await panel.evaluate((root) => {
          const all = Array.from(
            root.querySelectorAll<HTMLElement>('[data-testid=conductor-session]')
          )
          for (let i = 0; i + 1 < all.length; i++)
            if (all[i].classList.contains('slim') && all[i + 1].classList.contains('slim'))
              return [all[i].dataset.chat!, all[i + 1].dataset.chat!]
          return ['', '']
        })
        const a = panel.locator(`[data-chat="${pair[0]}"]`)
        await a.scrollIntoViewIfNeeded()
        await page.waitForTimeout(300)
        const ab = (await a.boundingBox())!
        const nb = (await panel.locator(`[data-chat="${pair[1]}"]`).boundingBox())!
        await page.mouse.move(ab.x + 80, ab.y + ab.height / 2)
        await page.waitForTimeout(700)
        r.swapStartShown = await peek.getAttribute('data-chat').catch(() => null)
        await startFrames(page)
        await glide(page, [ab.x + 80, ab.y + ab.height / 2], [ab.x + 80, nb.y + nb.height / 2], 250)
        await page.waitForTimeout(100)
        const swap = await stopFrames(page)
        r.swapFrames = swap.length
        r.swapBlank = swap.filter((f) => f == null).length
        r.swapEndsOn = swap.at(-1) === pair[1]
        console.log(
          'SWAP',
          JSON.stringify({ pair, start: r.swapStartShown, ab, nb, head: swap.slice(0, 5) })
        )
        expect(r.swapBlank).toBe(0)
        expect(r.swapEndsOn).toBe(true)

        // 3. Leaving: still there at 100 ms, gone by 450 ms.
        await page.mouse.move(5, 450)
        await page.waitForTimeout(80)
        r.leftAt80 = await peek.count()
        await page.waitForTimeout(370)
        r.leftAt450 = await peek.count()
        expect(r.leftAt80).toBe(1)
        expect(r.leftAt450).toBe(0)

        // 4. A quick sweep down the list from outside: no peek, nothing moves.
        await list.evaluate((e) => (e.scrollTop = 0))
        await page.waitForTimeout(300)
        const lb = (await list.boundingBox())!
        const t0 = await tops(panel)
        await startFrames(page)
        await glide(
          page,
          [lb.x + lb.width * 0.4, lb.y + 60],
          [lb.x + lb.width * 0.4, lb.y + lb.height - 20],
          900
        )
        const sweep = await stopFrames(page)
        r.sweepPeekFrames = sweep.filter(Boolean).length
        r.sweepMoved = moved(t0, await tops(panel)).length
        expect(r.sweepMoved).toBe(0)

        // 5. Esc and the wheel hide it.
        await away()
        const s0 = panel.locator(`[data-chat="${slimIds[0]}"]`)
        await s0.scrollIntoViewIfNeeded()
        const s0b = (await s0.boundingBox())!
        await page.mouse.move(s0b.x + 80, s0b.y + s0b.height / 2)
        await page.waitForTimeout(600)
        await expect(peek).toHaveCount(1)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(100)
        r.escHides = (await peek.count()) === 0
        await page.mouse.move(s0b.x + 90, s0b.y + s0b.height / 2)
        await page.waitForTimeout(600)
        await page.mouse.wheel(0, 120)
        await page.waitForTimeout(100)
        r.wheelHides = (await peek.count()) === 0
        expect(r.escHides).toBe(true)
        expect(r.wheelHides).toBe(true)

        // 6. Keyboard: arrows show the selected row's peek.
        await away()
        await list.evaluate((e) => (e.scrollTop = 0))
        await page
          .locator('.cd-list')
          .first()
          .click({ position: { x: 4, y: 4 } })
          .catch(() => {})
        let kb: string | null = null
        for (let k = 0; k < 40 && !kb; k++) {
          await page.keyboard.press('ArrowDown')
          await page.waitForTimeout(80)
          const sel = await panel
            .locator('.cr.kb-sel')
            .getAttribute('data-chat')
            .catch(() => null)
          if (sel && slimIds.includes(sel)) {
            await page.waitForTimeout(500)
            kb = (await peek.getAttribute('data-chat').catch(() => null)) === sel ? sel : null
            if (kb) await page.screenshot({ path: join(OUT!, `${tag}-keyboard.png`) })
          }
        }
        r.keyboardPeek = !!kb
        expect(r.keyboardPeek).toBe(true)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)

        // 7. An open card shows no peek: the working one, and a slim row expanded with its chevron.
        await away()
        if (running) {
          const h = panel.locator(`[data-chat="${running}"]`)
          await h.scrollIntoViewIfNeeded()
          const hb = (await h.boundingBox())!
          await page.mouse.move(hb.x + 80, hb.y + 16)
          await page.waitForTimeout(700)
          r.peekOnWorking = await peek.count()
          expect(r.peekOnWorking).toBe(0)
        }
        await away()
        const ex = panel.locator(`[data-chat="${slimIds[2]}"]`)
        await ex.scrollIntoViewIfNeeded()
        const eb = (await ex.boundingBox())!
        await page.mouse.move(eb.x + 80, eb.y + eb.height / 2)
        await page.waitForTimeout(600)
        await ex.locator('.cr-act').first().click()
        await page.waitForTimeout(700)
        r.peekOnExpanded = await peek.count()
        r.expandedFull = await ex.evaluate((e) => e.classList.contains('full'))
        await page.screenshot({ path: join(OUT!, `${tag}-expanded-no-peek.png`) })
        expect(r.expandedFull).toBe(true)
        expect(r.peekOnExpanded).toBe(0)
        await ex.locator('.cr-act').first().click()
        await page.waitForTimeout(500)

        // 8. A click on a row still opens the agent (a plain slim row: a folded question's line
        // opens the question instead, by design).
        await away()
        const c = panel.locator(`[data-chat="${pair[0]}"]`)
        await c.scrollIntoViewIfNeeded()
        const cb = (await c.boundingBox())!
        await page.mouse.move(cb.x + 80, cb.y + cb.height / 2)
        await page.waitForTimeout(600)
        r.clickPeekBefore = await peek.count()
        r.clickUnder = await page.evaluate(
          ([x, y]) => {
            const e = document.elementFromPoint(x, y)
            return `${e?.tagName}.${e?.className}`
          },
          [cb.x + 80, cb.y + cb.height / 2]
        )
        await page.mouse.click(cb.x + 80, cb.y + cb.height / 2)
        await page.waitForTimeout(900)
        await page.screenshot({ path: join(OUT!, `${tag}-click-opens.png`) })
        r.clickOpens = await page
          .locator('[data-testid=agent-fleet], [data-testid=agent-summary-row]')
          .first()
          .isVisible()
          .catch(() => false)
        r.peekAfterOpen = await peek.count()
        expect(r.clickOpens).toBe(true)
        expect(r.peekAfterOpen).toBe(0)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(900)
        console.log('PEEK', tag, JSON.stringify(r))
      }
    }
  } finally {
    writeFileSync(join(OUT!, 'metrics.json'), JSON.stringify(report, null, 1))
    await app.close()
  }
})
