import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The review leftovers and the wire polish, on a COPY of the user's real stores (COVE_PERF_DATA =
 * a folder with cove.db and transcripts.sqlite; cloned per run, never written). Opt-in:
 *   COVE_PERF_DATA=… LEFTOVER_SHOTS=<dir> [LEFTOVER_TAG=after] [LEFTOVER_SCALE=2]
 *   [LEFTOVER_MAIN=<out/main/index.js of another build>] npx playwright test e2e/conductor-leftovers-real.spec.ts
 * Checks: the wire geometry (source, spine lane, branch, dot) at the top, middle and bottom of a
 * scrolled list, beside a dragged divider and in the compact column; no layout toggles in any
 * Conductor state (kept in a plain chat); the ↓ button in its own strip; compact summaries; the
 * light theme reaching the window (vibrancy). LEFTOVER_TAG=before only takes pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.LEFTOVER_SHOTS
const TAG = process.env.LEFTOVER_TAG ?? 'after'
const SCALE = process.env.LEFTOVER_SCALE ?? '2'
const MAIN = process.env.LEFTOVER_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')
const PROJECT = process.env.LEFTOVER_PROJECT ?? 'wepush'
const after = TAG !== 'before'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and LEFTOVER_SHOTS')

/** Geometry of the wires in the list on screen (px, window coordinates). */
async function wires(page: Page, scope: string): Promise<Record<string, unknown>> {
  return page.evaluate((sel) => {
    const list = document.querySelector(sel) as HTMLElement | null
    const tree = list?.querySelector('.cd-tree.cards') as HTMLElement | null
    if (!list || !tree) return { missing: true }
    const lb = list.getBoundingClientRect()
    const cs = getComputedStyle(tree)
    const v = (n: string): number => parseFloat(cs.getPropertyValue(n)) || 0
    const ww = v('--ww')
    const dpr = window.devicePixelRatio
    const root = tree.querySelector(':scope > .cd-root') as HTMLElement
    const rb = root.getBoundingClientRect()
    const rootAfter = getComputedStyle(root, '::after')
    const cards = [...tree.querySelectorAll(':scope > .cr')] as HTMLElement[]
    const shown = cards.filter((c) => {
      const b = c.getBoundingClientRect()
      return b.bottom > lb.top && b.top < lb.bottom
    })
    const card = (c: HTMLElement): Record<string, number> => {
      const b = c.getBoundingClientRect()
      const dot = (c.querySelector('.cr-dot') as HTMLElement).getBoundingClientRect()
      const icon = (c.querySelector('.cr-top > .cr-icon') as HTMLElement).getBoundingClientRect()
      const el = getComputedStyle(c, '::before')
      const elTop = b.top + 1 + parseFloat(el.top)
      const lineCy = elTop + parseFloat(el.height) - parseFloat(el.borderBottomWidth) / 2
      const lineX = b.left + 1 + parseFloat(el.left) + parseFloat(el.borderLeftWidth) / 2
      return {
        cardLeft: b.left,
        rowCy: icon.top + icon.height / 2,
        dotCx: dot.left + dot.width / 2,
        dotCy: dot.top + dot.height / 2,
        branchLineCy: lineCy,
        branchX: lineX,
        // How far the wire's top edge is from a device pixel (0 = on one).
        lineTopOff: Math.abs(
          Math.round((lineCy - lb.top - ww / 2) * dpr) - (lineCy - lb.top - ww / 2) * dpr
        )
      }
    }
    // The divider between the chat and the list (full view) or the column's drag edge (compact).
    const handle = (document.querySelector('.cd-split-handle') ||
      list.closest('.cd-compact-col')?.querySelector('.cd-compact-handle')) as HTMLElement | null
    const hb = handle?.getBoundingClientRect()
    const hl = handle ? getComputedStyle(handle, '::before') : null
    const dividerX = hb && hl ? hb.left + parseFloat(hl.left) + parseFloat(hl.width) / 2 : null
    const spineX = tree.getBoundingClientRect().left + v('--gut') - v('--lane') + v('--ww') / 2
    const chat = document.querySelector('.split-side-chat') as HTMLElement | null
    return {
      scrollTop: list.scrollTop,
      listTop: lb.top,
      ww: v('--ww'),
      node: { x: rb.left + v('--node-x'), y: rb.top + v('--node-y'), top: rb.top },
      connectorTop: rootAfter.top,
      spineX,
      dividerX,
      gap: dividerX === null ? null : spineX - dividerX,
      dpr,
      spineLeftOff: (() => {
        // The spine element itself, as drawn.
        const sp = (tree.querySelector(':scope > .cd-spine') as HTMLElement).getBoundingClientRect()
        const l = sp.left - lb.left // inside the scroll box (its layer sits on a whole device pixel)
        return Math.abs(Math.round(l * dpr) - l * dpr)
      })(),
      wire: getComputedStyle(tree.querySelector(':scope > .cd-spine') as HTMLElement)
        .backgroundColor,
      chatRight: chat?.getBoundingClientRect().right ?? null,
      cards: cards.length,
      shown: shown.map(card)
    }
  }, scope)
}

