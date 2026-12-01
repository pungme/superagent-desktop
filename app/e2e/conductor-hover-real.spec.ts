import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * How the agent cards' hover toolbar FEELS, on a COPY of the user's real stores (COVE_PERF_DATA =
 * a folder with copies of cove.db and transcripts.sqlite; cloned per run with `cp -c`). One agent
 * is kept running against a stand-in claude that streams a step every 700 ms, so its card
 * re-renders live under the pointer. The mouse really moves (Playwright input, at a person's
 * speed): down the list across cards, onto a card's toolbar, along its buttons, across the gap to
 * the next card. A recorder in the page logs every frame (which card shows its toolbar, card
 * heights, button rects, what is under the pointer) and a CDP screencast keeps the frames.
 *
 * HOVER_SHOTS=<folder> (frames + metrics.json per theme), HOVER_TAG=before|after, COVE_APP_OUT for
 * an old build (HOVER_BEFORE=1: record only, no checks). HOVER_PROJECT picks the project. Opt-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HOVER_SHOTS
const TAG = process.env.HOVER_TAG ?? 'after'
const BEFORE = !!process.env.HOVER_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.HOVER_PROJECT ?? 'wepush'

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-hover', model: 'claude-opus-5-5', tools: [] })
let n = 0
process.stdin.on('data', () => {})
// A turn that never ends, with a new step every 700 ms: the card re-renders under the pointer.
setInterval(() => {
  n++
  const id = 'tu' + n
  out({ type: 'assistant', message: { id: 'm' + n, role: 'assistant', model: 'claude-opus-5-5', content: [
    { type: 'text', text: 'Checking step ' + n + ' of the hover toolbar on the real cards.' },
    { type: 'tool_use', id, name: 'Bash', input: { command: 'echo step ' + n, description: 'Run step ' + n } }
  ] } })
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'step ' + n }] } })
}, 700)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and HOVER_SHOTS')

/* eslint-disable @typescript-eslint/no-explicit-any */
type Frame = {
  t: number
  px: number
  py: number
  under: string | null
  onBar: boolean
  shown: string[]
  heights: Record<string, number>
  kinds: Record<string, string>
  tops: Record<string, number>
  buttons: [number, number, number, number][]
  hoveredBtn: string | null
}

async function startRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    w.__hv = { frames: [] as any[], px: -1, py: -1, on: true }
    const onMove = (e: MouseEvent): void => {
      w.__hv.px = e.clientX
      w.__hv.py = e.clientY
    }
    window.addEventListener('mousemove', onMove, true)
    w.__hv.off = () => window.removeEventListener('mousemove', onMove, true)
    const t0 = performance.now()
    const tick = (): void => {
      if (!w.__hv.on) return
      const cards = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid=conductor-session]')
      ).filter((c) => c.offsetParent)
      const el = w.__hv.px >= 0 ? document.elementFromPoint(w.__hv.px, w.__hv.py) : null
      const card = el?.closest<HTMLElement>('[data-testid=conductor-session]') ?? null
      const shown: string[] = []
      const heights: Record<string, number> = {}
      const kinds: Record<string, string> = {}
      const tops: Record<string, number> = {}
      for (const c of cards) {
        const r = c.getBoundingClientRect()
        if (r.bottom < 0 || r.top > innerHeight) continue
        const id = c.dataset.chat!.slice(0, 6)
        heights[id] = Math.round(r.height)
        // What the card is by its state (working, open, asking): a change of these is live data, not the pointer.
        kinds[id] =
          ['hero', 'full'].filter((k) => c.classList.contains(k)).join() +
          (c.querySelector('.cr-ask, .cr-qfold') ? 'ask' : '') +
          (c.dataset.state ?? '')
        tops[id] = Math.round(r.top)
        const a = c.querySelector<HTMLElement>('.cr-actions')
        if (
          a &&
          Number(getComputedStyle(a).opacity) > 0.5 &&
          getComputedStyle(a).visibility !== 'hidden'
        )
          shown.push(id)
      }
      const bar = card?.querySelector<HTMLElement>('.cr-actions')
      const buttons = bar
        ? Array.from(bar.children).map((b) => {
            const r = (b as HTMLElement).getBoundingClientRect()
            return [
              Math.round(r.left),
              Math.round(r.top),
              Math.round(r.width),
              Math.round(r.height)
            ] as [number, number, number, number]
          })
        : []
      const hb = el?.closest('.cr-act')
      w.__hv.frames.push({
        t: Math.round(performance.now() - t0),
        px: w.__hv.px,
        py: w.__hv.py,
        under: card ? card.dataset.chat!.slice(0, 6) : null,
        onBar: !!el?.closest('.cr-actions'),
        shown,
        heights,
        kinds,
        tops,
        buttons,
        hoveredBtn: hb ? (hb.getAttribute('aria-label') ?? hb.textContent) : null
      })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function stopRecorder(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const w = window as any
    w.__hv.on = false
    w.__hv.off()
    return w.__hv.frames
  })
}

