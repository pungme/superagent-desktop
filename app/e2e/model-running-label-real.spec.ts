import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * 2026-12-21, "when hover it says fable when i click it says not fable … why do we have to say
 * 'not fable'?". On a COPY of the real stores (COVE_PERF_DATA, RUNLABEL_SHOTS, MODEL_PROJECT): an
 * agent picked Fable runs on Opus 5.5 (the stand-in claude reports it, as a fallback or a pick that
 * waits for the next start would). The Model row and the box's hover card both name Opus 5.5, from
 * one value, and nothing says "not Fable".
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.RUNLABEL_SHOTS
const WANT = process.env.MODEL_PROJECT

const MODELS = [
  ['default', 'Default (recommended)', 'Opus 5.5 · For complex work and everyday tasks'],
  ['opus', 'Opus 5.5', 'For complex work and everyday tasks'],
  ['fable', 'Fable 5.2', 'For your toughest challenges'],
  ['sonnet', 'Sonnet 5.5', 'Most efficient for simpler tasks'],
  ['haiku', 'Haiku 5.5', 'Fastest for quick answers'],
  ['claude-fable-5-1', 'Fable 5.1', 'For your toughest challenges'],
  ['claude-opus-4-8', 'Opus 4.8', 'For complex work and everyday tasks']
].map(([value, displayName, description]) => ({ value, displayName, description }))

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  for (const line of buf.split('\\n').slice(0, -1)) {
    try {
      const m = JSON.parse(line)
      if (m.type === 'user') {
        process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 'run-label-1', tools: [], mcp_servers: [] }) + '\\n')
        process.stdout.write(JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'On it.' }] }, session_id: 'run-label-1' }) + '\\n')
        process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'On it.', session_id: 'run-label-1', duration_ms: 10, duration_api_ms: 10, num_turns: 1 }) + '\\n')
      }
      if (m.type === 'control_request' && m.request && m.request.subtype === 'initialize')
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { request_id: m.request_id, response: { models: ${JSON.stringify(MODELS)} } } }) + '\\n')
    } catch {}
  }
  buf = buf.split('\\n').pop()
})
process.stdin.on('end', () => process.exit(0))
setTimeout(() => process.exit(0), 20000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and RUNLABEL_SHOTS')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

type S = { chatId: string; ticket: number | null; status: string; title: string }

test('real data: the Model row and the hover card name the model that runs', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-model-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(mkdtempSync(join(tmpdir(), 'cove-model-url-')), 'mcp-url.txt')
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: DATA!,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  mkdirSync(OUT!, { recursive: true })
  const theme = (page: Page, dark: boolean): Promise<void> =>
    page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8')

    const pick = await page.evaluate(async (want) => {
      const tree = await window.cove.storeTree()
      let best: { id: string; name: string; main: string; open: number } | null = null
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        const open = st.sessions.filter((s) => s.status !== 'closed').length
        if (want ? w.name === want : !best || open > best.open)
          best = { id: w.id, name: w.name, main: st.chatId, open }
      }
      return best
    }, WANT)
    expect(pick, 'a project with a Conductor').toBeTruthy()
    console.log('PROJECT', pick!.name, 'open agents', pick!.open)
    const ws = pick!.id
    const tool = async (args: Record<string, unknown>): Promise<string> => {
      const res = await fetch(`${mcpUrl}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(pick!.main)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conductor_set_model', arguments: args } })
      })
      const text = await res.text()
      const json = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
      const msg = JSON.parse(json) as { result?: { content: { text?: string }[] }; error?: { message: string } }
      if (msg.error) throw new Error(msg.error.message)
      return msg.result!.content.map((c) => c.text ?? '').join('\n')
    }
    const modelOf = (chatId: string): Promise<string | null> =>
      page.evaluate((id) => window.cove.chatGetModel(id), chatId)

    // A Claude agent of the project (Codex / Antigravity agents answer with their own lists).
    const sessions = (await page.evaluate(async (w) => (await window.cove.conductorGet(w))!.sessions as S[], ws)).filter(
      (s) => s.status !== 'closed' && s.ticket != null
    )
    let agent: S | null = null
    let first = ''
    let before: string | null = null
    for (const s of sessions) {
      before = await modelOf(s.chatId)
      if (before === 'fable') continue
      first = await tool({ agents: [`#${s.ticket}`], model: 'fable' })
      if (/(set to|on) Fable/.test(first)) {
        agent = s
        break
      }
    }
    expect(agent, 'a Claude agent').toBeTruthy()
    console.log('AGENT', agent!.ticket, agent!.title, 'was', before, '→', first)
    expect(first).toMatch(/Fable/)
    expect(await modelOf(agent!.chatId)).toBe('fable')

    // Open it in the Conductor: the header picker shows the new model.
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    // The copy may already show this Conductor (with the sidebar folded); else open it there.
    const here = await page.locator('.cd-mainhead:visible', { hasText: pick!.name }).count()
    if (!here || !(await panel.count())) {
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows.first()).toBeVisible({ timeout: 30_000 })
      await rows.filter({ hasText: pick!.name }).first().locator('.sidebar-conductor-name').click()
    }
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = panel.locator(`[data-testid=conductor-session][data-chat="${agent!.chatId}"]`)
    await card.scrollIntoViewIfNeeded()
    await card.locator('.cr-open').first().click()
    // The opened agent's composer: its Model pill (Main has one too, so take the one not Main's).
    const modelBtn = page.locator('.easy-control-btn:visible').filter({
      has: page.locator('.easy-control-key', { hasText: /^Model$/ })
    })
    const pillTexts = (): Promise<string[]> => modelBtn.locator('.easy-control-val').allTextContents()
    // In this column the settings fold behind the logo at the front of its box: unfold them.
    await page.waitForTimeout(1500)
    const logos = page.locator('button.easy-input-agent:visible')
    await logos.nth((await logos.count()) - 1).click()
    await page.waitForTimeout(500)
    console.log('PILLS', JSON.stringify(await pillTexts()))
    await expect.poll(async () => (await pillTexts()).some((t) => /^Fable/.test(t)), { timeout: 30_000 }).toBe(true)
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(page, false)
    }
    

    // Send it a message: the stand-in reports Opus 5.5 running while Fable is the pick.
    const boxes = page.locator('textarea:visible')
    await boxes.nth((await boxes.count()) - 1).fill('status?')
    const sends = page.locator('button.easy-send:visible')
    await sends.nth((await sends.count()) - 1).click()
    await expect.poll(pillTexts, { timeout: 30_000 }).toContain('Opus 5.5')
    expect(await modelOf(agent!.chatId)).toBe('fable')
    const rows = await page.locator('.easy-control-btn:visible').allTextContents()
    expect(rows.join(' ')).not.toMatch(/not Fable/)
    await shoot('1-model-row')
    // The hover card: fold the settings back, then hover the logo.
    await logos.nth((await logos.count()) - 1).click()
    await page.waitForTimeout(500)
    await logos.nth((await logos.count()) - 1).hover()
    const tip = page.locator('.easy-input-tip:visible')
    await expect(tip).toHaveCount(1, { timeout: 10_000 })
    await expect(tip).toContainText('Opus 5.5')
    await expect(tip).not.toContainText('Fable')
    console.log('TIP', (await tip.textContent())?.replace(/\s+/g, ' '))
    await shoot('2-hover-card')
    await tool({ agents: [`#${agent!.ticket}`], model: before || 'default' })
  } finally {
    await app.close()
  }
})
