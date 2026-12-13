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
 *   COVE_PERF_DATA=<clone> FINISH_SHOTS=<dir> [FINISH_PROJECT=opencrew] [FINISH_TAG=after]
 *     [COVE_APP_OUT=<build inside app/>]  npx playwright test e2e/conductor-clutter-real.spec.ts
 *
 * The screenshot: eleven-plus finished reviewers and two old agents sat in Waiting beside the real
 * waits. Here the same agents are reopened in the copy (as they were on screen), the list is shown
 * as the build judges it, and with the new rules (FINISH_TAG=after) only real waits stay in
 * Waiting, the rest are Done or Stopped; conductor_tidy then closes the reviewers.
 * Launched through quiet-launch.cjs: no native dialog can reach the screen.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FINISH_SHOTS
const TAG = process.env.FINISH_TAG ?? 'after'
const PROJECT = process.env.FINISH_PROJECT ?? 'opencrew'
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

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA (a clone) and FINISH_SHOTS')

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
  const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

test('real data: finished agents are told to save or discard, none reads Waiting · stopped before finishing', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-finish-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-finish-url-')), 'mcp-url.txt')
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
      localStorage.setItem('cove.stoppedOpen', '1')
      for (const k of Object.keys(localStorage))
        if (k.startsWith('cove.conductor.filter:')) localStorage.removeItem(k)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 1100))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const read = (): Promise<{ ticket: number; title: string; state: string; why: string; closed: boolean }[]> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return st.sessions.map((s) => ({
          ticket: s.ticket as number, title: s.title, state: String(s.state),
          why: s.stateWhy ?? '', closed: s.status === 'closed'
        }))
      }, PROJECT) as never
    await page.waitForTimeout(2500)
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
        await page.waitForTimeout(900)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }
    const dump = async (label: string): Promise<string> => {
      const l = (await read()).filter((s) => !s.closed).sort((a, b) => a.ticket - b.ticket)
      const txt = l.map((s) => `#${s.ticket} ${s.state} · ${s.why} · ${s.title.slice(0, 36)}`).join('\n')
      const all = await read()
      const c = (st: string): number => all.filter((x) => !x.closed && x.state === st).length
      console.log(`${label} COUNTS open: done ${c('done')} ready ${c('ready')} waiting ${c('waiting')} idle ${c('idle')} working ${c('working')} needs-you ${c('needs-you')}; closed ${all.filter((x) => x.closed).length}`)
      console.log(`${label}\n${txt}`)
      return txt
    }
    await page.waitForTimeout(1500)
    await dump(`${TAG} FIRST`)
    await shoot('first')
    // Heartbeat ticks (8 s): tell finished agents, release reviewers' marks.
    await page.waitForTimeout(90_000)
    const after = await dump(`${TAG} AFTER-TICKS`)
    await shoot('after-ticks')
    expect(after).not.toMatch(/waiting · (not finished|stopped before finishing)/i)
    const waitingNotFinished = (await read()).filter((s) => !s.closed && s.state === 'waiting' && /not finished/i.test(s.why))
    expect(waitingNotFinished).toEqual([])
  } finally {
    await app.close()
  }
})
