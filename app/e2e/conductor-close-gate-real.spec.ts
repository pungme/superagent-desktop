import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The close gate and mid-work narration on a COPY of the user's real stores (COVE_PERF_DATA = a
 * folder with copies of cove.db and transcripts.sqlite; the app runs on the copy, spawns nothing real,
 * one agent is made to run). Opt-in:
 *
 *   COVE_PERF_DATA=<copy> CLOSE_SHOTS=<dir> [CLOSE_PROJECT=superagent] [CLOSE_TAG=after]
 *     npx playwright test e2e/conductor-close-gate-real.spec.ts
 *
 * The incident: Main closed #228 and seven other finished agents right after posting their reports,
 * before the person had opened them. Here every Done / Ready agent of the project is asked to close
 * through the real tool and must refuse; opening one lets it close; "clean up" in Main lets the rest.
 * Also: an agent whose last words narrate the next step is never Done and never "needs you".
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CLOSE_SHOTS
const TAG = process.env.CLOSE_TAG ?? 'after'
const PROJECT = process.env.CLOSE_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
setTimeout(() => process.exit(0), 120_000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CLOSE_SHOTS')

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

test('real data: Main cannot close finished agents the person has not seen', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-closegate-real-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-closegate-real-url-')), 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')

    const read = (): Promise<{
      chatId: string
      sessions: {
        id: string
        ticket: number | null
        title: string
        state: string
        why: string
        closed: boolean
        check: string
      }[]
    }> =>
      page.evaluate(async (name) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)!
        const st = (await window.cove.conductorGet(w.id))!
        return {
          ws: w.id,
          chatId: st.chatId,
          sessions: st.sessions.map((s) => ({
            id: s.chatId,
            ticket: s.ticket,
            title: s.title,
            state: String(s.state),
            why: s.stateWhy ?? '',
            closed: s.status === 'closed',
            check: s.check ?? ''
          }))
        }
      }, PROJECT) as never
    const first = (await read()) as unknown as { ws: string; chatId: string }
    wsId = first.ws
    mainId = first.chatId

    // One agent runs beside the rest.
    let info = await read()
    const run = info.sessions.find((s) => !s.closed && s.state === 'waiting')
    if (run) {
      await page.evaluate((id) => window.cove.conductorSend(id, 'status?'), run.id)
      await page.waitForTimeout(2000)
      info = await read()
    }
    const open = info.sessions.filter((s) => !s.closed)
    console.log(
      `${TAG} AGENTS ${open.length} open; states`,
      JSON.stringify(
        open.reduce<Record<string, number>>((m, s) => ((m[s.state] = (m[s.state] ?? 0) + 1), m), {})
      )
    )
    expect(open.length).toBeGreaterThanOrEqual(10)

    // The agents column.
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1200)
    mkdirSync(OUT!, { recursive: true })
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
    }

    // 1. Every finished agent (Done or Ready to check) is refused, one by one, like the incident.
    const finished = open.filter((s) => s.state === 'done' || s.state === 'ready')
    expect(finished.length).toBeGreaterThanOrEqual(6)
    for (const s of finished) {
      const r = await tool('conductor_close_session', { ticket: s.ticket })
      expect(r, `#${s.ticket}`).toMatch(
        new RegExp(`Not closed: the person hasn't seen #${s.ticket}`)
      )
    }
    info = await read()
    for (const s of finished)
      expect(info.sessions.find((x) => x.id === s.id)!.closed, `#${s.ticket}`).toBe(false)
    console.log(
      `${TAG} REFUSED ${finished.length} finished agents:`,
      finished.map((s) => '#' + s.ticket).join(' ')
    )
    await shoot('refused')

    // 2. The person opens one (the agent's chat opens beside the list): now it may close.
    const target = finished.find((s) => s.state === 'done')!
    await panel
      .locator(`.cr[data-chat="${target.id}"] .cr-open`)
      .evaluate((b) => (b as HTMLButtonElement).click())
    await expect(
      page.locator(`[data-testid=conductor-inspector][data-chat="${target.id}"]`)
    ).toBeVisible()
    await page.waitForTimeout(1500)
    await page.getByRole('button', { name: 'Back to all agents' }).click()
    await page.waitForTimeout(600)
    // 'keep': the copy's agent folders are not on this Mac, so git cannot be read (the older rule).
    expect(await tool('conductor_close_session', { ticket: target.ticket, how: 'keep' })).toMatch(
      /^Closed/
    )
    console.log(`${TAG} CLOSED after opening #${target.ticket} ${target.title}`)
    // The others stay refused.
    const other = finished.find((s) => s.id !== target.id)!
    expect(await tool('conductor_close_session', { ticket: other.ticket })).toMatch(/Not closed/)
    await shoot('after-open')

    // 3. "clean up" in Main: closing is what the person asked for.
    const input = page.locator('textarea.easy-input:visible').first()
    await input.fill('clean up the finished agents')
    await input.press('Enter')
    await page.waitForTimeout(1500)
    expect(await tool('conductor_close_session', { ticket: other.ticket, how: 'keep' })).toMatch(
      /^Closed/
    )
    console.log(`${TAG} CLOSED on "clean up": #${other.ticket} ${other.title}`)
    await shoot('after-clean-up')

    // 4. Mid-work narration (#218-style): such an agent is never Done and never "needs you".
    info = await read()
    const midwork = info.sessions.filter(
      (s) => !s.closed && /not finished|no report|later/.test(s.why) && s.state === 'waiting'
    )
    for (const s of midwork) {
      expect(s.state, s.title).toBe('waiting')
      expect(s.check, s.title).toBe('')
    }
    console.log(
      `${TAG} MIDWORK agents waiting, not Done, no check link:`,
      midwork.map((s) => '#' + s.ticket).join(' ')
    )
  } finally {
    await app.close()
  }
})
