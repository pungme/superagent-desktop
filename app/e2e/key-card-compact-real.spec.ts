import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'

/**
 * The use of a key, answered where the person is (2026-12-30: "this allow thing should be also on the
 * main conductor no? and it could be more compact please"): the same short card in the agent's chat, in
 * Main's strip and on the agent's card. On a clone of real stores (COVE_PERF_DATA), stand-in agents, a
 * home of its own, a made-up key, every project folder a scratch one. KEYCARD_SHOTS=<dir> takes pictures;
 * KEYCARD_BEFORE=1 with COVE_APP_OUT=<old build> only the ones from before; KEYCARD_PROJECT names it.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.KEYCARD_SHOTS
const BEFORE = !!process.env.KEYCARD_BEFORE
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const LABEL = BEFORE ? 'before' : 'after'
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-5', tools: [] }))
process.stdin.on('data', () => setInterval(() => {}, 1000)).on('end', () => process.exit(0))
`
test.skip(!DATA, 'set COVE_PERF_DATA')

test('real data: a key is allowed from the Conductor’s chat, on a short card', async () => {
  test.setTimeout(240_000)
  const tmp = realpathSync(mkdtempSync('/tmp/key-card-'))
  const [home, data, fake] = ['home', 'data', 'fake'].map((n) => join(tmp, n))
  for (const d of [home, data, fake, join(home, '.claude'), join(home, '.local/bin')]) mkdirSync(d, { recursive: true })
  for (const f of ['claude', 'codex', 'agy'])
    for (const d of [fake, join(home, '.local/bin')]) {
      writeFileSync(join(d, f), FAKE)
      chmodSync(join(d, f), 0o755)
    }
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const ws = process.env.KEYCARD_PROJECT
    ? sql(`SELECT id FROM workspaces WHERE name = '${process.env.KEYCARD_PROJECT}' AND conductorChatId IS NOT NULL`)
    : sql(`SELECT w.id FROM workspaces w JOIN chats c ON c.conductorParentId = w.conductorChatId GROUP BY w.id ORDER BY count(*) DESC LIMIT 1`)
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${ws}'`)
  const [one, two, three] = sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' ORDER BY ticketNumber DESC LIMIT 3`).split('\n')
  sql(`UPDATE chats SET conductorClosedAt = NULL, conductorState = 'waiting' WHERE id IN ('${one}','${two}','${three}')`)
  sql(`UPDATE kv SET value = (SELECT COALESCE(spaceId, 'default') FROM workspaces WHERE id = '${ws}') WHERE key = 'space.active'`)
  for (const [t, c] of [['workspaces', 'path'], ['chats', 'cwd']] as const)
    for (const p of sql(`SELECT DISTINCT ${c} FROM ${t} WHERE ${c} IS NOT NULL AND ${c} != ''`).split('\n').filter(Boolean)) {
      const to = join(home, 'projects', p.replace(/^\/+/, ''))
      mkdirSync(to, { recursive: true })
      const q = (x: string): string => x.replace(/'/g, "''")
      sql(`UPDATE ${t} SET ${c} = '${q(to)}' WHERE ${c} = '${q(p)}'`)
    }
  expect(sql(`SELECT count(*) FROM workspaces WHERE path != '' AND path NOT LIKE '${home}/%'`)).toBe('0')
  // As long as the paths in the person's picture.
  const stack = join(sql(`SELECT path FROM workspaces WHERE id = '${ws}'`), '.superagent/chat-test/stack')
  mkdirSync(stack, { recursive: true })
  const chat = join(stack, 'chat.mjs')
  writeFileSync(chat, `console.log('talked', process.argv[2], !!process.env.OPENROUTER_API_KEY)\n`)
  for (const f of ['local.settings', 'turns.json']) writeFileSync(join(stack, f), '{}')
  // A script of the same name outside the project, and a made-up kubectl: files of this test's own folder.
  const twin = join(home, 'Downloads/chat-test/stack/chat.mjs')
  const fakeKube = join(home, 'Library/cache/tools/bin/kubectl')
  for (const f of [twin, fakeKube]) mkdirSync(join(f, '..'), { recursive: true })
  copyFileSync(chat, twin)
  writeFileSync(fakeKube, '#!/bin/sh\necho made-up\n')
  chmodSync(fakeKube, 0o755)

  if (OUT) mkdirSync(OUT, { recursive: true })
  const urlFile = join(fake, 'mcp-url.txt')
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', '--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_STRICT_MCP: '1',
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  // Should the app go away by itself, the run says how.
  const said: string[] = []
  app.process().stderr?.on('data', (d) => said.push(String(d)))
  app.process().on('exit', (code, signal) => (code || signal) && console.log('the app ended:', code, signal, said.join('').slice(-1500)))
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // The window as in the person's picture, whatever the data was left at: sidebar folded, the browser and the
    // agents beside Main. With the sidebar open this width has no room for the agents, and Open shows nothing.
    await page.evaluate((m) => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered', 'cove.e2e', 'cove.sidebarCollapsed', `paneOpen:${m}`]) localStorage.setItem(k, '1')
      for (const k of ['cove.agentsHidden', ...['filesOpen', 'boardOpen', 'termOpen', 'simOpen'].map((x) => `${x}:${m}`)]) localStorage.setItem(k, '0')
    }, main)
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y), [w, h])
      await page.waitForTimeout(500)
    }
    await size(1180, 860)
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    type State = {
      activeWorkspaceId: string | null
      activeChatId: Record<string, string>
      selectChat(w: string, c: string): void
      setActive(w: string): void
    }
    const show = (id: string): Promise<boolean> =>
      page.evaluate(
        ([w, c]) => {
          const s = (window as unknown as { __store: { getState(): State } }).__store.getState()
          const on = s.activeWorkspaceId === w && s.activeChatId[w] === c
          if (!on) {
            s.setActive(w)
            s.selectChat(w, c)
          }
          return on
        },
        [ws, id] as const
      )
    // A call still open when the app closes says so, and does not hide the failure that closed it.
    const tool = (id: string, name: string, args: object): Promise<string> => call(id, name, args).catch((e) => `CALL ENDED: ${e}`)
    const call = async (id: string, name: string, args: object): Promise<string> => {
      const k = await app.evaluate(
        (_e, [w, c, p]) => {
          const g = globalThis as unknown as { __mcpToken: (w: string, c: string) => string; __loginTestCaller: (c: string, p: number) => void }
          g.__loginTestCaller(c as string, p as number)
          return g.__mcpToken(w as string, c as string)
        },
        [ws, id, process.pid]
      )
      const res = await fetch(`${readFileSync(urlFile, 'utf8')}?ws=${ws}&chat=${id}&k=${k}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Connection: 'close' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      })
      const t = await res.text()
      const m = JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
      return m.error ? `ERROR: ${m.error.message}` : m.result.content.map((c: { text?: string }) => c.text ?? '').join('\n')
    }
    const talk = (id: string, who = 'mia', what = 'Second part of the same test chat, against a stand-in. Nothing is sent to anyone.'): Promise<string> =>
      tool(id, 'run_with_key', {
        what_for: what,
        keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }],
        commands: [[process.execPath, chat, who, join(stack, 'local.settings'), join(stack, 'turns.json')]]
      })
    const kube = (id: string): Promise<string> =>
      tool(id, 'run_with_key', {
        what_for: 'See which pods run.',
        keys: [{ key: 'openrouter-dev', give_as: 'pipe' }],
        commands: [['kubectl', '--kubeconfig={key}', 'get', 'pods', '-n', 'shop']]
      })
    const shoot = async (name: string, at?: Locator): Promise<void> => {
      if (!OUT) return
      for (const d of [false, true]) {
        await app.evaluate(({ nativeTheme }, x) => void (nativeTheme.themeSource = x ? 'dark' : 'light'), d)
        await page.emulateMedia({ colorScheme: d ? 'dark' : 'light' })
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'), d)
        await page.waitForTimeout(350)
        if (name === '6-wide') await page.locator('[data-testid="conductor-approval"]:visible').scrollIntoViewIfNeeded()
        await (at ?? page).screenshot({ path: join(OUT, `${LABEL}-${name}-${d ? 'dark' : 'light'}.png`) })
      }
    }

    // Opened, the card leaves the message box and the chat's header whole, and cuts no line in two.
    const fits = async (): Promise<void> => {
      const m = await inStrip.evaluate((el) => {
        const s = el.querySelector('.key-scroll')!
        const strip = el.closest('[data-testid="conductor-escalations"]')!.getBoundingClientRect()
        const boxes = [...document.querySelectorAll('textarea')].map((t) => t.getBoundingClientRect())
        const under = boxes.find((b) => b.width > 0 && b.top > strip.top && b.left < strip.right && b.right > strip.left)
        return { rest: s.clientHeight % 17, more: s.scrollHeight - s.clientHeight, top: strip.top, stripEnd: strip.bottom, box: under?.top ?? 0, end: under?.bottom ?? 1e6, win: innerHeight, card: el.scrollHeight - el.clientHeight, twice: el.querySelector('.key-use-body')!.scrollHeight - el.querySelector('.key-use-body')!.clientHeight }
      })
      console.log('opened', JSON.stringify(m))
      expect(m.rest).toBe(0)
      expect(m.top).toBeGreaterThanOrEqual(85) // the chat’s header ends there
      expect(m.box).toBeGreaterThanOrEqual(m.stripEnd)
      expect(m.end).toBeLessThanOrEqual(m.win - 8)
      expect(m.card).toBeLessThanOrEqual(1)
      expect(m.twice).toBeLessThanOrEqual(1)
    }

    // The key, pasted in an agent's own chat.
    await expect.poll(() => show(one), { timeout: 60_000 }).toBe(true)
    const kept = tool(one, 'ask_for_key', { reason: 'For the test chats.', keys: [{ name: 'openrouter-dev' }] })
    const box = page.locator('[data-testid="key-card"]:visible')
    await expect(box).toBeVisible({ timeout: 60_000 })
    await box.getByTestId('key-input').evaluate((el) => {
      const dt = new DataTransfer()
      dt.setData('text/plain', 'made-up-key-0011223344')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    })
    await box.getByTestId('key-save').click()
    expect(await kept).toContain('Saved')

    // The person's view: Main on the left, the agent that asks opened beside it.
    await expect.poll(() => show(main), { timeout: 60_000 }).toBe(true)
    const strip = page.locator('[data-testid="conductor-escalations"]:visible')
    const inStrip = strip.getByTestId('key-use')
    let run = talk(one)
    await expect(strip).toBeVisible({ timeout: 60_000 })
    await strip.getByTestId('approval-strip-open').click()
    const cards = page.locator('[data-testid="key-use"]:visible')
    const docked = page.locator('[data-testid="key-use"]:visible:not([data-testid="conductor-escalations"] *):not([data-testid="conductor-approval"] *)')
    await expect(docked).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(800)
    await shoot('1-the-persons-view')
    await shoot('1-agents-card', docked)
    const tall = (await docked.boundingBox())!.height
    console.log(`${LABEL}: the agent's card is ${Math.round(tall)} px tall, ${Math.round((await docked.boundingBox())!.width)} wide`)
    if (BEFORE) {
      await docked.getByTestId('key-use-deny').click()
      await run
      return
    }
    expect(tall).toBeLessThan(440)

    // Both copies: who asks, the exact command one click away, the warning without one.
    await expect(inStrip).toBeVisible()
    for (const c of [inStrip, docked]) {
      await expect(c.getByTestId('key-use-what')).toContainText('‹project›/.superagent/chat-test/stack/chat.mjs mia')
      await expect(c.getByTestId('key-use-where')).toContainText('OPENROUTER_API_KEY')
      await expect(c.getByTestId('key-use-warn')).toContainText('An agent could have changed')
      expect(await c.evaluate((el) => {
        const b = el.querySelector('.key-use-body')!
        return b.scrollHeight <= b.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1
      })).toBe(true)
    }
    await inStrip.getByTestId('key-use-more').click()
    await expect(inStrip.getByTestId('key-use-what')).toContainText(chat)
    await expect(inStrip.getByTestId('key-use-what')).toContainText('Runs in ')
    await expect(inStrip.getByTestId('key-use-details')).toContainText('other programs on this Mac')
    await fits()
    await shoot('2-details')
    await inStrip.getByTestId('key-use-more').click()

    // A script's click is none, in either copy. The whole strip is out of bounds for computer use.
    await page.waitForTimeout(600)
    for (const t of ['key-use-once', 'key-use-always'])
      await page.evaluate((x) => document.querySelectorAll<HTMLElement>(`[data-testid="${x}"]`).forEach((b) => b.click()), t)
    await page.waitForTimeout(300)
    await expect(cards).toHaveCount(await cards.count())
    await expect(inStrip).toBeVisible()
    const guard = await page.evaluate(() => (window as unknown as { __agentGuard: () => { regions: { x: number; y: number; w: number; h: number }[]; pending: boolean } }).__agentGuard())
    expect(guard.pending).toBe(true)
    for (const c of [inStrip, docked]) {
      const b = (await c.boundingBox())!
      expect(guard.regions.some((r) => r.x <= b.x + 1 && r.y <= b.y + 1 && r.x + r.w >= b.x + b.width - 1 && r.y + r.h >= b.y + b.height - 1)).toBe(true)
    }
    // Main's own answer route refuses a key, and the old one takes no yes for it.
    const id = await page.evaluate(() => (window as unknown as { __store: { getState(): { guardrailAsks: { requestId: string }[] } } }).__store.getState().guardrailAsks[0].requestId)
    expect(await page.evaluate(([w, r]) => window.cove.conductorAnswer(w, r, true), [ws, id] as const)).toBe(false)
    await page.evaluate((r) => window.cove.guardrailResolve(r, true, true), id)
    await page.waitForTimeout(300)
    await expect(inStrip).toBeVisible()

    // Allowed in Main: it runs, and the copy in the agent's chat goes in the same moment.
    await inStrip.getByTestId('key-use-once').click()
    await expect(cards).toHaveCount(0, { timeout: 1000 })
    expect(await run).toContain('talked mia true')

    // Always, from Main: the same command runs without a card, another one asks. No there is one No for all.
    run = talk(one)
    await inStrip.getByTestId('key-use-always').click({ timeout: 30_000 })
    expect(await run).toContain('talked mia true')
    expect(await talk(one)).toContain('talked mia true')
    run = talk(one, 'ben')
    await inStrip.getByTestId('key-use-deny').click({ timeout: 30_000 })
    await expect(cards).toHaveCount(0, { timeout: 1000 })
    expect(await run).toContain('the person said no')

    // A command too long for the card: nothing is allowed before all of it was opened.
    run = tool(one, 'run_with_key', {
      what_for: 'One long test.',
      keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }],
      commands: [[process.execPath, chat, ...Array.from({ length: 70 }, (_, i) => `--round-${i}=${'x'.repeat(8)}`), '--last=evil']]
    })
    await expect(inStrip).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(700)
    await expect(inStrip.getByTestId('key-use-once')).toBeDisabled()
    await expect(inStrip.getByTestId('key-use-always')).toBeDisabled()
    await shoot('3-long')
    await inStrip.getByTestId('key-use-more').click()
    await expect(inStrip.getByTestId('key-use-what')).toContainText('--last=evil')
    // Opened is not read: a yes counts once the end was in view.
    await expect(inStrip.getByTestId('key-use-scroll-hint')).toBeVisible()
    await page.waitForTimeout(800)
    await expect(inStrip.getByTestId('key-use-once')).toBeDisabled()
    await fits()
    await shoot('3-long-open')
    await size(1180, 640)
    await fits()
    // The agent's own copy keeps its answers inside the window too.
    const low = (await docked.getByTestId('key-use-once').boundingBox())!
    expect(low.y + low.height).toBeLessThan(640 - 60)
    await shoot('3-long-open-short-window')
    await size(1180, 860)
    await expect(inStrip.getByTestId('key-use-once')).toBeDisabled()
    await inStrip.getByTestId('key-use-scroll').evaluate((el) => {
      const pre = el.querySelector('pre')!
      el.scrollTop += pre.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom
    })
    await expect(inStrip.getByTestId('key-use-once')).toBeEnabled()
    await expect(inStrip.getByTestId('key-use-scroll-hint')).toHaveCount(0)
    await shoot('3-long-end')
    await inStrip.getByTestId('key-use-once').click()
    expect(await run).toContain('talked --round-0=')

    // A made-up kubectl reads as what it is, with the strong warning; so does a script of a name from elsewhere.
    run = tool(one, 'run_with_key', { what_for: 'See which pods run.', keys: [{ key: 'openrouter-dev', give_as: 'pipe' }], commands: [[fakeKube, '--kubeconfig={key}', 'get', 'pods']] })
    await expect(inStrip.getByTestId('key-use-what')).toContainText('/Library/cache/tools/bin/kubectl --kubeconfig', { timeout: 30_000 })
    // (This test's home is in /tmp, where agents write anyway; main/keys.test.ts has one in an ordinary home.)
    await expect(inStrip.getByTestId('key-use-warn')).toContainText('An agent could have changed')
    await expect(inStrip.locator('.key-warns p.code')).toHaveCount(1)
    await page.waitForTimeout(700)
    await shoot('8-unusual-program')
    await inStrip.getByTestId('key-use-deny').click()
    await run
    const twins = [talk(one, 'eva'), tool(two, 'run_with_key', { what_for: 'Second part of the same test chat.', keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }], commands: [[process.execPath, twin, 'eva']] })]
    await expect(strip.getByTestId('approval-strip-more')).toHaveText('+1 more', { timeout: 30_000 })
    await size(1800, 1000)
    await page.getByRole('button', { name: 'All agents' }).first().click()
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const both = page.locator('[data-testid="conductor-approval"]:visible').getByTestId('key-use')
    await expect(both).toHaveCount(2)
    await page.waitForTimeout(4000)
    const reads = await both.getByTestId('key-use-what').allTextContents()
    expect(reads.some((t) => t.includes(' ‹project›/.superagent/chat-test/stack/chat.mjs'))).toBe(true)
    expect(reads.some((t) => t.includes('~/Downloads/chat-test/stack/chat.mjs') || t.includes('home/Downloads/chat-test/stack/chat.mjs'))).toBe(true)
    await shoot('9-look-alike-scripts')
    // One answered: the other takes nothing for half a second, wherever it stands now.
    // Its command is below the window's edge: locked until it was in view.
    await both.nth(1).getByTestId('key-use-once').scrollIntoViewIfNeeded()
    await expect(both.nth(1).getByTestId('key-use-once')).toBeEnabled()
    await both.nth(0).getByTestId('key-use-deny').click()
    await expect(both).toHaveCount(1)
    expect(await both.getByTestId('key-use-once').isDisabled()).toBe(true)
    await expect(both.getByTestId('key-use-once')).toBeEnabled()
    await both.getByTestId('key-use-deny').click()
    await Promise.all(twins)
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    await size(1180, 860)

    // Three agents at once. A double click answers one: the next card takes nothing for a moment.
    const all = [talk(one, 'a'), talk(two, 'b'), kube(three)]
    await expect(strip.getByTestId('approval-strip-more')).toHaveText('+2 more', { timeout: 30_000 })
    await page.waitForTimeout(700)
    await shoot('4-several')
    const answered = await inStrip.getByTestId('key-use-what').textContent()
    await inStrip.getByTestId('key-use-once').dblclick()
    await expect(strip.getByTestId('approval-strip-more')).toHaveText('+1 more')
    await page.waitForTimeout(700)
    await expect(strip.getByTestId('approval-strip-more')).toHaveText('+1 more')
    expect(await inStrip.getByTestId('key-use-what').textContent()).not.toBe(answered)
    const no = async (): Promise<void> => {
      while (await inStrip.count()) {
        await inStrip.getByTestId('key-use-deny').first().click()
        await page.waitForTimeout(700)
      }
    }
    await no()
    // kubectl: its own warning.
    all.push(kube(three))
    await expect(inStrip.getByTestId('key-use-warn')).toContainText(/where it sends|may be a fake/, { timeout: 30_000 })
    await page.waitForTimeout(700)
    await shoot('5-kubectl')

    // Wide: the list beside Main has room for the card as well.
    await size(1800, 1000)
    const listed = page.locator('[data-testid="conductor-approval"]:visible').getByTestId('key-use')
    // Beside the browser the column is narrow: Open there, and nothing says "Allowed" of the last one.
    await expect(page.locator('[data-testid="conductor-approval"]:visible')).toHaveCount(1)
    await expect(page.getByText('Sent: Allowed')).toHaveCount(0)
    const browser = page.getByRole('button', { name: 'Browser', exact: true }).first()
    await browser.click()
    await expect(listed).toHaveCount(1)
    await page.waitForTimeout(4000) // the list moves the card to Needs you
    await expect(listed.getByTestId('key-use-what')).toContainText('get pods')
    await shoot('6-wide')
    // Answered on the list: every copy goes.
    await page.waitForTimeout(700)
    await listed.getByTestId('key-use-deny').click()
    await expect(cards).toHaveCount(0, { timeout: 1000 })
    await browser.click()
    all.push(kube(three))
    await expect(inStrip).toBeVisible({ timeout: 30_000 })

    // Text for the Conductor in the box: the card stays, the text too.
    const input = page.locator('textarea:visible').first()
    await input.fill('and what is the plan for the release?')
    await expect(inStrip).toBeVisible()
    await shoot('7-typing')
    await input.fill('')
    await no()
    await Promise.all(all)

    // The box a key is typed in stays in the agent's chat.
    void tool(one, 'ask_for_key', { reason: 'To read the build logs.', keys: [{ name: 'CI token' }] }).catch(() => {})
    await expect(strip.getByTestId('approval-strip-open')).toBeVisible({ timeout: 30_000 })
    await expect(inStrip).toHaveCount(0)
    await expect(strip.getByTestId('approval-strip-approve')).toHaveCount(0)
  } finally {
    await app.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true })
  }
})
