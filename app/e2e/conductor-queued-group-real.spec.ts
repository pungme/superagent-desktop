import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * A held agent shows in the agents list, on a COPY of the user's real stores. 2026-12-21, "the
 * queue doesnt show up here?": the header said "Mac busy · 2 agents waiting" and "Agents 18", but
 * the held agent (#570, waiting for the load to drop) was in none of the groups. Opt-in:
 *   COVE_PERF_DATA=… QUEUED_SHOTS=<dir> [QUEUED_TAG=after|before] [QUEUED_PROJECT=superagent] [QUEUED_MAIN=…]
 *   npx playwright test e2e/conductor-queued-group-real.spec.ts
 * A fake load (COVE_E2E_LOAD, "89 18") makes the Mac busy; one agent is started through the
 * Conductor's own tool, so it is held like #570. Checks (after): a "Queued" group label with the
 * held card under it, the card says "Starts when the Mac is less busy" with Start now, the list
 * holds as many cards as the header counts, in a wide (1440) and narrow (1000) window and the
 * compact column. Pictures light and dark. Start now then starts it and the group goes.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.QUEUED_SHOTS
const TAG = process.env.QUEUED_TAG ?? 'after'
const PROJECT = process.env.QUEUED_PROJECT ?? 'superagent'
const MAIN = process.env.QUEUED_MAIN ?? join(__dirname, '..', 'out', 'main', 'index.js')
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

async function tool(
  url: string,
  ws: string,
  chat: string,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  const res = await fetch(`${url}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(chat)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  })
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and QUEUED_SHOTS')

type Seen = {
  labels: string[]
  cards: number
  headerCount: number | null
  heldSection: string | null
  heldText: string
  startNow: boolean
}

async function seen(page: Page, sel: string, id: string): Promise<Seen> {
  return page.evaluate(
    ([s, t]) => {
      const list = document.querySelector(s) as HTMLElement
      const tree = list.querySelector('.cd-tree.cards') as HTMLElement
      const kids = [...tree.children] as HTMLElement[]
      const labels = kids
        .filter((k) => k.classList.contains('cr-grp-label'))
        .map((k) => (k.textContent ?? '').trim())
      const cards = kids.filter((k) => k.classList.contains('cr'))
      const held = cards.find((c) => c.dataset.chat === t)
      let sec: string | null = null
      if (held) {
        let el = held.previousElementSibling
        while (el && !el.classList.contains('cr-grp-label')) el = el.previousElementSibling
        sec = el ? (el.textContent ?? '').trim() : '(no label)'
      }
      const count = list.querySelector('.cd-h2-count, .cd-count, .cd-h2 em')?.textContent ?? ''
      return {
        labels,
        cards: cards.length,
        headerCount: /\d+/.test(count) ? Number(count.match(/\d+/)![0]) : null,
        heldSection: sec,
        heldText: (held?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 200),
        startNow: !!held?.querySelector('[data-testid=conductor-held-start]')
      }
    },
    [sel, id] as const
  )
}

test('real data: a held agent sits in a Queued group with Start now', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-queued-data-'))
  execFileSync('cp', ['-c', join(DATA!, 'cove.db'), join(DATA!, 'transcripts.sqlite'), data])
  const fake = mkdtempSync(join(tmpdir(), 'cove-queued-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const loadFile = join(fake, 'load')
  writeFileSync(loadFile, '89 18')
  const urlFile = join(fake, 'mcp-url.txt')
  const app = await electron.launch({
    args: [MAIN, '--force-device-scale-factor=2'],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_LOAD: loadFile,
      NODE_ENV: 'production'
    }
  })
  const out = join(OUT!, TAG)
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
    // The main window by its page (another window may exist), and an answer so nothing waits on
    // a bare promise ("Resulting promise was garbage collected" on a busy Mac).
    const size = async (w: number, h: number, tries = 3): Promise<void> => {
      for (let i = 1; ; i++)
        try {
          await sizeOnce(w, h)
          return
        } catch (e) {
          if (i >= tries) throw e
          await page.waitForTimeout(500)
        }
    }
    const sizeOnce = async (w: number, h: number): Promise<void> => {
      await app.evaluate(
        ({ BrowserWindow }, [a, b]) => {
          const win =
            BrowserWindow.getAllWindows().find((x) => x.isVisible()) ??
            BrowserWindow.getAllWindows()[0]
          win.setSize(a, b)
          return true
        },
        [w, h]
      )
    }
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const url = readFileSync(urlFile, 'utf8').trim()
    const theme = async (dark: boolean): Promise<void> => {
      await page.evaluate((d) => {
        const s = (
          window as unknown as { __store: { getState: () => { setTheme: (t: string) => void } } }
        ).__store
        s.getState().setTheme(d ? 'dark' : 'light')
      }, dark)
      await page.waitForTimeout(350)
    }

    // The project's Main, and one agent started while the Mac is busy: held, like #570.
    const ids = await page.evaluate(async (p) => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === p)!
      const st = await window.cove.conductorGet(ws.id)
      return { ws: ws.id, main: st!.chatId }
    }, PROJECT)
    const said = await tool(url, ids.ws, ids.main, 'conductor_spawn_session', {
      task: 'QUEUED-CHECK: look at the toolbar tabs once the Mac has room.',
      title: 'Queued check'
    })
    log.spawn = said
    expect(said).toMatch(/^Queued/)
    const ticket = Number(said.match(/#(\d+)/)![1])
    const heldId = said.match(/\(id ([0-9a-f-]+)\)/)![1]
    log.ticket = ticket

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    const compact = page.locator('[data-testid=conductor-compact]:visible').first()
    if (await compact.isVisible())
      await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await page.waitForTimeout(2000)
    await page.evaluate(() => {
      const l = [...document.querySelectorAll('.split-main.conductor .cd-list.cards')].find(
        (e) => (e as HTMLElement).getBoundingClientRect().width > 0
      )
      l?.setAttribute('data-q', 'full')
    })
    const FULL = '[data-q=full]'
    const head = page.locator(`${FULL} .cd-listhead`).first()
    log.header = (await head.textContent())?.replace(/\s+/g, ' ')

    for (const [w, h, name] of [
      [1440, 900, 'wide'],
      [1000, 760, 'narrow']
    ] as const) {
      await size(w, h)
      await page.waitForTimeout(1000)
      await page.evaluate((s) => ((document.querySelector(s) as HTMLElement).scrollTop = 0), FULL)
      await page.waitForTimeout(400)
      const g = await seen(page, FULL, heldId)
      log[name] = g
      // The Queued section itself: its label and the held card, mid-view.
      const qLabel = page.locator(`${FULL} .cr-grp-label.queued`).first()
      if (await qLabel.count()) {
        await page.evaluate((s2) => {
          const l = document.querySelector(`${s2} .cr-grp-label.queued`) as HTMLElement
          const list = document.querySelector(s2) as HTMLElement
          list.scrollTop += l.getBoundingClientRect().top - list.getBoundingClientRect().top - 140
        }, FULL)
        await page.waitForTimeout(500)
        const qb = (await qLabel.boundingBox())!
        const fb = (await page.locator(FULL).boundingBox())!
        for (const dark of [false, true]) {
          await theme(dark)
          await page.screenshot({
            path: join(out, `${name}-queued-${dark ? 'dark' : 'light'}.png`),
            clip: {
              x: Math.round(fb.x),
              y: Math.round(qb.y - 90),
              width: Math.round(fb.width),
              height: 300
            }
          })
        }
        await theme(false)
        await page.evaluate(
          (s2) => ((document.querySelector(s2) as HTMLElement).scrollTop = 0),
          FULL
        )
        await page.waitForTimeout(300)
      }
      const lb = (await page.locator(FULL).boundingBox())!
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({
          path: join(out, `${name}-${dark ? 'dark' : 'light'}.png`),
          clip: {
            x: Math.round(lb.x),
            y: Math.round(lb.y),
            width: Math.round(lb.width),
            height: Math.round(Math.min(lb.height, 620))
          }
        })
      }
      await theme(false)
      if (after) {
        expect(g.heldSection, `${name}: held agent's group`).toMatch(/^Queued\s*1/i)
        expect(g.heldText).toContain('Starts when the Mac is less busy')
        expect(g.startNow).toBe(true)
        expect(g.headerCount, `${name}: header count = cards listed`).toBe(g.cards)
      }
    }

    // The compact column, beside the browser.
    await size(1440, 900)
    await page
      .getByRole('button', { name: 'Browser', exact: true })
      .first()
      .click()
      .catch(() => {})
    await page.waitForTimeout(1500)
    if (await compact.isVisible()) {
      const C = await compact.boundingBox()
      const txt = (await compact.textContent()) ?? ''
      log.compactHasHeld = (await compact.locator(`[data-chat="${heldId}"]`).count()) > 0
      log.compactQueuedLabel = /Queued/.test(txt)
      for (const dark of [false, true]) {
        await theme(dark)
        await page.screenshot({
          path: join(out, `compact-${dark ? 'dark' : 'light'}.png`),
          clip: {
            x: Math.round(C!.x),
            y: Math.round(C!.y),
            width: Math.round(C!.width),
            height: Math.round(Math.min(C!.height, 620))
          }
        })
      }
      await theme(false)
      if (after) expect(log.compactHasHeld).toBe(true)
      await page
        .getByRole('button', { name: 'Browser', exact: true })
        .first()
        .click()
        .catch(() => {})
      await page.waitForTimeout(1200)
    }

    // Start now: it starts in place and the Queued group goes.
    if (after) {
      await page.evaluate(() => {
        const l = [...document.querySelectorAll('.split-main.conductor .cd-list.cards')].find(
          (e) => (e as HTMLElement).getBoundingClientRect().width > 0
        )
        for (const e of document.querySelectorAll('[data-q=full]')) e.removeAttribute('data-q')
        l?.setAttribute('data-q', 'full')
      })
      const start = page.locator(`${FULL} [data-testid=conductor-held-start]`).first()
      await start.scrollIntoViewIfNeeded()
      log.startBox = await start.boundingBox()
      // Visible at rest (never only under the pointer), and a real click reaches it.
      await expect(start).toBeVisible()
      await start.click({ timeout: 10_000 })
      // It starts in place: no longer held, and no Queued label once the list is drawn again.
      await expect
        .poll(
          async () =>
            (await page.evaluate((ws) => window.cove.conductorGet(ws), ids.ws))!.sessions.find(
              (x) => x.chatId === heldId
            )?.queued ?? false,
          { timeout: 20_000 }
        )
        .toBe(false)
      await page.waitForTimeout(1500)
      log.afterStart = await page.evaluate(() =>
        [...document.querySelectorAll('.split-main.conductor .cd-list.cards .cr-grp-label')]
          .filter((e) => (e as HTMLElement).getBoundingClientRect().width > 0)
          .map((e) => (e.textContent ?? '').trim())
      )
      expect((log.afterStart as string[]).some((l) => /^Queued/.test(l))).toBe(false)
    }
  } finally {
    writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2))
    await app.close()
  }
})
