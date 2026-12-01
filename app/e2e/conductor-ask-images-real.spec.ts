import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The pictures an agent showed with its question, inside the question (2026-12-01, #240: "if agent
 * wants to show the design, put it there"). On a COPY of the real stores (COVE_PERF_DATA, cloned
 * here again) seeded so that agents ASK_TICKETS (#240 with its 7 real mockups as in the person's
 * screenshot, others with 1, 3, 8, none and a missing file) need the person. One more agent is set
 * running (stand-in `claude`). ASK_SHOTS=<folder> saves each card, the list, the opened agent's
 * ask and Main's relayed copy, light and dark, at a normal and a narrow window and in the compact
 * column; ASK_LABEL names them (before / after); COVE_APP_OUT runs another build (ASK_CHECK=0
 * only draws). Launched through quiet.cjs (e2e/quiet-launch.cjs copied beside main/index.js).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ASK_SHOTS
const LABEL = process.env.ASK_LABEL ?? 'after'
const PROJECT = process.env.ASK_PROJECT ?? 'superagent'
const TICKETS = (process.env.ASK_TICKETS ?? '233,240,237,235,234').split(',').map(Number)
const RUNNING = Number(process.env.ASK_RUNNING ?? 239)
const CHECK = process.env.ASK_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-a', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ASK_SHOTS')