/** Move the pointer from a to b at `pxPerSec`, one step per ~16 ms, like a hand. */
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

/** What the frames say about calm: flips of the shown toolbar, height changes, buttons moving under a still pointer. */
function judge(frames: Frame[]): Record<string, number> {
  let flips = 0
  let blank = 0
  let heightChanges = 0
  let moved = 0
  let targetSwapsStill = 0
  for (let i = 1; i < frames.length; i++) {
    const p = frames[i - 1]
    const f = frames[i]
    if (p.shown.join() !== f.shown.join()) flips++
    if (f.under && f.shown.length === 0) blank++
    // The card under the pointer (another agent starting to work grows by itself: live data).
    const k = f.under
    if (
      k &&
      k === p.under &&
      p.heights[k] != null &&
      f.heights[k] != null &&
      p.heights[k] !== f.heights[k] &&
      p.kinds[k] === f.kinds[k]
    )
      heightChanges++
    if (
      f.under &&
      f.under === p.under &&
      f.onBar &&
      p.onBar &&
      f.buttons.length === p.buttons.length
    ) {
      for (let j = 0; j < f.buttons.length; j++)
        if (f.buttons[j][0] !== p.buttons[j][0] || f.buttons[j][2] !== p.buttons[j][2]) {
          moved++
          break
        }
    }
    // Under a still pointer the card changed, and not because the whole list scrolled (the spec
    // scrolls a card into view): a card moved under it.
    if (f.px === p.px && f.py === p.py && f.under !== p.under) {
      const d = Object.keys(f.tops)
        .filter((k) => p.tops[k] != null)
        .map((k) => f.tops[k] - p.tops[k])
      const scrolled = d.length > 0 && d.every((x) => Math.abs(x - d[0]) <= 1) && Math.abs(d[0]) > 1
      if (!scrolled) targetSwapsStill++
    }
  }
  return {
    frames: frames.length,
    flips,
    framesOverCardWithoutBar: blank,
    heightChanges,
    buttonMoves: moved,
    targetSwapsStill
  }
}