test('real data: wires, header toggles, ↓ strip, compact summaries, theme', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-leftovers-data-'))
  // A clone (APFS copy-on-write): the user's copies are never opened for writing.
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-leftovers-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [MAIN, `--force-device-scale-factor=${SCALE}`],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const out = join(OUT!, `${TAG}-${SCALE}x`)
  mkdirSync(out, { recursive: true })
  const log: Record<string, unknown> = {}
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b),
        [w, h]
      )
      await page.waitForTimeout(700)
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)

    // Theme through the app's own setting: the page AND the window (its vibrancy) follow.
    const theme = async (dark: boolean): Promise<void> => {
      await page.evaluate((d) => {
        const s = (
          window as unknown as { __store: { getState: () => { setTheme: (t: string) => void } } }
        ).__store
        s.getState().setTheme(d ? 'dark' : 'light')
      }, dark)
      await page.waitForTimeout(350)
    }
    const shot = async (
      name: string,
      raw?: { x: number; y: number; width: number; height: number }
    ): Promise<void> => {
      // Whole CSS pixels: a fractional clip makes the capture resample and look soft.
      const clip = raw && {
        x: Math.round(raw.x),
        y: Math.round(raw.y),
        width: Math.round(raw.width),
        height: Math.round(raw.height)
      }
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({ path: join(out, `${name}-${dark ? 'dark' : 'light'}.png`), clip })
      }
    }
    await theme(false)
    log.nativeLight = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors)
    await theme(true)
    log.nativeDark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors)
    await theme(false)
    if (after) {
      expect(log.nativeLight).toBe(false)
      expect(log.nativeDark).toBe(true)
    }

    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      const live = st.sessions.filter((s) => s.status !== 'closed')
      const chats = await window.cove.chatList(w.id).catch(() => [])
      return {
        ws: w.id,
        main: st.chatId,
        live: live.length,
        quiet: live.filter((s) => s.status === 'idle').map((s) => s.chatId),
        plain: ((chats ?? []) as { id: string }[]).map((c) => c.id)
      }
    }, PROJECT)
    log.agents = info.live
    // A running agent, for the working light.
    if (info.quiet[0])
      await page.evaluate(
        ([id]) => void window.cove.conductorSend(id, 'Keep going.'),
        [info.quiet[0]]
      )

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

    const FULL = '.split-main.conductor .cd-list.cards'
    const list = page.locator(FULL).first()
    const scrollList = async (sel: string, where: 'top' | 'middle' | 'bottom'): Promise<void> => {
      await page.evaluate(
        ([s, w]) => {
          const l = document.querySelector(s) as HTMLElement
          l.scrollTop =
            w === 'top'
              ? 0
              : w === 'bottom'
                ? l.scrollHeight
                : (l.scrollHeight - l.clientHeight) / 2
        },
        [sel, where] as const
      )
      await page.waitForTimeout(400)
    }
    // A crop of the gutter and the cards' left edges, around the list's view.
    const gutterClip = async (
      sel: string,
      h = 360
    ): Promise<{ x: number; y: number; width: number; height: number }> => {
      const b = await page.locator(sel).first().boundingBox()
      return { x: Math.max(0, b!.x - 30), y: b!.y, width: 230, height: Math.min(h, b!.height) }
    }

    // Tight crops (zoomed later): the source with its wire, the first, a middle and the last branch
    // on screen.
    const tight = async (name: string, w: Record<string, unknown>): Promise<void> => {
      const g = w as {
        node: { x: number; y: number }
        shown: { dotCx: number; dotCy: number }[]
        listTop: number
      }
      if (!g.shown?.length) return
      const vis = g.shown.filter((c) => c.dotCy > g.listTop + 10 && c.dotCy < 880)
      const picks: [string, number, number][] = [['source', g.node.x + 28, g.node.y + 18]]
      if (vis.length) {
        picks.push(['first', vis[0].dotCx - 12, vis[0].dotCy - 14])
        picks.push([
          'middle',
          vis[Math.floor(vis.length / 2)].dotCx - 12,
          vis[Math.floor(vis.length / 2)].dotCy - 14
        ])
        picks.push(['last', vis[vis.length - 1].dotCx - 12, vis[vis.length - 1].dotCy - 14])
      }
      for (const [k, cx, cy] of picks)
        await shot(`tight-${name}-${k}`, {
          x: Math.max(0, cx - 40),
          y: Math.max(0, cy - 30),
          width: 80,
          height: 60
        })
    }

    // 1. The full view: top, middle, bottom of the list.
    await shot('conductor-full')
    for (const at of ['top', 'middle', 'bottom'] as const) {
      await scrollList(FULL, at)
      log[`full-${at}`] = await wires(page, FULL)
      await shot(`wires-full-${at}`, await gutterClip(FULL))
      await tight(`full-${at}`, log[`full-${at}`])
    }
    if (after)
      for (const at of ['top', 'middle', 'bottom']) {
        const g = log[`full-${at}`] as {
          gap: number
          spineLeftOff: number
          shown: { dotCy: number; rowCy: number; branchLineCy: number; lineTopOff: number }[]
        }
        expect(g.gap).toBeGreaterThanOrEqual(16)
        expect(g.gap).toBeLessThanOrEqual(24)
        expect(g.spineLeftOff).toBeLessThan(0.02)
        for (const c of g.shown) {
          expect(Math.abs(c.dotCy - c.branchLineCy)).toBeLessThan(0.05)
          expect(Math.abs(c.dotCy - c.rowCy)).toBeLessThan(0.6)
          expect(c.lineTopOff).toBeLessThan(0.02)
        }
      }
    await scrollList(FULL, 'middle')
    await shot(`conductor-full-scrolled`)
    // A frame strip of a scroll.
    await scrollList(FULL, 'top')
    const strip = await gutterClip(FULL, 420)
    for (let i = 0; i < 8; i++) {
      await list.evaluate((el) => el.scrollBy(0, 90))
      await page.waitForTimeout(120)
      await page.screenshot({
        path: join(out, `strip-full-${i}.png`),
        clip: {
          x: Math.round(strip.x),
          y: Math.round(strip.y),
          width: Math.round(strip.width),
          height: Math.round(strip.height)
        }
      })
    }
    await scrollList(FULL, 'top')

    // 2. Dragging the divider to its narrowest and widest.
    const handle = page.locator('.cd-split-handle').first()
    if ((await handle.count()) > 0) {
      for (const [name, dx] of [
        ['narrow-agents', 900],
        ['wide-agents', -900]
      ] as const) {
        const hb = (await handle.boundingBox())!
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
        await page.mouse.down()
        await page.mouse.move(hb.x + hb.width / 2 + dx / 2, hb.y + hb.height / 2, { steps: 6 })
        log[`drag-${name}-mid`] = await wires(page, FULL)
        await page.mouse.move(hb.x + hb.width / 2 + dx, hb.y + hb.height / 2, { steps: 6 })
        await page.waitForTimeout(300)
        log[`drag-${name}`] = await wires(page, FULL)
        await tight(`drag-${name}`, log[`drag-${name}`])
        await shot(`divider-${name}`, await gutterClip(FULL))
        await page.mouse.up()
        await page.waitForTimeout(300)
      }
    }
    // 3. Narrow windows.
    for (const [w, h] of [
      [1100, 800],
      [980, 760]
    ] as const) {
      await size(w, h)
      log[`full-${w}`] = await wires(page, FULL)
      await shot(`conductor-${w}`)
    }
    await size(1440, 900)

    // 4. The ↓ button: Main scrolled up a little; it has its own strip, never over the text.
    const mainScroll = page.locator('.split-main.conductor .split-side-chat .easy-scroll').first()
    await mainScroll.evaluate((el) => el.scrollBy(0, -500))
    await page.waitForTimeout(500)
    const down = await page.evaluate(() => {
      const b = document.querySelector(
        '.split-main.conductor .easy-scrolldown'
      ) as HTMLElement | null
      const s = document.querySelector(
        '.split-main.conductor .split-side-chat .easy-scroll'
      ) as HTMLElement | null
      if (!b || !s) return null
      const r = b.getBoundingClientRect()
      return { overScroll: r.top < s.getBoundingClientRect().bottom, top: r.top, bottom: r.bottom }
    })
    log.scrolldown = down
    const chatBox = (await page
      .locator('.split-main.conductor .split-side-chat')
      .first()
      .boundingBox())!
    await shot('scrolldown', {
      x: chatBox.x,
      y: chatBox.y + chatBox.height - 260,
      width: chatBox.width,
      height: 260
    })
    if (after && down) expect(down.overScroll).toBe(false)
    await mainScroll.evaluate((el) => (el.scrollTop = el.scrollHeight))

    // 5. Every Conductor state: no layout toggles in its header.
    const toggles = (): Promise<number> =>
      page
        .locator(
          '.workspace-toolbar .desk-mode-switch:visible, .workspace-toolbar .tile-layout-toggle:visible'
        )
        .count()
    log.togglesPlain = await toggles()
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(1200)
    log.togglesBrowser = await toggles()
    await shot('compact-browser')
    const COMPACT = '[data-testid=conductor-compact] .cd-list.compact'
    for (const at of ['top', 'middle', 'bottom'] as const) {
      await scrollList(COMPACT, at)
      log[`compact-${at}`] = await wires(page, COMPACT)
      await shot(`wires-compact-${at}`, await gutterClip(COMPACT))
      await tight(`compact-${at}`, log[`compact-${at}`])
    }
    await scrollList(COMPACT, 'top')
    const cstrip = await gutterClip(COMPACT, 420)
    for (let i = 0; i < 8; i++) {
      await page
        .locator(COMPACT)
        .first()
        .evaluate((el) => el.scrollBy(0, 60))
      await page.waitForTimeout(120)
      await page.screenshot({
        path: join(out, `strip-compact-${i}.png`),
        clip: {
          x: Math.round(cstrip.x),
          y: Math.round(cstrip.y),
          width: Math.round(cstrip.width),
          height: Math.round(cstrip.height)
        }
      })
    }
    await scrollList(COMPACT, 'top')
    if (after)
      for (const at of ['top', 'middle', 'bottom']) {
        const g = log[`compact-${at}`] as {
          gap: number
          spineLeftOff: number
          shown: { dotCy: number; branchLineCy: number; lineTopOff: number }[]
        }
        expect(g.gap).toBeGreaterThanOrEqual(16)
        expect(g.gap).toBeLessThanOrEqual(24)
        expect(g.spineLeftOff).toBeLessThan(0.02)
        for (const c of g.shown) {
          expect(Math.abs(c.dotCy - c.branchLineCy)).toBeLessThan(0.05)
          expect(c.lineTopOff).toBeLessThan(0.02)
        }
      }
    // Compact summaries: a summary that is cut ends on a whole word.
    log.compactLines = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid=conductor-compact] .cr-sub .cr-line')]
        .slice(0, 8)
        .map((e) => {
          const el = e as HTMLElement
          return {
            text: el.textContent?.slice(0, 60),
            clipped: el.scrollWidth > el.clientWidth + 1,
            w: el.clientWidth
          }
        })
    )
    const colBox = (await compact.boundingBox())!
    await shot('compact-cards', {
      x: colBox.x,
      y: colBox.y,
      width: colBox.width,
      height: Math.min(520, colBox.height)
    })
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await expect(compact).toHaveCount(0, { timeout: 10_000 })
    for (const name of ['Todo', 'Files'] as const) {
      const btn = page.locator(`.workspace-toolbar:visible [title^="${name}"]`).first()
      await btn.click()
      await page.waitForTimeout(900)
      log[`toggles${name}`] = await toggles()
      await shot(`conductor-${name.toLowerCase()}`)
      await btn.click()
      await page.waitForTimeout(500)
    }
    if (after) {
      expect(log.togglesPlain).toBe(0)
      expect(log.togglesBrowser).toBe(0)
      expect(log.togglesTodo).toBe(0)
      expect(log.togglesFiles).toBe(0)
    }

    // 6. A plain chat keeps them (one whose browser is the built-in one: the user's own browser
    // puts no page on the desk, so no layout applies there).
    const browserBtn = page
      .locator('.workspace-toolbar:visible')
      .locator('[title="Browser"], [title="Hide the browser"]')
      .first()
    for (const id of info.plain.filter((x) => x !== info.main).slice(0, 8)) {
      await page.evaluate(
        ([ws, c]) => {
          const s = (
            window as unknown as {
              __store: { getState: () => { selectChat: (w: string, c: string) => void } }
            }
          ).__store
          s.getState().selectChat(ws, c)
        },
        [info.ws, id]
      )
      await page.waitForTimeout(1000)
      if (!log.activeRow)
        log.activeRow = await page.evaluate(() => {
          const r = document.querySelector(
            '.sidebar .sidebar-chat-row.active'
          ) as HTMLElement | null
          if (!r) return null
          const name = r.querySelector('.sidebar-item-name') as HTMLElement | null
          const cs = getComputedStyle(r)
          const chain: string[] = []
          for (let e: HTMLElement | null = r; e && chain.length < 6; e = e.parentElement) {
            const c = getComputedStyle(e)
            chain.push(
              `${e.className.slice(0, 40)} bg=${c.backgroundColor} filter=${c.filter} blend=${c.mixBlendMode}`
            )
          }
          return {
            bg: cs.backgroundColor,
            bgImage: cs.backgroundImage.slice(0, 120),
            color: name ? getComputedStyle(name).color : null,
            opacity: cs.opacity,
            classes: r.className,
            chain
          }
        })
      if ((await browserBtn.getAttribute('title')) === 'Hide the browser') await browserBtn.click()
      await browserBtn.click()
      await page.waitForTimeout(1500)
      const n = await toggles()
      if (n > 0) {
        log.togglesNormalChat = n
        await shot('normal-chat-browser')
        await browserBtn.click()
        break
      }
      await browserBtn.click()
      await page.waitForTimeout(400)
    }
    if (after) expect(log.togglesNormalChat ?? 0).toBeGreaterThan(0)
  } finally {
    writeFileSync(join(out, 'measure.json'), JSON.stringify(log, null, 1))
    await app.close()
    rmSync(fake, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  }
})