test('real data: a question shows the pictures that go with it', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-askimg-data-'))
  for (const f of [
    'cove.db',
    'cove.db-wal',
    'cove.db-shm',
    'transcripts.sqlite',
    'transcripts.sqlite-wal',
    'transcripts.sqlite-shm'
  ])
    if (existsSync(join(DATA!, f))) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-askimg-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', join(APP_OUT, 'main', 'quiet.cjs')],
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
      localStorage.removeItem('cove.askFolded')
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
    // Opaque behind everything: the sidebar is see-through and a screenshot would show nothing there.
    await page.addStyleTag({
      content: 'html, body { background: var(--bg-content, #fff) !important; }'
    })

    const found = await page.evaluate(
      async ([want, tickets, running]) => {
        const tree = await window.cove.storeTree()
        const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === want)
        if (!ws) return null
        const st = await window.cove.conductorGet(ws.id)
        if (!st) return null
        const live = st.sessions.filter((s) => s.status !== 'closed')
        return {
          ws: ws.id,
          live: live.length,
          asks: (tickets as number[]).map((t) => {
            const s = st.sessions.find((x) => x.ticket === t)
            return {
              ticket: t,
              chatId: s?.chatId ?? '',
              ask: !!s?.ask,
              images: s?.askImages?.length ?? 0,
              strip: s?.images?.length ?? 0
            }
          }),
          running: st.sessions.find((x) => x.ticket === running)?.chatId ?? ''
        }
      },
      [PROJECT, TICKETS, RUNNING] as const
    )
    console.log('ASK found', JSON.stringify(found))
    expect(found).toBeTruthy()
    // What each question carries, as the person's rule says (only its own message's pictures).
    for (const pair of (process.env.ASK_EXPECT ?? '').split(',').filter(Boolean)) {
      const [t, n] = pair.split(':').map(Number)
      if (CHECK)
        expect(
          found!.asks.find((a) => a.ticket === t)?.images,
          `#${t} pictures with its question`
        ).toBe(n)
    }
    if (found!.running)
      await page.evaluate(
        (id) => void window.cove.conductorSend(id, 'Carry on, please.'),
        found!.running
      )

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = (id: string): Locator =>
      page.locator(`[data-testid=conductor-session][data-chat="${id}"]:visible`).last()
    const asks = found!.asks.filter((a) => a.chatId)
    await expect(card(asks[0].chatId)).toBeVisible({ timeout: 30_000 })
    await page.mouse.move(5, 5)

    // The first frame: every question's picture row has its full height before a picture loads.
    const first = await facts(
      page,
      asks.map((a) => a.chatId)
    )
    await page.waitForTimeout(3000)
    const settled = await facts(
      page,
      asks.map((a) => a.chatId)
    )
    console.log('ASK first', JSON.stringify(first))
    console.log('ASK settled', JSON.stringify(settled))

    const shoot = async (tag: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(500)
        await page.mouse.move(5, 5)
        for (const a of asks) {
          const c = card(a.chatId)
          if (!(await c.count())) continue
          await c.scrollIntoViewIfNeeded()
          await page.waitForTimeout(700)
          const b = (await c.boundingBox())!
          await page.screenshot({
            path: join(
              OUT!,
              `${LABEL}-${tag}-${a.ticket}-${a.images}pics-${dark ? 'dark' : 'light'}.png`
            ),
            clip: {
              x: Math.max(0, b.x - 24),
              y: Math.max(0, b.y - 30),
              width: b.width + 36,
              height: b.height + 40
            }
          })
        }
        await page.screenshot({
          path: join(OUT!, `${LABEL}-${tag}-window-${dark ? 'dark' : 'light'}.png`)
        })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    await shoot('normal')

    if (CHECK) {
      for (const a of asks) {
        const f = settled[a.chatId]
        if (!f) continue
        // Pictures inside the question exactly when the agent showed some (a gone file drops out).
        if (a.images) expect(f.inAsk, `#${a.ticket} pictures in the question`).toBeGreaterThan(0)
        else expect(f.inAsk, `#${a.ticket} has none`).toBe(0)
        expect(f.clipped, `#${a.ticket} buttons inside the card`).toBe(0)
        // No other pictures sit above an open question (2026-12-01, #233).
        expect(f.strip, `#${a.ticket} strip hidden while it asks`).toBe(0)
        expect(f.dupes, `#${a.ticket} no picture twice`).toBe(0)
        // No jump: the picture row was its final height on the first frame.
        if (first[a.chatId]?.rowH) expect(Math.abs(first[a.chatId].rowH - f.rowH)).toBeLessThan(2)
        for (const w of f.tileW) {
          expect(w).toBeGreaterThanOrEqual(200)
          expect(w).toBeLessThanOrEqual(330)
        }
      }
    }

    // A narrow window: the agents pane narrows and each question shows its first picture full width.
    await size(1000, 860)
    const narrow = await facts(
      page,
      asks.map((a) => a.chatId)
    )
    console.log('ASK narrow', JSON.stringify(narrow))
    await shoot('narrow')
    await size(1440, 900)

    // The person's screenshot view: #240's card, then its chat opened with the question in it.
    const a240 = asks.find((a) => a.ticket === 240)
    if (a240) {
      const c = card(a240.chatId)
      await c.scrollIntoViewIfNeeded()
      // Click a picture: the viewer opens on it; → steps on; Esc closes.
      const tile = c.getByTestId('ask-image').first()
      if (await tile.count()) {
        await tile.click()
        const box = page.getByTestId('lightbox')
        await expect(box).toHaveCount(1, { timeout: 10_000 })
        await page.waitForTimeout(1200)
        await page.screenshot({ path: join(OUT!, `${LABEL}-viewer.png`) })
        await page.keyboard.press('ArrowRight')
        await page.waitForTimeout(800)
        await page.screenshot({ path: join(OUT!, `${LABEL}-viewer-next.png`) })
        await page.keyboard.press('Escape')
        await page.waitForTimeout(600)
        // Esc closed the viewer only: the question is still open on the card (not "Not now").
        await expect(box).toHaveCount(0)
        if (CHECK) await expect(c.getByTestId('conductor-card-ask')).toHaveCount(1)
      }
      await c
        .locator('.cr-title, .cr-name')
        .first()
        .click()
        .catch(() => c.click({ position: { x: 120, y: 18 } }))
      await page.waitForTimeout(3500)
      // The agent's own question in its chat (Main's copy starts with "#240 …").
      const chatAsk = page
        .locator('.easy-choices:visible')
        .filter({
          has: page.locator('.easy-choices-q', { hasText: /^Header \+ chat as one card/ })
        })
        .last()
      // Its question is older than the tail drawn first: scroll its chat up to it, like a person.
      const slot = await page.locator('.oa-chat-slot:visible').first().boundingBox()
      for (let i = 0; slot && i < 40 && !(await chatAsk.count()); i++) {
        await page.mouse.move(slot.x + slot.width / 2, slot.y + slot.height / 2)
        await page.mouse.wheel(0, -1200)
        await page.waitForTimeout(250)
      }
      if (await chatAsk.count()) {
        await chatAsk.evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(1800)
        for (const dark of [false, true]) {
          await page.evaluate(
            (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
            dark
          )
          await page.waitForTimeout(600)
          await page.screenshot({
            path: join(OUT!, `${LABEL}-opened-240-${dark ? 'dark' : 'light'}.png`)
          })
        }
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
        console.log('ASK opened-agent pictures', await chatAsk.getByTestId('ask-image').count())
      } else console.log('ASK opened-agent question not rendered')
      await page.keyboard.press('Meta+BracketLeft')
      await page.waitForTimeout(800)
    }

    // Main's relayed copy of #240's question, in the Conductor chat.
    const relayed = page
      .locator('.easy-msg .easy-choices:visible', { hasText: 'Header + chat as one card' })
      .first()
    if (await relayed.count()) {
      // Main's chat stays pinned to its end unless a person scrolls: wheel up until it is in view.
      for (let i = 0; i < 30; i++) {
        const b = await relayed.boundingBox()
        if (b && b.y > 140) break
        await page.mouse.move(900, 600)
        await page.mouse.wheel(0, -500)
        await page.waitForTimeout(250)
      }
      await page.waitForTimeout(1500)
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(600)
        await page.screenshot({
          path: join(OUT!, `${LABEL}-main-relayed-${dark ? 'dark' : 'light'}.png`)
        })
        await relayed.screenshot({
          path: join(OUT!, `${LABEL}-main-relayed-card-${dark ? 'dark' : 'light'}.png`)
        })
      }
      console.log('ASK relayed pictures', await relayed.getByTestId('ask-image').count())
      console.log(
        'ASK relayed layout',
        await relayed.evaluate((el) => {
          const g = el.querySelector('.ask-imgs-grid') as HTMLElement | null
          return {
            choices: Math.round(el.getBoundingClientRect().width),
            grid: g ? Math.round(g.getBoundingClientRect().width) : 0,
            cols: g ? getComputedStyle(g).gridTemplateColumns : '',
            tiles: [...el.querySelectorAll('[data-testid=ask-image]')].map((t) => {
              const r = t.getBoundingClientRect()
              return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}`
            })
          }
        })
      )
    } else console.log('ASK relayed copy not in view')

    // The compact column beside the chat (a page open): the same questions, smaller cards.
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    const browserBtn = page.getByRole('button', { name: 'Browser', exact: true }).first()
    if (await browserBtn.count()) {
      await browserBtn.click()
      await page.waitForTimeout(1500)
      const compact = await facts(
        page,
        asks.map((a) => a.chatId)
      )
      console.log('ASK compact', JSON.stringify(compact))
      await shoot('compact')
    }
  } finally {
    await app.close()
  }
})

interface Facts {
  inAsk: number
  rowH: number
  tileW: number[]
  clipped: number
  dupes: number
  cardH: number
  strip: number
}

async function facts(page: Page, ids: string[]): Promise<Record<string, Facts>> {
  return page.evaluate((list) => {
    const out: Record<string, Facts> = {}
    for (const id of list) {
      const el = [
        ...document.querySelectorAll(`[data-testid=conductor-session][data-chat="${id}"]`)
      ]
        .filter((e) => (e as HTMLElement).offsetParent)
        .pop()
      if (!el) continue
      const r = el.getBoundingClientRect()
      const row = el.querySelector('[data-testid=ask-images] .ask-imgs-grid')
      const tiles = [...el.querySelectorAll('[data-testid=ask-image]')].filter(
        (t) => (t as HTMLElement).offsetParent
      )
      const btns = [...el.querySelectorAll('.easy-choice, .cr-check, .ask-img-more')].filter(
        (t) => (t as HTMLElement).offsetParent
      )
      const clipped = btns.filter((b) => {
        const x = b.getBoundingClientRect()
        return x.right > r.right + 0.5 || x.left < r.left - 0.5 || x.bottom > r.bottom + 0.5
      }).length
      const inAskSrc = new Set(
        [...el.querySelectorAll('[data-testid=ask-image]')].map((t) => t.getAttribute('data-src'))
      )
      // Only what is on screen: the strip is hidden while the question is open.
      const stripSrc = [...el.querySelectorAll('.cr-pics .at-thumb')]
        .filter((t) => (t as HTMLElement).offsetParent)
        .map((t) => t.getAttribute('data-src'))
      const dupes = stripSrc.filter((t) => inAskSrc.has(t)).length
      out[id] = {
        inAsk: tiles.length,
        rowH: row ? Math.round(row.getBoundingClientRect().height) : 0,
        tileW: tiles.map((t) => Math.round(t.getBoundingClientRect().width)),
        clipped,
        dupes,
        cardH: Math.round(r.height),
        strip: stripSrc.length
      }
    }
    return out
  }, ids)
}
