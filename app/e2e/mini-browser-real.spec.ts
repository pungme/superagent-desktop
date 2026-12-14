import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { createServer, type Server } from 'http'
import { tmpdir } from 'os'

/**
 * The mini browser on a COPY of the real stores: the project's Conductor with all its agents, one
 * agent opened, and that agent driving the browser through the real browser_* tools. The mini
 * appears in the opened agent, shows the page, keeps the newest message clear, folds (kept per
 * agent), shows its page big in a modal over the Conductor beside the same chat (Esc, the close
 * button or the backdrop bring the Conductor back), fades after the agent stops, and the card shows the
 * browsing hint. It also measures what the pictures cost.
 *
 *   COVE_PERF_DATA=<data_copy folder> MINI_SHOTS=<dir> npx playwright test e2e/mini-browser-real.spec.ts
 *
 * MINI_PROJECT (default wepush). MINI_LIVE=1: a real Claude agent does the browsing (spends tokens;
 * its folder is a scratch one and its session a new one, in the copy); otherwise a stand-in agent
 * calls the same real tools over the app's MCP server. The folder is cloned (`cp -c`), never written.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MINI_SHOTS
const PROJECT = process.env.MINI_PROJECT ?? 'wepush'
const LIVE = process.env.MINI_LIVE === '1'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA (and MINI_SHOTS for pictures)')

/** A stand-in agent: on a message, it browses the test's pages through the app's own MCP tools. */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + Math.random().toString(36).slice(2)
const m = args.indexOf('--mcp-config')
const url = m >= 0 ? JSON.parse(fs.readFileSync(args[m + 1], 'utf8')).mcpServers['cove-browser'].url : ''
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: [] })
const say = (t) => out({ type: 'assistant', session_id: sid, message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
const log = (o) => { if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + '\\n') }
log({ start: sid, url })
let rpcId = 0
const tool = (name, input) => { out({ type: 'assistant', session_id: sid, message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + rpcId, name: 'mcp__cove-browser__' + name, input }] } }); return call(name, input) }
const call = (name, input) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: input } }) }).then((r) => r.text()).then((t) => { log({ name, t: t.slice(0, 200) }); return t }).catch((e) => { log({ name, e: String(e) }); return String(e) })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let buf = ''
process.stdin.on('data', async (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    const pages = /MINIBROWSE/.test(text) ? (text.match(/http:\\/\\/127\\.0\\.0\\.1:\\d+\\/p\\d/g) || []) : []
    if (!pages.length) { say('Nothing to browse.'); out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: sid }); continue }
    say('Opening the pages now.')
    const steps = Number(process.env.FAKE_BROWSE_SECONDS || '200')
    const until = Date.now() + steps * 1000
    let i = 0
    while (Date.now() < until) {
      await tool('browser_navigate', { url: pages[i % pages.length] })
      await wait(1500)
      await tool('browser_read_page', {})
      await wait(2500)
      i++
    }
    say('Looked at ' + pages.length + ' pages.\\n\\nDONE')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid })
  }
})
`

const PAGE = (n: number, color: string, title: string): string => `<!doctype html><html><head>
<title>${title}</title><style>
body{margin:0;font:16px -apple-system,system-ui;background:#f6f7f9;color:#1b1d22}
header{background:${color};color:#fff;padding:22px 40px;font-size:26px;font-weight:700}
main{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;padding:28px 40px}
.c{background:#fff;border-radius:12px;padding:18px;box-shadow:0 1px 3px rgba(0,0,0,.08);height:140px}
.c b{display:block;height:14px;width:60%;background:${color}33;border-radius:4px;margin-bottom:12px}
.c i{display:block;height:10px;background:#e4e6ea;border-radius:4px;margin:8px 0}
</style></head><body><header>${title}</header><main>${Array.from({ length: 9 })
  .map(() => '<div class="c"><b></b><i></i><i></i><i style="width:70%"></i></div>')
  .join('')}</main><a href="/p${(n % 3) + 1}">next</a></body></html>`

function serve(): Promise<{ server: Server; base: string }> {
  const pages: Record<string, string> = {
    '/p1': PAGE(1, '#3b6fe0', 'Creators · Discovery'),
    '/p2': PAGE(2, '#13a07a', 'Invite a creator'),
    '/p3': PAGE(3, '#d0612b', 'Campaign settings')
  }
  return new Promise((done) => {
    const server = createServer((req, res) => {
      const body = pages[req.url ?? ''] ?? pages['/p1']
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => {
      const a = server.address()
      done({ server, base: `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}` })
    })
  })
}

/** CPU % (of one core) of the app's processes over `ms`, in total and by process type. */
async function appCpu(
  app: Awaited<ReturnType<typeof electron.launch>>,
  ms: number
): Promise<{ total: number; byType: Record<string, number> }> {
  const sample = (): Promise<{ pid: number; type: string; cpu: number }[]> =>
    app.evaluate(({ app: a }) =>
      a
        .getAppMetrics()
        .map((m) => ({ pid: m.pid, type: m.type, cpu: m.cpu.cumulativeCPUUsage ?? 0 }))
    )
  const a = await sample()
  await new Promise((r) => setTimeout(r, ms))
  const b = await sample()
  const before = new Map(a.map((x) => [x.pid, x.cpu]))
  const byType: Record<string, number> = {}
  let total = 0
  for (const x of b) {
    // cumulativeCPUUsage is CPU-seconds; over the wall time that is a share of one core.
    const pct = (Math.max(0, x.cpu - (before.get(x.pid) ?? x.cpu)) / (ms / 1000)) * 100
    byType[x.type] = Math.round(((byType[x.type] ?? 0) + pct) * 10) / 10
    total += pct
  }
  return { total: Math.round(total * 10) / 10, byType }
}

test('real data: the mini browser of an agent that browses', async () => {
  test.setTimeout(LIVE ? 900_000 : 720_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-mini-real-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  // The browsing agent: an open one of the project, in a scratch folder, on a new session.
  const pick = sql(
    `select c.id from chats c join workspaces w on w.id = c.workspaceId
     where w.name = '${PROJECT.replace(/'/g, "''")}' and c.conductorParentId is not null
     and c.conductorClosedAt is null order by c.updatedAt desc limit 1 offset 2`
  )
  expect(pick).toBeTruthy()
  const scratch = join(tmp, 'agent')
  mkdirSync(scratch)
  sql(`update chats set cwd = '${scratch}', claudeSessionId = null where id = '${pick}'`)
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    COVE_E2E_QUIET: '1',
    COVE_E2E_PEEK: '1',
    COVE_USER_DATA: data,
    NODE_ENV: 'production'
  }
  // Every agent gets the stand-in; with MINI_LIVE only the picked agent runs the real Claude, so
  // the copy's other agents and its Main never wake a real process in the real project folders.
  writeFileSync(join(tmp, 'fake'), FAKE)
  chmodSync(join(tmp, 'fake'), 0o755)
  const realClaude = LIVE
    ? (process.env.MINI_CLAUDE ?? join(process.env.HOME ?? '', '.local', 'bin', 'claude'))
    : ''
  writeFileSync(
    join(tmp, 'claude'),
    `#!/bin/sh
cfg=""; prev=""
for a in "$@"; do [ "$prev" = "--mcp-config" ] && cfg="$a"; prev="$a"; done
if [ -n "${realClaude}" ] && [ -n "$cfg" ] && grep -q "chat=${pick}" "$cfg"; then exec "${realClaude}" "$@"; fi
exec "${join(tmp, 'fake')}" "$@"
`
  )
  chmodSync(join(tmp, 'claude'), 0o755)
  env.COVE_E2E_CLAUDE_BIN = join(tmp, 'claude')
  env.FAKE_LOG = join(tmp, 'fake.log')
  const { server, base } = await serve()
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({ args: [entry], env })
  const report: Record<string, unknown> = { project: PROJECT, agent: pick, live: LIVE }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.removeItem('cove.miniBrowser.folded')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    const size = (w: number, h = 900): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh),
        [w, h]
      )
    await size(1440)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    // Pictures are taken only while the window is in front; this quiet run keeps it hidden, so
    // COVE_E2E_PEEK lets main take them anyway (unpackaged builds only).
    const theme = async (dark: boolean): Promise<void> => {
      await app.evaluate(({ nativeTheme }, d) => {
        nativeTheme.themeSource = d ? 'dark' : 'light'
      }, dark)
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    }
    const shot = async (name: string): Promise<void> => {
      if (!OUT) return
      for (const dark of [false, true]) {
        await theme(dark)
        const style = await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
        })
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
        await style.evaluate((el) => el.remove())
      }
      await theme(false)
    }

    const ws = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      return tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!.id
    }, PROJECT)
    const rows = page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT })
    await rows.first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const live = await panel.locator('[data-testid=conductor-session]').count()
    report.cardsInList = live
    expect(live).toBeGreaterThanOrEqual(17)

    // Open the agent, then have it browse.
    await panel
      .locator(`[data-testid=conductor-session][data-chat="${pick}"] .cr-open`)
      .first()
      .click()
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${pick}"]:visible`)
    ).toBeVisible({ timeout: 20_000 })
    const docked = page.locator('[data-testid=agent-docked-chat]:visible')
    await expect(docked).toBeVisible({ timeout: 20_000 })
    // Where the opened agent and its mini sit: the pane inside the window's content, the mini
    // inside the pane (2026-12-07, "why does the browser cut?": with Main dragged wide the pane ran
    // ~100px past the window's right edge and took the mini with it).
    type Box = [number, number] | null
    const fits = async (
      w: number
    ): Promise<{ inner: number; content: Box; insp: Box; docked: Box; mini: Box }> => {
      const l = await page.evaluate(() => {
        const r = (sel: string): [number, number] | null => {
          const el = [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.offsetParent)
          const b = el?.getBoundingClientRect()
          return b ? [Math.round(b.left), Math.round(b.right)] : null
        }
        return {
          inner: innerWidth,
          content: r('.content'),
          insp: r('[data-testid=conductor-inspector]'),
          docked: r('[data-testid=agent-docked-chat]'),
          mini: r('[data-testid=agent-docked-chat] [data-testid=mini-browser]')
        }
      })
      report[`fit${w}`] = l
      console.log('FIT', w, JSON.stringify(l))
      if (process.env.MINI_EXPECT_FIT !== '0') {
        const right = Math.min(l.inner, l.content?.[1] ?? l.inner)
        if (l.insp)
          expect(l.insp[1], `pane inside the window at ${w}`).toBeLessThanOrEqual(right + 1)
        if (l.docked)
          expect(l.docked[1], `chat inside the window at ${w}`).toBeLessThanOrEqual(right + 1)
        if (l.mini && l.docked) {
          expect(l.mini[1], `mini inside its chat at ${w}`).toBeLessThanOrEqual(l.docked[1] + 1)
          expect(l.mini[0], `mini inside its chat at ${w}`).toBeGreaterThanOrEqual(l.docked[0] - 1)
        }
      }
      return l
    }
    if (process.env.MINI_LAYOUT_ONLY === '1') {
      // Only where the opened agent sits, at several widths (MINI_WIDTHS); COVE_APP_OUT for an
      // older build with MINI_EXPECT_FIT=0 to record its numbers.
      await page.waitForTimeout(3000)
      const widths = (process.env.MINI_WIDTHS ?? '1440,1300,1200,1100,1000,900')
        .split(',')
        .map((x) => Number(x))
      for (const w of widths) {
        await size(w)
        await page.waitForTimeout(1500)
        if (OUT) await page.screenshot({ path: join(OUT, `layout-${w}.png`) })
        await fits(w)
      }
      return
    }
    const brief = LIVE
      ? `Use your browser tools (Superagent's built-in browser, not curl). Open ${base}/p1, read it, then open ${base}/p2 and ${base}/p3 and read each, then go back to ${base}/p1 and scroll down and up once. Wait about 3 seconds between pages. Then answer in one line which three page titles you saw and end with DONE.`
      : `MINIBROWSE ${base}/p1 ${base}/p2 ${base}/p3`
    await page.evaluate(([id, t]) => void window.cove.conductorSend(id, t), [pick, brief])
    const t0 = Date.now()
    const mini = docked.locator('[data-testid=mini-browser]')
    await expect(mini).toBeVisible({ timeout: LIVE ? 180_000 : 30_000 })
    report.miniAppearedMs = Date.now() - t0
    await page.waitForTimeout(2500)
    report.peekProbe = await page.evaluate(
      async ([w, id]) => {
        const p = await window.cove.browserPeek(`${w}::${id}`, 496).catch((e) => String(e))
        return typeof p === 'object' && p
          ? { url: p.url, title: p.title, jpeg: p.jpeg?.length ?? 0 }
          : p
      },
      [ws, pick]
    )
    console.log('PEEK_PROBE', JSON.stringify(report.peekProbe))
    await expect(mini.locator('[data-testid=mini-browser-shot]')).toBeVisible({ timeout: 20_000 })
    await expect(mini.locator('[data-testid=mini-browser-title]')).toContainText(
      /Creators|Invite|Campaign/,
      { timeout: 20_000 }
    )
    report.title = await mini.locator('[data-testid=mini-browser-title]').innerText()
    // The live signal: "browsing" pill with what the agent does now, gone once it stops.
    const livePill = mini.locator('[data-testid=mini-browser-live]')
    if (!LIVE) {
      await expect(livePill).toBeVisible({ timeout: 10_000 })
      report.liveText = await livePill.innerText()
      expect(report.liveText).toMatch(/Opening a page|Reading the page/)
      await shot('1440-live-signal-active')
      if (process.env.MINI_SIGNAL_ONLY === '1') {
        // Idle: the agent's turn ended, the card is up for a few seconds more, the pill is gone.
        const idle = docked.locator('[data-testid=mini-browser]:not([data-acting])')
        await expect(idle).toHaveCount(1, { timeout: 120_000 })
        await expect(livePill).toHaveCount(0)
        report.idleNoPill = true
        await shot('1440-live-signal-idle')
        return
      }
    }
    await page.waitForTimeout(800)

    // A zoomed page fills the picture (2026-12-11, "why mini browser show like this? weird
    // sizing": App Store Connect, zoomed out, sat shrunk in the top-left of a white picture). The
    // pages' header band is coloured edge to edge: the picture's top-right pixel must be that
    // colour, not white (zoomed out) and the bottom-right must not be cut (zoomed in).
    if (!LIVE) {
      const edges = (): Promise<{ w: number; h: number; tr: number[]; br: number[] } | null> =>
        mini.locator('[data-testid=mini-browser-shot]').evaluate(async (img: HTMLImageElement) => {
          await img.decode().catch(() => {})
          const c = document.createElement('canvas')
          c.width = img.naturalWidth
          c.height = img.naturalHeight
          const g = c.getContext('2d')!
          g.drawImage(img, 0, 0)
          const px = (x: number, y: number): number[] =>
            [...g.getImageData(x, y, 1, 1).data].slice(0, 3)
          return {
            w: c.width,
            h: c.height,
            tr: px(c.width - 3, 3),
            br: px(c.width - 3, c.height - 3)
          }
        })
      const zoomTo = (f: number): Promise<void> =>
        app.evaluate(
          ({ webContents }, [b, z]) => {
            for (const w of webContents.getAllWebContents())
              if (w.getURL().startsWith(b as string)) w.setZoomFactor(z as number)
          },
          [base, f] as [string, number]
        )
      for (const z of [0.67, 1.5, 1]) {
        await zoomTo(z)
        await page.waitForTimeout(4000)
        const e = await edges()
        report[`zoom${z}`] = e
        console.log('ZOOM', z, JSON.stringify(e))
        const white = (p: number[]): boolean => p.every((v) => v > 235)
        expect(e && !white(e.tr), `zoom ${z}: the header reaches the picture's right edge`).toBe(
          true
        )
        if (z === 0.67) await shot('1440-zoomed-out-page')
      }
    }

    // The newest message is never under it: scrolled to the bottom, the last message ends above it.
    const clear = async (): Promise<{ lastBottom: number; miniTop: number }> =>
      page.evaluate(() => {
        const d = document.querySelector('[data-testid=agent-docked-chat]') as HTMLElement
        const sc = [...d.querySelectorAll<HTMLElement>('.easy-scroll')].find((e) => e.offsetParent)!
        sc.scrollTop = sc.scrollHeight
        const msgs = [...sc.querySelectorAll<HTMLElement>('.easy-msg')].filter(
          (e) => e.offsetParent
        )
        const last = msgs[msgs.length - 1]
        const mb = d.querySelector<HTMLElement>('[data-testid=mini-browser]')!
        return {
          lastBottom: Math.round(last?.getBoundingClientRect().bottom ?? 0),
          miniTop: Math.round(mb.getBoundingClientRect().top)
        }
      })
    const c1 = await clear()
    report.clearance = c1
    expect(c1.lastBottom).toBeLessThanOrEqual(c1.miniTop)
    await fits(1440)
    await shot('1440-open-agent-browsing')
    if (LIVE) {
      // The real agent may pause on the web-content guard ("Claude wants to run: sleep 3"): the
      // person allows it for this turn, and it browses on. The mini's titles are recorded.
      // The list's card says it browses, while it does.
      await page.getByTestId('conductor-inspector-back').first().click()
      const liveCard = panel.locator(`[data-testid=conductor-session][data-chat="${pick}"]`).first()
      await expect(liveCard.locator('[data-testid=browsing-hint]')).toBeVisible({ timeout: 10_000 })
      report.cardHint = true
      await page.mouse.move(5, 5)
      await page.waitForTimeout(600)
      await shot('1440-list-card-hint')
      await liveCard.locator('.cr-open').click()
      await expect(docked.locator('[data-testid=mini-browser]')).toBeVisible({ timeout: 15_000 })
      const titles = new Set<string>()
      const trace: string[] = []
      let midShot = false
      for (let i = 0; i < 240; i++) {
        const st = await page.evaluate(() => {
          const d = document.querySelector('[data-testid=agent-docked-chat]')
          const m = d?.querySelector('[data-testid=mini-browser]')
          const t = d?.querySelector('[data-testid=mini-browser-title]')?.textContent ?? ''
          return { m: m ? (m.hasAttribute('data-working') ? 'W' : 'm') : '-', t }
        })
        trace.push(st.m)
        if (st.t) titles.add(st.t)
        const allow = docked.getByRole('button', { name: 'Allow for this turn' })
        if (await allow.isVisible().catch(() => false)) {
          if (!midShot) {
            midShot = true
            await shot('1440-live-permission-with-mini')
          }
          await allow.click().catch(() => {})
        }
        if (titles.size >= 3 && !midShot) {
          midShot = true
          await shot('1440-live-browsing')
        }
        if (st.m === '-' && i > 10) break
        await page.waitForTimeout(1000)
      }
      report.trace = trace.join('')
      report.titlesSeen = [...titles]
      report.agentRow = await page.evaluate(
        async ([w, id]) => {
          const st = await window.cove.conductorGet(w)
          const s = st!.sessions.find((x) => x.chatId === id)!
          return { state: s.state, why: s.stateWhy, latest: s.latest }
        },
        [ws, pick]
      )
      // Gone once it stopped (the loop above ends when the mini has faded).
      await expect(
        page.locator('[data-testid=agent-docked-chat]:visible [data-testid=mini-browser]')
      ).toHaveCount(0, { timeout: 300_000 })
      report.fadedAfterStop = true
      report.reply = (
        await page.locator('[data-testid=agent-docked-chat]:visible .easy-msg').last().innerText()
      ).slice(0, 300)
      await shot('1440-after-stop')
      return
    }

    // CPU while the agent browses: the mini shown and folded, alternating, three rounds each, so
    // the real data's own background work (other agents resuming, git reads) falls on both sides.
    const shownRuns: number[] = []
    const foldedRuns: number[] = []
    const byType: Record<string, Record<string, number>[]> = { shown: [], folded: [] }
    for (let i = 0; i < 3; i++) {
      const s1 = await appCpu(app, 8_000)
      shownRuns.push(s1.total)
      byType.shown.push(s1.byType)
      await docked.locator('[data-testid=mini-browser-fold]').click()
      await page.waitForTimeout(4_500) // the parked page lets go 4 s after the last picture
      const f1 = await appCpu(app, 8_000)
      foldedRuns.push(f1.total)
      byType.folded.push(f1.byType)
      await docked.locator('[data-testid=mini-browser-unfold]').click()
      await page.waitForTimeout(500)
    }
    const median = (xs: number[]): number => [...xs].sort((x, y) => x - y)[1]
    report.cpu = {
      shown: shownRuns,
      folded: foldedRuns,
      shownMedian: median(shownRuns),
      foldedMedian: median(foldedRuns),
      byType
    }
    await docked.locator('[data-testid=mini-browser-fold]').click()
    await expect(docked.locator('[data-testid=mini-browser][data-folded]')).toBeVisible()
    await shot('1440-folded')
    // Kept per agent: another agent and back, still folded.
    const other = await page.evaluate(
      async ([w, id]) =>
        (await window.cove.conductorGet(w))!.sessions.find(
          (s) => s.status !== 'closed' && s.chatId !== id
        )!.chatId,
      [ws, pick]
    )
    const chip = (id: string): ReturnType<typeof page.locator> =>
      page.locator(`.cd-view:not(.cd-out) [data-testid=fleet-chip][data-chat="${id}"]`).first()
    await chip(other).click()
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${other}"]:visible`)
    ).toBeVisible({ timeout: 10_000 })
    await chip(pick).click()
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${pick}"]:visible`)
    ).toBeVisible({ timeout: 10_000 })
    await expect(docked.locator('[data-testid=mini-browser][data-folded]')).toBeVisible({
      timeout: 10_000
    })
    expect(await page.evaluate(() => localStorage.getItem('cove.miniBrowser.folded'))).toContain(
      pick
    )
    await docked.locator('[data-testid=mini-browser-unfold]').click()
    await expect(docked.locator('[data-testid=mini-browser-shot]')).toBeVisible({ timeout: 10_000 })

    // Narrow windows: the mini shrinks with the chat and stays clear of the newest message.
    for (const w of [1300, 1100, 1000, 900]) {
      await size(w)
      await page.waitForTimeout(900)
      if (await docked.locator('[data-testid=mini-browser]').isVisible()) {
        const c = await clear()
        report[`clearance${w}`] = c
        expect(c.lastBottom).toBeLessThanOrEqual(c.miniTop)
      }
      await fits(w)
      await shot(`${w}-open-agent-browsing`)
    }
    await size(1440)
    await page.waitForTimeout(600)

    // The list's card says it browses.
    await page.getByTestId('conductor-inspector-back').first().click()
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${pick}"]`).first()
    await expect(card.locator('[data-testid=browsing-hint]')).toBeVisible({ timeout: 10_000 })
    await card.scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.waitForTimeout(600)
    await shot('1440-list-card-hint')
    if (OUT)
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(300)
        await card.screenshot({ path: join(OUT, `card-hint-${dark ? 'dark' : 'light'}.png`) })
      }
    await theme(false)

    // Back in, click the mini: its page big in a modal over the Conductor, beside the same chat
    // (2026-12-14, "it should not go to the single agent view, it should just open big browser").
    await card.locator('.cr-open').evaluate((el) => (el as HTMLElement).click())
    await expect(docked.locator('[data-testid=mini-browser-open]')).toBeVisible({ timeout: 15_000 })
    // A mark on the mounted chat: still the same element afterwards (never remounted, never a
    // second copy).
    await page.evaluate(() => {
      const d = [...document.querySelectorAll<HTMLElement>('[data-testid=agent-docked-chat]')].find(
        (e) => e.offsetParent
      )!
      d.querySelector<HTMLElement>('.easy-transcript')!.dataset.e2eMark = 'same'
    })
    // Page views on screen (parked ones sit off the window's edge and are left out).
    const pageViews = (): Promise<{ url: string; x: number; y: number; w: number; h: number }[]> =>
      app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const [cw, ch] = win.getContentSize()
        return (win.contentView.children as Electron.WebContentsView[])
          .filter((v) => v.webContents && v.getVisible())
          .map((v) => ({ url: v.webContents.getURL(), b: v.getBounds() }))
          .filter(
            (v) =>
              /^https?:/.test(v.url) &&
              v.b.width > 2 &&
              v.b.x >= 0 &&
              v.b.y >= 0 &&
              v.b.x + 40 < cw &&
              v.b.y + 40 < ch
          )
          .map((v) => ({ url: v.url, x: v.b.x, y: v.b.y, w: v.b.width, h: v.b.height }))
      })
    report.viewsBeforeBig = await pageViews()
    const dockedCount = await page.locator('[data-testid=agent-docked-chat]').count()
    await docked.locator('[data-testid=mini-browser-open]').click()
    const big = page.locator('.workspace-view.dock-big')
    await expect(big).toHaveCount(1, { timeout: 5_000 })
    await expect(page.getByTestId('dock-big-head')).toBeVisible()
    await expect(page.getByTestId('dock-big-backdrop')).toBeVisible()
    await expect(big.locator('.easy-transcript[data-e2e-mark=same]')).toHaveCount(1)
    await expect(page.locator('[data-testid=agent-docked-chat]')).toHaveCount(dockedCount)
    await expect(big.locator('[data-testid=mini-browser]')).toHaveCount(0, { timeout: 3_000 })
    // Still the Conductor: its panel and Main's header stay, the agent stays opened in the list.
    await expect(panel).toHaveCount(1)
    await expect(page.locator('[data-testid=conductor-mainhead]:visible')).toHaveCount(1)
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${pick}"]:visible`)
    ).toHaveCount(1)
    report.bigOpensInConductor = true

    // Esc: back to the Conductor as it was, the agent still open with its mini.
    await page.keyboard.press('Escape')
    await expect(big).toHaveCount(0, { timeout: 3_000 })
    await expect(page.getByTestId('dock-big-backdrop')).toHaveCount(0)
    await expect(docked.locator('.easy-transcript[data-e2e-mark=same]')).toHaveCount(1)
    await expect(docked.locator('[data-testid=mini-browser-open]')).toBeVisible({ timeout: 10_000 })
    report.escBack = true
    // The close button brings it back too, and so does a click on the backdrop.
    await docked.locator('[data-testid=mini-browser-open]').click()
    await expect(big).toHaveCount(1, { timeout: 5_000 })
    await page.getByTestId('dock-big-close').click()
    await expect(big).toHaveCount(0, { timeout: 3_000 })
    await expect(docked.locator('[data-testid=mini-browser-open]')).toBeVisible({ timeout: 10_000 })
    await docked.locator('[data-testid=mini-browser-open]').click()
    await expect(big).toHaveCount(1, { timeout: 5_000 })
    const mb = await big.boundingBox()
    await page.mouse.click(mb!.x - 6, mb!.y + mb!.height / 2)
    await expect(big).toHaveCount(0, { timeout: 3_000 })
    report.closeButtonAndBackdrop = true
    // The – still folds it, and the pill unfolds it.
    await docked.locator('[data-testid=mini-browser-fold]').click()
    await expect(docked.locator('[data-testid=mini-browser-unfold]')).toBeVisible()
    await docked.locator('[data-testid=mini-browser-unfold]').click()
    await expect(docked.locator('[data-testid=mini-browser-open]')).toBeVisible()
    report.foldStillWorks = true

    const savedMode = await page.evaluate(
      (id) => localStorage.getItem(`viewport:${id}`),
      `${ws}::${pick}`
    )
    report.savedViewport = savedMode
    // Open it again and leave it open. This quiet run's window is never focused, so main's focus
    // guard keeps every page out of the window while the agent browses (with the app in front,
    // as for the person, it attaches at once); the page comes in once the agent pauses.
    await docked.locator('[data-testid=mini-browser-open]').click()
    await expect(big).toHaveCount(1, { timeout: 5_000 })
    // The stand-in's turn over (it ends "Looked at 3 pages."): the guard lets the page in for good.
    await expect(big.getByText(/Looked at \d+ pages/).first()).toBeVisible({ timeout: 280_000 })
    await expect
      .poll(async () => (await pageViews()).length, { timeout: 30_000, intervals: [1000] })
      .toBe(1)
    await page.waitForTimeout(3000)
    expect((await pageViews()).length).toBe(1)
    await page.waitForTimeout(1200)
    const host = await big.locator('.browser-host').first().boundingBox()
    const modal = await big.boundingBox()
    const chatCol = await big.locator('.split-side-chat').boundingBox()
    const views = await pageViews()
    report.big = { modal, host, chatCol, views }
    console.log('BIG', JSON.stringify(report.big))
    // The page is a native view: one on screen, inside the modal's browser host, left of the chat.
    // Over the whole window, sidebar too: the page gets the width.
    expect(modal!.x).toBeLessThan(20)
    expect(modal!.width).toBeGreaterThan(1380)
    expect(views.length).toBe(1)
    expect(views[0].url).toMatch(/127\.0\.0\.1/)
    expect(host).toBeTruthy()
    // Inside the page area (a pane in a device or fitted viewport sits centred in it).
    const inside = (
      v: { x: number; y: number; w: number; h: number },
      h: { x: number; y: number; width: number; height: number }
    ): boolean =>
      v.x >= h.x - 2 &&
      v.y >= h.y - 2 &&
      v.x + v.w <= h.x + h.width + 2 &&
      v.y + v.h <= h.y + h.height + 2
    expect(inside(views[0], host!)).toBe(true)
    expect(views[0].x + views[0].w).toBeLessThanOrEqual(chatCol!.x + 2)
    // Fill mode while big: the page is the whole page area, no bands above or below, and the
    // address bar sits right under the tab row (no device card in the middle).
    const fills = (
      v: { x: number; y: number; w: number; h: number },
      h: { x: number; y: number; width: number; height: number }
    ): boolean =>
      Math.abs(v.x - h.x) <= 2 &&
      Math.abs(v.y - h.y) <= 2 &&
      Math.abs(v.w - h.width) <= 3 &&
      Math.abs(v.h - h.height) <= 3
    expect(fills(views[0], host!)).toBe(true)
    const bar = await big.locator('.browser-toolbar').first().boundingBox()
    report.bigBar = bar
    expect(bar!.y).toBeLessThan(modal!.y + 120)
    expect(host!.y - (bar!.y + bar!.height)).toBeLessThan(24)
    // Compact top bar: the address dominates the toolbar, and the chrome above the page is slim.
    const addr = await big.locator('.browser-address').first().boundingBox()
    report.bigAddress = addr
    report.bigChrome = host!.y - modal!.y
    expect(bar!.height).toBeLessThanOrEqual(34)
    expect(addr!.width / bar!.width).toBeGreaterThan(0.5)
    expect(host!.y - modal!.y).toBeLessThan(96)
    // The layers as one picture (a page screenshot shows no native view): the HTML, then each
    // visible view at its place. Composed by scripts/_compose-layers.py.
    const layers = async (name: string): Promise<void> => {
      if (!OUT) return
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(500)
        const style = await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
        })
        await page.waitForTimeout(350)
        // The window's HTML, then the page where its view sits. A hidden test window's view
        // captures blank, so the page comes from the app's own peek (the mini's picture path).
        const parts = await app.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          const out: { png: string; x: number; y: number; w: number; h: number }[] = []
          const sz = win.getContentSize()
          const main = await win.webContents.capturePage()
          out.push({ png: main.toPNG().toString('base64'), x: 0, y: 0, w: sz[0], h: sz[1] })
          return out
        })
        const pageShots = await app.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          const [cw, ch] = win.getContentSize()
          const out: { png: string; x: number; y: number; w: number; h: number }[] = []
          for (const v of win.contentView.children as Electron.WebContentsView[]) {
            const wc = v.webContents
            if (!wc || !v.getVisible() || !/^https?:/.test(wc.getURL())) continue
            const b = v.getBounds()
            if (b.width < 2 || b.x < 0 || b.y < 0 || b.x + 40 > cw || b.y + 40 > ch) continue
            const dbg = wc.debugger
            const mine = !dbg.isAttached()
            try {
              if (mine) dbg.attach('1.3')
              const r = (await dbg.sendCommand('Page.captureScreenshot', {
                format: 'png',
                captureBeyondViewport: false
              })) as { data: string }
              out.push({ png: r.data, x: b.x, y: b.y, w: b.width, h: b.height })
            } catch {
              const img = await wc.capturePage()
              out.push({
                png: img.toPNG().toString('base64'),
                x: b.x,
                y: b.y,
                w: b.width,
                h: b.height
              })
            } finally {
              if (mine && dbg.isAttached()) dbg.detach()
            }
          }
          return out
        })
        parts.push(...pageShots)
        await style.evaluate((el) => el.remove())
        writeFileSync(
          join(OUT, `${name}-${dark ? 'dark' : 'light'}.layers.json`),
          JSON.stringify(parts)
        )
      }
      await theme(false)
    }
    await layers('1440-big-browser')
    for (const w of [1100, 900]) {
      await size(w)
      await page.waitForTimeout(1500)
      const v = await pageViews()
      const h2 = await big.locator('.browser-host').first().boundingBox()
      const c2 = await big.locator('.split-side-chat').boundingBox()
      const bar2 = await big.locator('.browser-toolbar').first().boundingBox()
      const addr2 = await big.locator('.browser-address').first().boundingBox()
      report[`big${w}`] = { views: v, host: h2, chat: c2, bar: bar2, address: addr2 }
      expect(addr2!.width / bar2!.width).toBeGreaterThan(0.5)
      console.log('BIG', w, JSON.stringify(report[`big${w}`]))
      expect(v.length).toBe(1)
      expect(inside(v[0], h2!)).toBe(true)
      expect(fills(v[0], h2!)).toBe(true)
      expect(v[0].x + v[0].w).toBeLessThanOrEqual(c2!.x + 2)
      await layers(`${w}-big-browser`)
    }
    await size(1440)
    await page.waitForTimeout(800)
    report.bigProbe = {
      preload: await page.evaluate(() => typeof window.cove.browserBig),
      ipc: await app.evaluate(({ ipcMain }) => ipcMain.listenerCount('browser:big')),
      log: existsSync(join(data, 'pane-debug.log'))
        ? readFileSync(join(data, 'pane-debug.log'), 'utf8')
            .split('\n')
            .filter((l) => / big /.test(l))
            .slice(-6)
        : []
    }
    console.log('BIGPROBE', JSON.stringify(report.bigProbe))
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const [cw, ch] = win.getContentSize()
      // The page on screen, not a pane parked at the window's corner.
      const v = (win.contentView.children as Electron.WebContentsView[]).find((x) => {
        if (!x.webContents || !x.getVisible() || !/^https?:/.test(x.webContents.getURL()))
          return false
        const b = x.getBounds()
        return b.width > 2 && b.x >= 0 && b.y >= 0 && b.x + 40 < cw && b.y + 40 < ch
      })!
      // A key typed into the page reaches main as the page's before-input-event (sendInputEvent
      // skips that event, so the test emits it as a real key would arrive).
      let stopped = false
      v.webContents.emit(
        'before-input-event',
        { preventDefault: () => (stopped = true) },
        {
          type: 'keyDown',
          key: 'Escape',
          code: 'Escape',
          meta: false,
          control: false,
          alt: false,
          shift: false
        }
      )
      if (!stopped)
        throw new Error(
          `Esc on the page was not taken: listeners=${v.webContents.listenerCount('before-input-event')}`
        )
    })
    await expect(big).toHaveCount(0, { timeout: 3_000 })
    report.escFromPage = true
    await page.waitForTimeout(800)
    expect(await pageViews()).toEqual([])
    expect(
      await page.evaluate((id) => localStorage.getItem(`viewport:${id}`), `${ws}::${pick}`)
    ).toBe(savedMode)
    await expect(docked.locator('.easy-transcript[data-e2e-mark=same]')).toHaveCount(1)
    report.escBackNoPage = true
    await layers('1440-after-esc')

    // When the agent stops, the mini fades out.
    await page.keyboard.press('Escape')
    await rows.first().locator('.sidebar-conductor-name').click()
    await panel
      .locator(`[data-testid=conductor-session][data-chat="${pick}"] .cr-open`)
      .first()
      .click()
    await expect(
      page.locator('[data-testid=agent-docked-chat]:visible [data-testid=mini-browser]')
    ).toHaveCount(0, {
      timeout: LIVE ? 300_000 : 240_000
    })
    report.fadedAfterStop = true
    report.cpuAfterPct = await appCpu(app, 10_000)
    await shot('1440-after-stop')
  } finally {
    console.log('MINI_REPORT', JSON.stringify(report))
    if (existsSync(join(tmp, 'fake.log')))
      console.log('FAKE_LOG', readFileSync(join(tmp, 'fake.log'), 'utf8').slice(0, 3000))
    if (OUT) writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2))
    await app.close().catch(() => {})
    server.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
