import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Ready to check is the Conductor's queue, not the person's (2026-12-18, "dont ask user to check unless
 * user is really needed. conductor should default to be the one who is checking it"; the picture: 40
 * agents piled up in Ready to check). On a CLONE of the real stores (COVE_PERF_DATA, cp -c of a
 * data_copy; this spec only reads it with sqlite3 -readonly):
 *
 *   COVE_PERF_DATA=<clone> RCHECK_SHOTS=<dir> [RCHECK_PROJECT=opencrew] npx playwright test e2e/ready-check-real.spec.ts
 *
 * 1. The watcher hands Main the backlog a few at a time ("[Superagent] Check these 3 agents…"), never all.
 * 2. conductor_check_result over the real MCP endpoint: a pass becomes Done or ONE line for the person
 *    ("Your go to land it: checked, N commits off main…"); a fail goes back to the agent with what failed.
 * 3. The next batch fills only the room left (one is still in flight), and never names a settled agent.
 * A stand-in claude answers for every agent, so nothing real runs in the copy's folders.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RCHECK_SHOTS
const PROJECT = process.env.RCHECK_PROJECT ?? 'opencrew'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 1500)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and RCHECK_SHOTS')

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(`${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const text = await res.text()
  const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
  const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

/** The batches Main got so far, read from the clone (read-only). */
function batches(): string[] {
  const out = execFileSync('/usr/bin/sqlite3', [
    '-readonly',
    '-json',
    join(DATA!, 'cove.db'),
    `SELECT data FROM chat_events WHERE chatId='${mainId}' AND kind='user' AND data LIKE '%[Superagent] Check th%' ORDER BY seq`
  ]).toString()
  return out.trim() ? (JSON.parse(out) as { data: string }[]).map((r) => (JSON.parse(r.data) as { text: string }).text) : []
}
const ticketsIn = (text: string): number[] =>
  [...text.split('\n\n')[1].matchAll(/^#(\d+) "/gm)].map((m) => Number(m[1]))

test('real data: Ready to check is checked by the Conductor, a few at a time', async () => {
  test.setTimeout(360_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-rcheck-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-rcheck-url-')), 'mcp-url.txt')
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_WATCH_MS: '4000',
      COVE_E2E_READY_EVERY_MS: '20000',
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const report: string[] = []
  const say = (l: string): void => {
    console.log(l)
    report.push(l)
  }
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      for (const k of Object.keys(localStorage)) if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const read = (): Promise<{ ws: string; chatId: string; sessions: { ticket: number; title: string; state: string; why: string; note: string; closed: boolean }[] }> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return {
          ws: w.id,
          chatId: st.chatId,
          sessions: st.sessions.map((s) => ({
            ticket: s.ticket as number,
            title: s.title,
            state: String(s.state),
            why: s.stateWhy ?? '',
            note: (s as { hand?: { note?: string } }).hand?.note ?? '',
            closed: s.status === 'closed'
          }))
        }
      }, PROJECT) as never
    const info0 = await read()
    wsId = info0.ws
    mainId = info0.chatId
    const count = (s: { state: string; closed: boolean }[], st: string): number => s.filter((x) => !x.closed && x.state === st).length
    const ready0 = count(info0.sessions, 'ready')
    say(`BEFORE ${PROJECT}: ready ${ready0}, open ${info0.sessions.filter((s) => !s.closed).length}`)
    expect(ready0).toBeGreaterThanOrEqual(17)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await app.evaluate(({ nativeTheme }, d) => (nativeTheme.themeSource = d ? 'dark' : 'light'), dark)
        await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
        await page.waitForTimeout(900)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    await shoot('1-before')

    // 1. The first batch: a few, not the pile.
    await expect.poll(() => batches().length, { timeout: 90_000, intervals: [2000] }).toBeGreaterThanOrEqual(1)
    mcpUrl = readFileSync(urlFile, 'utf8').trim()
    const first = batches()[0]
    const t1 = ticketsIn(first)
    say(`BATCH 1: ${t1.map((t) => `#${t}`).join(', ')}`)
    say(first.split('\n\n').slice(0, 2).join('\n\n'))
    expect(t1.length).toBe(3)
    // The rest waits its turn (an agent with a message it has not taken up is not counted).
    const left = Number(/; (\d+) more after these/.exec(first)?.[1])
    expect(left).toBeGreaterThanOrEqual(ready0 - 6)
    // Nothing more while three are in flight.
    await page.waitForTimeout(12_000)
    expect(batches().length).toBe(1)

    // 2. Main records what it found.
    const pass = await tool('conductor_check_result', {
      ticket: t1[0],
      passed: true,
      checked: 'e2e: its report, the done check and git (stand-in for a real check)'
    })
    say(`PASS #${t1[0]}: ${pass}`)
    const fail = await tool('conductor_check_result', {
      ticket: t1[1],
      passed: false,
      checked: 'e2e: its screenshots',
      failed: 'e2e stand-in: the dark screenshot is missing'
    })
    say(`FAIL #${t1[1]}: ${fail}`)
    expect(fail).toMatch(/sent back/i)
    // A pass on work still off main: one line with the person's go, never Ready to check.
    const land = await tool('conductor_check_result', {
      ticket: t1[2],
      passed: true,
      checked: 'e2e: its report and git (stand-in for a real check)'
    })
    say(`PASS #${t1[2]}: ${land}`)
    await page.waitForTimeout(3000)
    const mid = await read()
    const p = mid.sessions.find((s) => s.ticket === t1[0])!
    const f = mid.sessions.find((s) => s.ticket === t1[1])!
    say(`#${t1[0]} now: ${p.state} · ${p.why}${p.note ? ` (note: ${p.note})` : ''}`)
    say(`#${t1[1]} now: ${f.state} · ${f.why}`)
    const l = mid.sessions.find((s) => s.ticket === t1[2])!
    say(`#${t1[2]} now: ${l.state} · ${l.why}${l.note ? ` (note: ${l.note})` : ''}`)
    expect(l.state).not.toBe('ready')
    expect(p.state === 'done' || /^Your (?:go|part)\b/.test(p.why)).toBe(true)
    expect(p.state).not.toBe('ready')
    expect(f.state).not.toBe('ready')
    // The agent got the failure in its own chat.
    const sentBack = execFileSync('/usr/bin/sqlite3', [
      '-readonly',
      join(DATA!, 'cove.db'),
      `SELECT count(*) FROM chat_events e JOIN chats c ON c.id=e.chatId WHERE c.ticketNumber=${t1[1]} AND c.conductorParentId='${mainId}' AND e.kind='user' AND e.data LIKE '%does not pass yet%'`
    ])
      .toString()
      .trim()
    expect(Number(sentBack)).toBeGreaterThanOrEqual(1)
    await shoot('2-after-check')

    // 3. The next batch fills only the room left; settled agents are never named again.
    await expect.poll(() => batches().length, { timeout: 90_000, intervals: [2000] }).toBeGreaterThanOrEqual(2)
    const t2 = ticketsIn(batches()[1])
    say(`BATCH 2: ${t2.map((t) => `#${t}`).join(', ')}`)
    expect(t2.length).toBe(3)
    expect(t2).not.toContain(t1[0])
    expect(t2).not.toContain(t1[1])
    expect(t2).not.toContain(t1[2])
    const end = await read()
    say(`AFTER: ready ${count(end.sessions, 'ready')}, waiting ${count(end.sessions, 'waiting')}, done ${count(end.sessions, 'done')}`)
    await shoot('3-after')
    // The Waiting section with the one line for the person.
    const card = page.locator('[data-testid=conductor-panel]:visible').getByText(`#${t1[2]}`, { exact: true }).first()
    if (await card.count()) {
      await card.scrollIntoViewIfNeeded()
      await shoot('4-your-go')
    }
  } finally {
    writeFileSync(join(OUT!, 'report.txt'), report.join('\n') + '\n')
    await app.close()
  }
  expect(existsSync(join(OUT!, '3-after-dark.png'))).toBe(true)
})
