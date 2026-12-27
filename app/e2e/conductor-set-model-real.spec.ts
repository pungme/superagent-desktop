import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * `conductor_set_model` on a COPY of the person's real stores (2026-12-19, "conductor should also
 * be able to do this?": a Conductor said it could not switch other agents' models).
 * COVE_PERF_DATA = a clone this run may write to, MODEL_SHOTS = where the pictures go,
 * MODEL_PROJECT = the project (default: the one with the most open agents).
 *
 *  1. Main's real tool (over HTTP, as Claude Code calls it) puts an agent on "fable": the chat's
 *     stored model is the picker's id, and the opened agent's header pill reads Fable 5.2.
 *  2. With the agent open, "sonnet 5.5" changes the pill live (the window hears it).
 *  3. A model the CLI does not have is refused with the list it does offer.
 *  4. scope app_default sets the window's default model.
 * The stand-in claude answers `initialize` with the real CLI's line-up (taken 2026-12-19).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MODEL_SHOTS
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
      if (m.type === 'control_request' && m.request && m.request.subtype === 'initialize')
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { request_id: m.request_id, response: { models: ${JSON.stringify(MODELS)} } } }) + '\\n')
    } catch {}
  }
  buf = buf.split('\\n').pop()
})
process.stdin.on('end', () => process.exit(0))
setTimeout(() => process.exit(0), 20000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and MODEL_SHOTS')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

type S = { chatId: string; ticket: number | null; status: string; title: string }

test('real data: the Conductor switches an agent model like the header picker', async () => {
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
      if (/Fable 5\.2/.test(first)) {
        agent = s
        break
      }
    }
    expect(agent, 'a Claude agent').toBeTruthy()
    console.log('AGENT', agent!.ticket, agent!.title, 'was', before, '→', first)
    expect(first).toMatch(/Fable 5\.2/)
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
    await expect.poll(pillTexts, { timeout: 30_000 }).toContain('Fable 5.2')
    const shoot = async (name: string): Promise<void> => {
      for (const dark of [false, true]) {
        await theme(page, dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(page, false)
    }
    await shoot('1-agent-on-fable')

    // 2. Live, while the agent is open.
    const second = await tool({ agents: [`#${agent!.ticket}`], model: 'sonnet 5.5' })
    console.log('SECOND', second)
    await expect.poll(pillTexts, { timeout: 15_000 }).toContain('Sonnet 5.5')
    expect(await modelOf(agent!.chatId)).toBe('sonnet')
    // The picker's own menu marks it too.
    const agentPill = modelBtn.filter({ hasText: 'Sonnet 5.5' }).first()
    await agentPill.click()
    await page.waitForTimeout(300)
    await shoot('2-agent-on-sonnet-menu')
    await agentPill.click()

    // 3. Refused, with the list.
    const bad = await tool({ agents: [`#${agent!.ticket}`], model: 'gpt-5' })
    console.log('REFUSED', bad)
    expect(bad).toContain('Claude offers:')
    expect(bad).toContain('Fable 5.2 (fable)')
    expect(await modelOf(agent!.chatId)).toBe('sonnet')

    // 4. The app's default.
    const prevDefault = await page.evaluate(() => localStorage.getItem('cove.model'))
    const def = await tool({ scope: 'app_default', model: 'haiku' })
    console.log('DEFAULT', def)
    await expect.poll(() => page.evaluate(() => localStorage.getItem('cove.model'))).toBe('haiku')
    await page.evaluate((v) => localStorage.setItem('cove.model', v ?? ''), prevDefault)

    // Put the agent back as it was (a clone, but leave it tidy).
    await tool({ agents: [`#${agent!.ticket}`], model: before || 'default' })
  } finally {
    await app.close()
  }
})
