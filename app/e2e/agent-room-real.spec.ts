import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Agents start freely; the Mac decides (2026-12-02). On a COPY of the user's real stores
 * (COVE_PERF_DATA, cloned per run with `cp -c`), launched through quiet-launch.cjs: spawns agents
 * through the real conductor tools against a stand-in claude that streams a step every 700 ms.
 *
 *   1. busy Mac (fake load file): a spawn is held, the receipt says "Mac busy: load X on N cores", the
 *      card says "Queued: Mac busy"; the load drops and it starts by itself.
 *   2. calm Mac: 12 agents working at once, none held (the old cap held the 5th).
 *   3. the 13th is held by the ceiling (12), the receipt and the popover say so; Settings → Advanced
 *      "Most agents working at once" raised to 20 starts it by itself.
 *   4. CPU and RAM of Superagent's own processes while 12 stream (ROOM_SAMPLE_S seconds, default 90).
 *   5. the setting survives a restart.
 *
 * ROOM_SHOTS=<folder> (light and dark pictures + report.json), ROOM_TAG=before|after, ROOM_PROJECT,
 * ROOM_AGENTS (default 12), COVE_APP_OUT for an old build (ROOM_TAG=before records the cap-of-4
 * receipt and does not check). Opt-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ROOM_SHOTS
