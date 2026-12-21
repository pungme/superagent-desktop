import { test, expect, _electron as electron, type Page } from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "Waiting 17" on a COPY of the user's real stores (COVE_PERF_DATA = a CLONE of the data_copy
 * folder: this spec reopens agents in it with sqlite3). Opt-in:
 *
 *   COVE_PERF_DATA=<clone> CLUTTER_SHOTS=<dir> [CLUTTER_PROJECT=mff-landingpage] [CLUTTER_TAG=after]
 *     [COVE_APP_OUT=<build inside app/>]  npx playwright test e2e/conductor-clutter-real.spec.ts
 *
 * The screenshot: eleven-plus finished reviewers and two old agents sat in Waiting beside the real
 * waits. Here the same agents are reopened in the copy (as they were on screen), the list is shown
 * as the build judges it, and with the new rules (CLUTTER_TAG=after) only real waits stay in
 * Waiting, the rest are Done or Stopped; conductor_tidy then closes the reviewers.
 * Launched through quiet-launch.cjs: no native dialog can reach the screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CLUTTER_SHOTS
const TAG = process.env.CLUTTER_TAG ?? 'after'
const PROJECT = process.env.CLUTTER_PROJECT ?? 'mff-landingpage'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
// The agents on the person's screenshot.
const SHOWN = [
  103, 104, 105, 112, 114, 115, 128, 130, 134, 135, 136, 140, 141, 142, 143, 144, 145, 146, 147
]
const REAL_WAITS = [128, 135, 142]

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 120_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and CLUTTER_SHOTS')

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }
  )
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

test('real data: Waiting means waiting, and the Conductor tidies itself', async () => {
  test.setTimeout(400_000)
  // Put the screenshot's agents back as they were (open) in the copy.
  const db = join(DATA!, 'cove.db')
  execFileSync('sqlite3', [
    db,
    `UPDATE chats SET conductorClosedAt = NULL WHERE conductorParentId IS NOT NULL AND ticketNumber IN (${SHOWN.join(',')}) AND workspaceId = (SELECT id FROM workspaces WHERE name = '${PROJECT}')`
  ])
  const fake = mkdtempSync(join(tmpdir(), 'cove-clutter-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-clutter-url-')), 'mcp-url.txt')
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_WATCH_MS: '8000',
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.removeItem('cove.stoppedOpen')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1920, 1000))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')

    const read = (): Promise<{
      ws: string
      chatId: string
      sessions: { ticket: number; title: string; state: string; why: string; closed: boolean }[]
    }> =>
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
            closed: s.status === 'closed'
          }))
        }
      }, PROJECT) as never
    const info0 = await read()
    wsId = info0.ws
    mainId = info0.chatId
    await page.waitForTimeout(2500)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(900)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    const summary = (list: { state: string; closed: boolean }[]): string =>
      JSON.stringify(
        list
          .filter((s) => !s.closed)
          .reduce<Record<string, number>>((m, s) => ((m[s.state] = (m[s.state] ?? 0) + 1), m), {})
      )

    let info = await read()
    const open = info.sessions.filter((s) => !s.closed && SHOWN.includes(s.ticket))
    console.log(`${TAG} SHOWN-AGENTS open ${open.length}:`, summary(open))
    for (const s of open.sort((a, b) => a.ticket - b.ticket))
      console.log(`${TAG}   #${s.ticket} ${s.state} · ${s.why} · ${s.title.slice(0, 40)}`)
    await shoot('list')
    // CLUTTER_DUMP=<file>: the project's agents as the phone gets them ({"w-site": [...]}), for the iOS
    // harness's CONDUCTOR_STATES real-data check (superagent-ios StoppedUITests).
    if (process.env.CLUTTER_DUMP) {
      const sessions = await page.evaluate(
        async (w) => (await window.cove.conductorGet(w))!.sessions,
        wsId
      )
      writeFileSync(process.env.CLUTTER_DUMP, JSON.stringify({ 'w-site': sessions }))
    }
    const waiting = open
      .filter((s) => s.state === 'waiting')
      .map((s) => s.ticket)
      .sort()
    console.log(`${TAG} WAITING`, waiting.join(','))

    if (TAG === 'before') return

    // Only real waits are in Waiting.
    for (const t of waiting) expect(REAL_WAITS, `#${t} waits on something real`).toContain(t)
    // The Waiting segment shows just those; Stopped has its own segment and a section that is
    // always open (2026-12-21, "why are we hiding anything": nothing in the list is folded away).
    await expect(panel.getByTestId('conductor-stopped-toggle')).toHaveCount(0)
    await expect(
      panel.locator('[data-testid=conductor-session][data-state=idle]').first()
    ).toBeVisible()
    await shoot('stopped-open')
    const firstStopped = panel.locator('[data-testid=conductor-session][data-state=idle]').first()
    await firstStopped.hover()
    await page.waitForTimeout(500)
    await shoot('stopped-hover')
    await expect(firstStopped.getByTestId('stopped-ask-report')).toBeVisible()
    await expect(firstStopped.getByTestId('stopped-close')).toBeVisible()
    await panel.getByTestId('conductor-filter-stopped').click()
    await page.waitForTimeout(400)
    await shoot('segment-stopped')
    await panel.getByTestId('conductor-filter-active').click()

    // Superagent tidies by itself (the heartbeat tick): reviewers whose change landed or was replaced.
    await page.waitForTimeout(20_000)
    info = await read()
    console.log(`${TAG} AFTER-TICK`, summary(info.sessions.filter((s) => SHOWN.includes(s.ticket))))

    // The person asks about clutter: the Conductor acts.
    const said = await tool('conductor_tidy', { person_asked: true })
    console.log(`${TAG} TIDY:`, said)
    await page.waitForTimeout(1500)
    info = await read()
    const left = info.sessions.filter((s) => !s.closed && SHOWN.includes(s.ticket))
    console.log(`${TAG} LEFT`, summary(left))
    for (const s of left.sort((a, b) => a.ticket - b.ticket))
      console.log(`${TAG}   #${s.ticket} ${s.state} · ${s.why}`)
    // Finished reviewers are closed; a reviewer that stopped without a verdict was asked for it (it runs now).
    expect(left.filter((s) => s.title.startsWith('Review:') && s.state === 'done')).toEqual([])
    await shoot('after-tidy')
  } finally {
    await app.close()
  }
})
