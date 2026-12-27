import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "Until done" in a plain chat, in the real app with a stand-in `claude`: off by default, an opt-in
 * of the old switch is kept, on it is sent on until DONE, a question and a Stop end it, no progress
 * stops it with a reason, and a restart keeps the switch without starting a stuck chat again.
 */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
let buf = '', job = '', n = 0
// Asks Superagent for a permission mid-turn, as Claude Code does, and waits for the verdict.
const permission = async () => {
  const res = await fetch(fs.readFileSync(process.env.MCP_URL_FILE, 'utf8') + '?' + fs.readFileSync(process.env.FAKE_LOG + '.chat', 'utf8'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'permission_prompt', arguments: { tool_name: 'Bash', input: { command: 'git push origin main' } } } })
  })
  return (await res.text()).includes('allow') ? 'allow' : 'deny'
}
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    const own = /\\b(STEPS|ASK|STUCK|LONG|PLAIN|PUSH|HANGS|REFUND|LATER)\\b/.exec(text)
    if (own) { job = own[1]; n = 0 }
    n++
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    const tool = () => out({ type: 'assistant', message: { id: 'u' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + Math.random(), name: 'Read', input: { file_path: '/tmp/x' + n } }] } })
    if (job === 'PUSH' || (job === 'LATER' && n > 1)) {
      say('The change is in. I will push it to main now.')
      permission().then((v) => {
        fs.appendFileSync(process.env.FAKE_LOG, 'VERDICT ' + v + '\\n---\\n')
        say(v === 'allow' ? 'Pushed.\\n\\nDONE' : 'I will try it another way. Next I will use the API.')
        out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
      })
      continue
    }
    if (job === 'LONG') { say('Working on the long one.'); continue }
    if (job === 'HANGS' && n > 1) { say('Working on the second half.'); continue }
    if (job === 'HANGS') { tool(); say('The first half is in. Next I will do the second half.') }
    else if (job === 'LATER') { tool(); say('The change is in. Next I will put it where the others can see it.') }
    else if (job === 'REFUND') { tool(); say('The list of 40 orders is ready. Shall I proceed with the refunds?') }
    else if (job === 'STUCK') say('I am still looking at it.')
    else if (job === 'ASK') { tool(); say('Should the menu open on hover or on click?') }
    else if (job === 'PLAIN') { tool(); say('The header is fixed. Next I will do the footer.') }
    else { tool(); say(n < 4 ? 'Step ' + n + ' is in. Next I will do step ' + (n + 1) + '.' : 'All steps are in and checked.\\n\\nDONE') }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
  }
})
`

test('Until done: off by default, on until DONE, stops with a reason, survives a restart', async () => {
  test.setTimeout(420_000)
  const dir = (n: string): string => mkdtempSync(join(tmpdir(), `cove-until-${n}-`))
  const [data, proj, fake, home] = [dir('data'), dir('proj'), dir('cli'), dir('home')]
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const app = await electron.launch({
      args: [
        join(__dirname, '..', 'out', 'main', 'index.js'),
        '--use-mock-keychain',
        '--password-store=basic'
      ],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: proj,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        COVE_E2E_KEEP_SCALE: '0.02',
        COVE_E2E_MCP_URL_FILE: join(data, 'mcp-url.txt'),
        MCP_URL_FILE: join(data, 'mcp-url.txt'),
        FAKE_LOG: log,
        HOME: home,
        NODE_ENV: 'production'
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    return { app, page }
  }
  const messages = (): string[] =>
    existsSync(log) ? readFileSync(log, 'utf8').split('\n---\n').filter(Boolean) : []
  const sentOn = (): number =>
    messages().filter((m) => m.includes('Keep going until the task is done')).length
  let { app, page } = await launch()
  try {
    const chatId = await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      return window.cove.chatCreate(wsId)
    })
    const button = (): Locator =>
      page.getByTestId('chat-settings-button').filter({ visible: true })
    const row = (): Locator => page.getByTestId('setting-until-done').filter({ visible: true })
    const open = async (): Promise<void> => {
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 20_000 })
      await page.click('.sidebar-item:has-text("e2e-project")')
      await page.locator('textarea.easy-input:visible').waitFor()
      if (!(await button().count())) await page.locator('.easy-input-agent:visible').first().click()
    }
    const pick = async (name: 'On' | 'Off'): Promise<void> => {
      await button().click()
      await row().getByRole('button', { name, exact: true }).click()
      await expect(row()).toHaveAttribute('data-value', String(name === 'On'))
      await button().click()
    }
    const say = async (text: string): Promise<void> => {
      const input = page.locator('textarea.easy-input:visible')
      await input.fill(text)
      await input.press('Enter')
      await expect
        .poll(() => messages().some((m) => m.includes(text)), { timeout: 20_000 })
        .toBe(true)
    }
    const state = (): Promise<{ on: boolean; count: number; note: string }> =>
      page.evaluate((id) => window.cove.untilDoneGet(id), chatId)

    writeFileSync(
      `${log}.chat`,
      await page.evaluate(async (id) => {
        const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
        return new URLSearchParams({ ws: ws.id, chat: id }).toString()
      }, chatId)
    )
    /** UNTIL_SHOTS: the settings panel (or the chat) at a state the run really reached, both themes. */
    const shot = async (name: string, panel = true): Promise<void> => {
      if (!process.env.UNTIL_SHOTS) return
      mkdirSync(process.env.UNTIL_SHOTS, { recursive: true })
      if (panel) await button().click()
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(process.env.UNTIL_SHOTS, `real-${name}-${theme}.png`) })
      }
      if (panel) await button().click()
    }

    // Off by default: a turn that ends with work left is left alone.
    await open()
    expect(await state()).toMatchObject({ on: false, count: 0 })
    await expect(button()).not.toContainText('Until done')
    await say('PLAIN fix the header')
    await page.waitForTimeout(4000)
    expect(sentOn()).toBe(0)

    // An opt-in of the old switch is kept, and does not start this old chat by itself.
    await page.evaluate((id) => localStorage.setItem(`cove.auto:${id}`, '1'), chatId)
    await open()
    await expect(button()).toContainText('Until done')
    expect(await page.evaluate((id) => localStorage.getItem(`cove.auto:${id}`), chatId)).toBeNull()
    await page.waitForTimeout(3000)
    expect(sentOn()).toBe(0)

    // On: sent on after every step until it says DONE, then not again.
    await say('STEPS do all of them')
    await expect.poll(sentOn, { timeout: 30_000 }).toBe(3)
    await expect.poll(async () => (await state()).note).toMatch(/DONE/)
    await expect(button()).toContainText('Until done 3/50')
    await page.waitForTimeout(2500)
    expect(sentOn()).toBe(3)

    await shot('1-done')

    // A question is the person's.
    await say('ASK about the menu')
    await expect
      .poll(async () => (await state()).note)
      .toBe('Waiting for you: it asked you a question')
    await button().click()
    await expect(page.getByTestId('until-done-note').filter({ visible: true })).toContainText(
      'Waiting for you'
    )
    await button().click()
    await page.waitForTimeout(2500)
    expect(sentOn()).toBe(3)

    await shot('2-question')

    // "Shall I proceed?" with money in it is not a plain "shall I go on?".
    await say('REFUND the orders')
    await expect.poll(async () => (await state()).note).toMatch(/^Waiting for you: it waits for your go/)
    await page.waitForTimeout(2500)
    expect(sentOn()).toBe(3)

    // No progress: three tries, then the reason.
    await say('STUCK on this')
    await expect
      .poll(async () => (await state()).note, { timeout: 30_000 })
      .toMatch(/^Stopped, no progress/)
    expect(sentOn()).toBe(6)

    await shot('3-no-progress')

    // A restart keeps the switch and the reason, and does not try the stuck chat again.
    await app.close()
    ;({ app, page } = await launch())
    await open()
    await page.waitForTimeout(12_000)
    expect(await state()).toMatchObject({ on: true, count: 3 })
    expect(sentOn()).toBe(6)

    // A permission in the middle of a turn: the mode neither answers it nor sends anything on top, and
    // a denial is not pushed past.
    const verdicts = (): string[] => messages().filter((m) => m.startsWith('VERDICT'))
    await say('PUSH the change')
    const deny = page.getByRole('button', { name: /^(Deny|Don't allow|Decline)/ }).filter({ visible: true }).first()
    await expect(deny).toBeVisible({ timeout: 15_000 })
    await shot('4-permission', false)
    await page.waitForTimeout(8000)
    expect(verdicts()).toEqual([])
    expect(sentOn()).toBe(6)
    await deny.click()
    await expect.poll(verdicts).toEqual(['VERDICT deny'])
    await expect.poll(async () => (await state()).note).toBe('Waiting for you: you did not allow a step it asked for')
    await page.waitForTimeout(4000)
    expect(sentOn()).toBe(6)
    expect(verdicts()).toHaveLength(1)
    await shot('5-denied')

    // Words it does not recognise as the person's step: it is sent on, and the action itself still asks
    // them, in a turn the mode started. The mode does not answer that, nor send anything on top.
    await say('LATER for the others')
    await expect(deny).toBeVisible({ timeout: 15_000 })
    expect(sentOn()).toBe(7)
    expect(messages().filter((m) => m.includes('This message is not a go')).length).toBe(7)
    await page.waitForTimeout(4000)
    expect(verdicts()).toHaveLength(1)
    await deny.click()
    await expect.poll(verdicts).toEqual(['VERDICT deny', 'VERDICT deny'])
    await expect.poll(async () => (await state()).note).toBe('Waiting for you: you did not allow a step it asked for')
    await page.waitForTimeout(4000)
    expect(sentOn()).toBe(7)

    // Stop: the switch goes off, says so, and nothing more is sent.
    await say('LONG one')
    await expect(page.getByText('Working on the long one.').last()).toBeVisible()
    await page.locator('textarea.easy-input:visible').press('Escape')
    await expect
      .poll(state, { timeout: 15_000 })
      .toMatchObject({ on: false, note: 'Switched off: you stopped it' })
    await page.waitForTimeout(3000)
    expect(sentOn()).toBe(7)
    await expect(button()).not.toContainText('Until done')

    await shot('6-stopped')
    // Stopped is stopped after a restart too: nothing starts it again.
    await app.close()
    ;({ app, page } = await launch())
    await open()
    await page.waitForTimeout(12_000)
    expect(await state()).toMatchObject({ on: false })
    expect(sentOn()).toBe(7)

    // Stopped in a turn the mode itself started, and the app quits at once: still stopped.
    await pick('On')
    await say('HANGS on the second half')
    await expect(page.getByText('Working on the second half.').last()).toBeVisible({ timeout: 20_000 })
    expect(sentOn()).toBe(8)
    await page.locator('textarea.easy-input:visible').press('Escape')
    await expect.poll(async () => (await state()).note).toMatch(/stopped (by you|it)/i)
    await app.close()
    ;({ app, page } = await launch())
    await open()
    await page.waitForTimeout(12_000)
    expect(await state()).toMatchObject({ on: false, note: 'Switched off: you stopped it' })
    expect(sentOn()).toBe(8)

    // Turned on in an idle chat that said there is more: carried on right away.
    await say('PLAIN again')
    await expect(page.getByText('Next I will do the footer.').last()).toBeVisible()
    await page.waitForTimeout(1500)
    await pick('On')
    await expect.poll(sentOn, { timeout: 15_000 }).toBeGreaterThan(8)
    await pick('Off')
    const at = sentOn()
    await page.waitForTimeout(4000)
    expect(sentOn()).toBeLessThanOrEqual(at + 1)

    // Stop from outside (the dot, the phone, another chat) with no agent running at all, before the
    // restart would send it on: heard, and nothing is sent.
    await say('PLAIN once more')
    await expect.poll(async () => (await state()).on).toBe(false)
    await page.waitForTimeout(1500)
    await pick('On')
    await app.close()
    ;({ app, page } = await launch())
    const before = sentOn()
    expect(await state()).toMatchObject({ on: true })
    expect(await page.evaluate((id) => window.cove.dotStop(id), chatId)).toBe(true)
    await expect.poll(state).toMatchObject({ on: false, note: 'Switched off: you stopped it' })
    await page.waitForTimeout(12_000)
    expect(sentOn()).toBe(before)
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