test('real data: the card hover toolbar under a moving pointer, light and dark', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-hover-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-hover-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const report: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(Number(process.env.HOVER_W ?? 1440), 900)
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    const cards = panel.locator('[data-testid=conductor-session]')
    await expect(cards.first()).toBeVisible({ timeout: 60_000 })

    // One agent runs and streams: its card re-renders while the pointer is on it.
    const running = await page.evaluate(async (proj) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g: any) => g.workspaces).find((x: any) => x.name === proj)
      const st = await window.cove.conductorGet(w.id)
      const s = st?.sessions.find(
        (x: any) => x.status !== 'closed' && x.state !== 'needs-you' && !x.ask
      )
      if (!s) return null
      const r = await window.cove.conductorSend(s.chatId, 'Carry on, please.')
      return r.ok ? s.chatId : null
    }, PROJECT)
    console.log('RUNNING', running)
    if (running)
      await expect(panel.locator(`[data-chat="${running}"].hero`)).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(2500)
    console.log('CARDS', await cards.count())

    const cdp = await page.context().newCDPSession(page)
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d), theme)
      const dir = join(OUT!, `${TAG}-${theme}`)
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      await panel
        .locator('.cd-list')
        .first()
        .evaluate((e) => (e.scrollTop = 0))
      await page.mouse.move(5, 450)
      await page.waitForTimeout(600)

      const list = (await panel.locator('.cd-list').first().boundingBox())!
      const first = (await cards.first().boundingBox())!
      // The running card (hero) and a slim one below it.
      const hero = running ? panel.locator(`[data-chat="${running}"]`) : cards.first()
      const slimId = await panel
        .locator('[data-testid=conductor-session].slim')
        .nth(2)
        .getAttribute('data-chat')
      const slim: Locator = panel.locator(`[data-chat="${slimId}"]`)

      let n = 0
      const shots: { t: number; file: string }[] = []
      const t0 = Date.now()
      cdp.on('Page.screencastFrame', async (f: any) => {
        const file = `f${String(n++).padStart(4, '0')}.jpg`
        shots.push({ t: Date.now() - t0, file })
        writeFileSync(join(dir, file), Buffer.from(f.data, 'base64'))
        await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
      })
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 })
      await startRecorder(page)

      // 1. Down the list across the cards at a calm hand's speed (~300 px/s), on the titles.
      const x = first.x + first.width * 0.45
      await glide(
        page,
        [x, first.y + 8],
        [x, Math.min(list.y + list.height - 20, first.y + 520)],
        300
      )
      // 2. To a slim card, rest, then right onto its toolbar and along its buttons.
      await slim.scrollIntoViewIfNeeded()
      const sb = (await slim.boundingBox())!
      const here: [number, number] = [x, sb.y + 14]
      await glide(page, [x, first.y + 520], here, 400)
      await page.waitForTimeout(500)
      const bar: [number, number] = [sb.x + sb.width - 14, sb.y + 16]
      await glide(page, here, bar, 500)
      await page.waitForTimeout(300)
      await glide(page, bar, [sb.x + sb.width - 190, sb.y + 16], 120)
      await page.waitForTimeout(300)
      // 3. Across the gap to the next card and back up.
      await glide(
        page,
        [sb.x + sb.width - 190, sb.y + 16],
        [sb.x + sb.width - 190, sb.y + sb.height + 30],
        200
      )
      await glide(
        page,
        [sb.x + sb.width - 190, sb.y + sb.height + 30],
        [sb.x + sb.width - 60, sb.y + 16],
        200
      )
      await page.waitForTimeout(400)
      // 4. Onto the running card's toolbar and hold still while it streams.
      await hero.scrollIntoViewIfNeeded()
      const hb = (await hero.boundingBox())!
      await glide(page, [sb.x + sb.width - 60, sb.y + 16], [hb.x + hb.width - 60, hb.y + 16], 600)
      await page.waitForTimeout(2600)

      const frames = await stopRecorder(page)
      await cdp.send('Page.stopScreencast')
      cdp.removeAllListeners('Page.screencastFrame')
      const m = judge(frames)
      // The still part over the running card: the toolbar must stay put and shown.
      const still = frames.slice(-120)
      const heldShown =
        still.filter((f) => f.under && f.shown.includes(f.under)).length / Math.max(1, still.length)
      report[theme] = {
        ...m,
        heldShownOnRunning: Number(heldShown.toFixed(2)),
        screencastFrames: shots.length
      }
      writeFileSync(
        join(dir, 'frames.json'),
        JSON.stringify({ frames, shots, list, first }, null, 1)
      )
      console.log('HOVER', theme, JSON.stringify(report[theme]))

      // 5. Clicks: a near miss beside a toolbar button, the Details toggle, keyboard focus.
      await page.mouse.move(5, 450)
      await page.waitForTimeout(500)
      await slim.scrollIntoViewIfNeeded()
      await slim.hover({ position: { x: 60, y: 14 } })
      await page.waitForTimeout(500)
      const btns = slim.locator('.cr-actions > *')
      const b0 = (await btns.first().boundingBox())!
      // 2 px left of the first button: still the toolbar's own edge, never the card.
      await page.mouse.move(b0.x - 2, b0.y + b0.height / 2)
      await page.waitForTimeout(250)
      await page.mouse.click(b0.x - 2, b0.y + b0.height / 2)
      await page.waitForTimeout(600)
      const opened = await page
        .locator('.oa-summary, [data-testid=agent-fleet]')
        .first()
        .isVisible()
        .catch(() => false)
      report[`${theme}-nearMissOpened`] = opened
      if (opened) {
        await page.keyboard.press('Escape')
        await page.waitForTimeout(800)
      }
      // Details: the button under the pointer stays under the pointer.
      await slim.scrollIntoViewIfNeeded()
      await slim.hover({ position: { x: 60, y: 14 } })
      await page.waitForTimeout(500)
      const det = slim.locator('.cr-act').first()
      const d0 = (await det.boundingBox())!
      await page.mouse.move(d0.x + d0.width / 2, d0.y + d0.height / 2)
      await page.waitForTimeout(300)
      await page.screenshot({
        path: join(dir, 'details-before.png'),
        clip: { x: list.x, y: Math.max(0, d0.y - 40), width: list.width, height: 160 }
      })
      await page.mouse.click(d0.x + d0.width / 2, d0.y + d0.height / 2)
      await page.waitForTimeout(500)
      const d1 = (await det.boundingBox())!
      await page.screenshot({
        path: join(dir, 'details-after.png'),
        clip: { x: list.x, y: Math.max(0, d0.y - 40), width: list.width, height: 260 }
      })
      report[`${theme}-detailsMoved`] = Math.round(Math.hypot(d1.x - d0.x, d1.y - d0.y))
      await page.mouse.click(d1.x + d1.width / 2, d1.y + d1.height / 2)
      await page.waitForTimeout(400)
      // Keyboard: focus a card, the same toolbar shows.
      await page.mouse.move(5, 450)
      await page.waitForTimeout(500)
      // Tab onto the card itself (a keyboard focus, so :focus-visible), then on into its buttons.
      await slim.locator('.cr-open').focus()
      await page.keyboard.press('Shift+Tab')
      const onSlim = async (): Promise<string> =>
        page.evaluate((id) => {
          const a = document.activeElement as HTMLElement | null
          if (a?.closest('[data-testid=conductor-session]')?.getAttribute('data-chat') !== id)
            return ''
          return a.classList.contains('cr-open')
            ? 'card'
            : a.closest('.cr-actions')
              ? 'bar'
              : 'other'
        }, slimId)
      for (let i = 0; i < 10 && (await onSlim()) !== 'card'; i++) await page.keyboard.press('Tab')
      await page.waitForTimeout(400)
      const kbShown = await slim
        .locator('.cr-actions')
        .evaluate((e) => Number(getComputedStyle(e).opacity))
      await page.keyboard.press('Tab')
      report[`${theme}-keyboardReachesBar`] = (await onSlim()) === 'bar'
      await page.waitForTimeout(400)
      report[`${theme}-keyboardShows`] = kbShown
      await page.screenshot({
        path: join(dir, 'keyboard.png'),
        clip: { x: list.x, y: Math.max(0, d0.y - 40), width: list.width, height: 120 }
      })
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      // The toolbar over the card's text: the card with its toolbar shown, whole.
      await slim.scrollIntoViewIfNeeded()
      await slim.hover({ position: { x: 60, y: 14 } })
      await page.waitForTimeout(700)
      const cb = (await slim.boundingBox())!
      await page.screenshot({
        path: join(dir, 'card-hover.png'),
        clip: { x: cb.x - 6, y: cb.y - 6, width: cb.width + 12, height: cb.height + 12 }
      })
      await hero.scrollIntoViewIfNeeded()
      await hero.hover({ position: { x: 60, y: 14 } })
      await page.waitForTimeout(700)
      const hb2 = (await hero.boundingBox())!
      await page.screenshot({
        path: join(dir, 'hero-hover.png'),
        clip: { x: hb2.x - 6, y: hb2.y - 6, width: hb2.width + 12, height: hb2.height + 12 }
      })

      // Right edges at rest: row 1 ends where row 2's meta ends (open cards), a slim row's words
      // run to the row's padding (no space kept for a hidden button).
      await page.mouse.move(5, 450)
      await page.waitForTimeout(700)
      await panel
        .locator('.cd-list')
        .first()
        .evaluate((e) => (e.scrollTop = 0))
      await page.waitForTimeout(300)
      const edges = await panel.locator('[data-testid=conductor-session]').evaluateAll((els) =>
        els
          .filter((c) => (c as HTMLElement).offsetParent)
          .map((c) => {
            const card = c.getBoundingClientRect()
            const pill = c.querySelector('.cr-top .cr-pill')?.getBoundingClientRect()
            // Row 2 ends with the meta, or with its two tiny pictures when it has them.
            const pics = c.querySelector('.cr-pics.inline')?.getBoundingClientRect()
            const when =
              pics && pics.width > 0
                ? pics
                : c.querySelector('.cr-row2 .cr-when')?.getBoundingClientRect()
            const slim = c.classList.contains('slim')
            return {
              t: c.querySelector('.cr-title-t')?.textContent?.slice(0, 24),
              cls: c.className,
              top: (() => {
                const t = c.querySelector('.cr-top') as HTMLElement | null
                if (!t) return null
                return (
                  Array.from(t.children)
                    .map((k) => {
                      const r = k.getBoundingClientRect()
                      return `${k.className}:${Math.round(r.left)}-${Math.round(r.right)}`
                    })
                    .join(' | ') +
                  ' pr=' +
                  getComputedStyle(t).paddingRight +
                  ' r=' +
                  Math.round(t.getBoundingClientRect().right)
                )
              })(),
              slim,
              pillToCardRight: pill ? Math.round(card.right - pill.right) : null,
              pillVsMeta:
                pill && when && !slim && when.width > 0 ? Math.round(pill.right - when.right) : null
            }
          })
      )
      report[`${theme}-edges`] = edges
      await page.screenshot({
        path: join(dir, 'list-rest.png'),
        clip: { x: list.x, y: list.y, width: list.width, height: Math.min(list.height, 760) }
      })
      // The one-line rows of the person's screenshot (WAITING), at rest and with one hovered.
      const slims = panel.locator('[data-testid=conductor-session].slim')
      if ((await slims.count()) >= 2) {
        await slims.first().evaluate((e) => e.scrollIntoView({ block: 'start' }))
        await page.waitForTimeout(400)
        const top = (await slims.first().boundingBox())!
        const clip = {
          x: list.x,
          y: Math.max(list.y, top.y - 30),
          width: list.width,
          height: Math.min(360, list.y + list.height - top.y)
        }
        await page.screenshot({ path: join(dir, 'slim-rows.png'), clip })
        await slims.nth(1).hover({ position: { x: 60, y: 14 } })
        await page.waitForTimeout(450)
        await page.screenshot({ path: join(dir, 'slim-rows-hover.png'), clip })
        await page.mouse.move(5, 450)
        await page.waitForTimeout(500)
      }
      // The working card with long and short pill words, with and without its progress bar, at
      // rest and with the toolbar up.
      await hero.scrollIntoViewIfNeeded()
      const hb3 = (await hero.boundingBox())!
      const heroClip = {
        x: hb3.x - 6,
        y: hb3.y - 6,
        width: hb3.width + 12,
        height: hb3.height + 12
      }
      const pillText = async (t: string | null, noBar: boolean): Promise<void> => {
        await hero.evaluate(
          (c, [t, noBar]) => {
            const p = c.querySelector('.cr-top .cr-pill')
            const last = p?.lastChild
            if (t != null && last && last.nodeType === 3) last.textContent = t as string
            const bar = c.querySelector<HTMLElement>('.cr-top .ap-inline')
            if (bar) bar.style.display = noBar ? 'none' : ''
          },
          [t, noBar] as const
        )
      }
      for (const [name, t, noBar] of [
        ['long', 'Working · 1 background task running', false],
        ['short', 'Working', false],
        ['long-nobar', 'Working · 1 background task running', true],
        ['short-nobar', 'Working', true]
      ] as const) {
        await pillText(t, noBar)
        await page.screenshot({ path: join(dir, `hero-${name}.png`), clip: heroClip })
        await page.mouse.move(hb3.x + 60, hb3.y + 14)
        await page.waitForTimeout(450)
        await pillText(t, noBar)
        await page.screenshot({ path: join(dir, `hero-${name}-hover.png`), clip: heroClip })
        await page.mouse.move(5, 450)
        await page.waitForTimeout(500)
      }
      await pillText(null, false)
    }
    writeFileSync(join(OUT!, `${TAG}-report.json`), JSON.stringify(report, null, 1))
    console.log('REPORT', JSON.stringify(report))
    if (!BEFORE) {
      for (const theme of ['light', 'dark']) {
        const r = report[theme] as Record<string, number>
        expect(r.heightChanges, 'cards change height under the pointer').toBe(0)
        expect(r.buttonMoves, 'toolbar buttons move while the pointer is on them').toBe(0)
        expect(r.targetSwapsStill, 'the card under a still pointer changed').toBe(0)
        expect(r.heldShownOnRunning, 'toolbar stays on the running card').toBeGreaterThan(0.95)
        expect(report[`${theme}-nearMissOpened`], 'a near miss opened the agent').toBe(false)
        expect(
          report[`${theme}-detailsMoved`],
          'Details moved under the pointer'
        ).toBeLessThanOrEqual(1)
        expect(report[`${theme}-keyboardShows`]).toBeGreaterThan(0.9)
        for (const e of report[`${theme}-edges`] as {
          slim: boolean
          pillToCardRight: number | null
          pillVsMeta: number | null
        }[]) {
          if (e.pillVsMeta != null)
            expect(Math.abs(e.pillVsMeta), 'row 1 ends where the meta ends').toBeLessThanOrEqual(1)
          if (e.slim && e.pillToCardRight != null)
            expect(e.pillToCardRight, 'no gap kept at a slim row end').toBeLessThanOrEqual(14)
        }
      }
    }
  } finally {
    await app.close()
  }
})