const TAG = process.env.ROOM_TAG ?? 'after'
const BEFORE = TAG === 'before'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.ROOM_PROJECT ?? 'superagent'
const AGENTS = Number(process.env.ROOM_AGENTS ?? 12)
const SAMPLE_S = Number(process.env.ROOM_SAMPLE_S ?? 90)
const CORES = availableParallelism()

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ROOM_SHOTS')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-room-' + process.pid, model: 'claude-opus-5-5', tools: [] })
let n = 0
let started = false
process.stdin.on('data', () => {
  if (started) return
  started = true
  // A turn that never ends, with a step every 700 ms: the card and the chat re-render live.
  setInterval(() => {
    n++
    const id = 'tu' + n
    out({ type: 'assistant', message: { id: 'm' + process.pid + '-' + n, role: 'assistant', model: 'claude-opus-5-5', content: [
      { type: 'text', text: 'Working on step ' + n + ' of the task.' },
      { type: 'tool_use', id, name: 'Bash', input: { command: 'echo step ' + n, description: 'Run step ' + n } }
    ] } })
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'step ' + n } ] } })
  }, 700)
})
`

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
  const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

/** Superagent's own processes (the app's tree minus the stand-in claudes): % of one core, MB resident. */
function appUse(pid: number, standIns: Set<number>): { cpu: number; mb: number; claudes: number; claudeMb: number } {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((r) => r.length > 4)
  const kids = new Map<number, number[]>()
  for (const r of rows) kids.set(Number(r[1]), [...(kids.get(Number(r[1])) ?? []), Number(r[0])])
  const tree = new Set<number>()
  const walk = (p: number): void => {
    if (tree.has(p)) return
    tree.add(p)
    for (const k of kids.get(p) ?? []) walk(k)
  }
  walk(pid)
  let cpu = 0
  let mb = 0
  let claudes = 0
  let claudeMb = 0
  for (const r of rows) {
    const p = Number(r[0])
    if (!tree.has(p)) continue
    if (r.slice(4).join(' ').includes('cove-room-fake') || standIns.has(p)) {
      claudes++
      claudeMb += Number(r[3]) / 1024
      continue
    }
    cpu += parseFloat(r[2])
    mb += Number(r[3]) / 1024
  }
  return { cpu, mb, claudes, claudeMb }
}

async function launch(data: string, fake: string, loadFile: string, urlFile: string) {
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  return electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_LOAD: loadFile,
      NODE_ENV: 'production'
    }
  })
}

async function ready(page: Page, urlFile: string): Promise<void> {
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 60_000 })
  await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
}

test('real data: agents start while the Mac has room; held for load, ceiling; setting persists', async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-room-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-room-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const loadFile = join(fake, 'load')
  writeFileSync(loadFile, `${CORES * 3.3} ${CORES}`) // busy: over 2.5 ×
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-room-url-')), 'mcp-url.txt')
  mkdirSync(OUT!, { recursive: true })
  const report: Record<string, unknown> = { cores: CORES, tag: TAG }
  const log = (k: string, v: unknown): void => {
    report[k] = v
    console.log(`${TAG} ${k}:`, typeof v === 'string' ? v : JSON.stringify(v))
  }
  let app = await launch(data, fake, loadFile, urlFile)
  try {
    let page: Page = await app.firstWindow()
    await ready(page, urlFile)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    const shoot = async (name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(700)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`), ...(clip ? { clip } : {}) })
      }
    }
    const info = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
      const st = (await window.cove.conductorGet(w.id))!
      return { ws: w.id, chatId: st.chatId, existing: st.sessions.length }
    }, PROJECT)
    wsId = info.ws
    mainId = info.chatId
    log('real agents already in the project', info.existing)
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })

    // 1. A busy Mac holds the spawn, and says why with the real numbers.
    const busyReceipt = await tool('conductor_spawn_session', {
      task: 'ROOM-BUSY: step through the checklist.',
      title: 'Room test busy'
    })
    log('busy receipt', busyReceipt.split('. ').slice(0, 1).join('. '))
    if (!BEFORE) expect(busyReceipt).toMatch(/^Queued: Mac busy: load [\d.]+ on \d+ cores/)
    await page.waitForTimeout(2500)
    const heldRow = (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.sessions.find((s) => s.queued)!
    expect(heldRow, 'the spawn is a queued agent').toBeTruthy()
    log('held card pill', `${heldRow.queuedShort} — ${heldRow.queuedWhy}`)
    if (!BEFORE) expect(heldRow.queuedShort).toBe('Mac busy')
    const heldCard = panel.locator(`[data-testid=conductor-session][data-chat="${heldRow.chatId}"]`)
    if (await heldCard.count()) await heldCard.scrollIntoViewIfNeeded()
    log('held card on screen', (await heldCard.count()) > 0)
    await shoot('1-busy-held')
    // The existing Mac popover: "Waiting to start" with the reason.
    await page.getByTestId('conductor-mac-busy').hover()
    await page.waitForTimeout(600)
    const pop = page.getByTestId('mac-status-pop')
    if (await pop.count()) {
      log('popover reason', (await page.getByTestId('mac-status-why').textContent().catch(() => null)) ?? '(none)')
      const box = (await pop.boundingBox())!
      await shoot('1-busy-popover', { x: Math.max(0, box.x - 60), y: Math.max(0, box.y - 60), width: box.width + 120, height: box.height + 90 })
    }
    await page.mouse.move(700, 700)

    // 1b. The load drops: it starts by itself.
    writeFileSync(loadFile, `4 ${CORES}`)
    await expect
      .poll(async () => (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.sessions.filter((s) => s.queued).length, { timeout: 120_000 })
      .toBe(0)
    log('held agent started by itself when the load dropped', true)

    // 2. Calm Mac: AGENTS working at once, none held.
    const receipts: string[] = []
    for (let i = 2; i <= AGENTS; i++) {
      const r = await tool('conductor_spawn_session', { task: `ROOM-${i}: step through the checklist.`, title: `Room test ${i}` })
      receipts.push(r.split('. ').slice(0, 1).join('. '))
    }
    const held = receipts.filter((r) => r.startsWith('Queued'))
    log('spawn receipts after the first', held.length ? held : `all ${receipts.length} started`)
    if (BEFORE) {
      await page.waitForTimeout(4000)
      await shoot('2-cap-of-4')
      await page.getByTestId('conductor-mac-busy').hover()
      await page.waitForTimeout(600)
      if (await page.getByTestId('mac-status-pop').count()) {
        const box = (await page.getByTestId('mac-status-pop').boundingBox())!
        await shoot('2-cap-popover', { x: Math.max(0, box.x - 60), y: Math.max(0, box.y - 60), width: box.width + 120, height: box.height + 90 })
      }
      writeFileSync(join(OUT!, `${TAG}-report.json`), JSON.stringify(report, null, 2))
      return
    }
    expect(held, 'no spawn is held on a calm Mac with room').toEqual([])
    await expect
      .poll(async () => (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.sessions.filter((s) => s.title.startsWith('Room test') && s.state === 'working').length, { timeout: 60_000 })
      .toBe(AGENTS)
    log('agents working at once', AGENTS)
    await page.waitForTimeout(2500)
    await shoot('2-twelve-working')

    // 3. One more: the ceiling (12) holds it and says so.
    const ceil = await tool('conductor_spawn_session', { task: 'ROOM-CEIL: one more.', title: 'Room test ceiling' })
    log('ceiling receipt', ceil.split('. ').slice(0, 1).join('. '))
    expect(ceil).toMatch(/^Queued: \d+ agents are working, the most at once is 12 \(Settings → Advanced\)/)
    await page.waitForTimeout(2500)
    await page.getByTestId('conductor-mac-busy').hover()
    await page.waitForTimeout(600)
    const box = (await page.getByTestId('mac-status-pop').boundingBox())!
    log('popover reason (ceiling)', (await page.getByTestId('mac-status-why').textContent()) ?? '')
    await shoot('3-ceiling-popover', { x: Math.max(0, box.x - 60), y: Math.max(0, box.y - 60), width: box.width + 120, height: box.height + 90 })
    await page.mouse.move(700, 700)

    // 4. CPU and RAM while AGENTS stream.
    const pid = app.process().pid!
    const cpus: number[] = []
    const mbs: number[] = []
    let last = { claudes: 0, claudeMb: 0 }
    await page.waitForTimeout(15_000) // warm-up
    for (let s = 0; s < SAMPLE_S; s += 3) {
      const u = appUse(pid, new Set())
      cpus.push(u.cpu)
      mbs.push(u.mb)
      last = u
      await page.waitForTimeout(3000)
    }
    const avg = (a: number[]): number => Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10
    log('cpu % of one core, Superagent only (avg / max)', `${avg(cpus)} / ${Math.round(Math.max(...cpus))}`)
    log('ram MB, Superagent only (avg / max)', `${avg(mbs)} / ${Math.round(Math.max(...mbs))}`)
    log('stand-in claudes', `${last.claudes} processes, ${Math.round(last.claudeMb)} MB (a real claude is ~250 MB each)`)

    // 5. Settings → Advanced: the control, then raise it so the held one starts by itself.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'advanced' } })))
    const sel = page.getByTestId('settings-max-agents')
    await expect(sel).toBeVisible({ timeout: 15_000 })
    await expect(sel).toHaveValue('12')
    await sel.scrollIntoViewIfNeeded()
    await shoot('4-settings')
    await sel.selectOption('20')
    await expect(sel).toHaveValue('20')
    await expect
      .poll(async () => (await page.evaluate((ws) => window.cove.conductorGet(ws), wsId))!.sessions.filter((s) => s.queued).length, { timeout: 150_000 })
      .toBe(0)
    log('held at the ceiling started by itself once it was raised to 20', true)
    await page.keyboard.press('Escape')

    // 6. The setting survives a restart.
    await app.close()
    app = await launch(data, fake, loadFile, urlFile)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const after = await page.evaluate(() => window.cove.governorSettings())
    log('governor settings after a restart', after)
    expect(after.maxAgents).toBe(20)
    writeFileSync(join(OUT!, `${TAG}-report.json`), JSON.stringify(report, null, 2))
  } finally {
    await app.close().catch(() => undefined)
  }
})
