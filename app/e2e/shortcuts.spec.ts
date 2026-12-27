import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * The keyboard (shared/shortcut-sheet.ts): the menus carry the new chords, the Conductor's agents
 * list walks with ↑/↓ (⌥↑/⌥↓ while typing, never plain arrows over typed text), Return opens,
 * Esc / ⌘[ go back, ⌘] forward, ⌘⇧I lands on a question whose 1–9 pick and Esc says Not now,
 * ⌥⌘↑/↓ and ⌃Tab move between the projects' Conductors, ⌘1–9 pick a project, ⌃⌘A hides the
 * agents, ⌘/ and ? show the sheet. Playwright cannot press a native menu accelerator, so the menu
 * items are read and the message they send is delivered; the page's own keys are really pressed.
 * SHOT=<folder> saves the sheet, the selection and a question, light and dark.
 */
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`

const ASK =
  '```ask\n{"question": "Ship the onboarding copy now?", "multiple": false, "options": [{"label": "Yes, ship it"}, {"label": "Wait for review"}, {"label": "Drop it"}]}\n```'

const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-k', model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Noted.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

let app: ElectronApplication
let page: Page
let A = ''
let B = ''
let ids: Record<string, string> = {}
const dirs: string[] = []
let log = ''

const menu = (channel: string): Promise<void> =>
  app.evaluate(({ BrowserWindow }, c) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(c)
  }, channel)

const list = (): ReturnType<Page['locator']> =>
  page.locator('[data-testid=conductor-panel]:visible .cd-view:not(.cd-out)')
const selected = (): Promise<string | null> =>
  list()
    .locator('.cr.kb-sel')
    .first()
    .getAttribute('data-chat', { timeout: 2000 })
    .catch(() => null)
const composer = (): ReturnType<Page['locator']> =>
  page.locator('[data-conductor-main] textarea.easy-input:visible').first()

const shot = async (name: string): Promise<void> => {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(process.env.SHOT, `keys-${name}-${theme}.png`) })
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
}

test.beforeAll(async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-keys-data-'))
  const projA = mkdtempSync(join(tmpdir(), 'cove-keys-a-'))
  const projB = mkdtempSync(join(tmpdir(), 'cove-keys-b-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-keys-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-keys-home-'))
  dirs.push(data, projA, projB, fake, home)
  log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(projA, 'README.md'), '# a\n')
  writeFileSync(join(projB, 'README.md'), '# b\n')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const launch = (): Promise<ElectronApplication> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: projA,
        COVE_E2E_MCP_URL_FILE: urlFile,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        FAKE_LOG: log,
        HOME: home,
        NODE_ENV: 'production'
      }
    })
  app = await launch()
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  const made = await page.evaluate(async (pathB) => {
    const tree = await window.cove.storeTree()
    const group = tree[0]
    const a = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
    const out: Record<string, string> = {}
    for (const [k, title] of [
      ['one', 'Fix the login redirect'],
      ['two', 'Pricing page copy'],
      ['ask', 'Onboarding copy'],
      ['four', 'Settings polish'],
      ['five', 'Release notes']
    ]) {
      out[k] = await window.cove.chatCreate(a.id)
      await window.cove.chatUpdate(out[k], { title })
    }
    await window.cove.conductorEnable(a.id, Object.values(out))
    const { workspaceId: b } = await window.cove.createWorkspace(group.id, 'second-project', pathB)
    out.b1 = await window.cove.chatCreate(b)
    await window.cove.chatUpdate(out.b1, { title: 'Second project agent' })
    await window.cove.conductorEnable(b, [out.b1])
    return { a: a.id, b, ids: out }
  }, projB)
  A = made.a
  B = made.b
  ids = made.ids
  await page.waitForTimeout(500)
  await app.close()
  execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db')], {
    input: [
      'BEGIN;',
      ev(ids.ask, 1, 'user', { text: 'Write the onboarding copy' }),
      ev(ids.ask, 2, 'assistant', { text: `The copy is ready.\n\n${ASK}` }),
      ev(ids.one, 1, 'user', { text: 'Fix the redirect' }),
      ev(ids.one, 2, 'assistant', { text: 'Fixed and pushed.' }),
      'COMMIT;'
    ].join('\n')
  })
  app = await launch()
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.removeItem('cove.agentsHidden')
    localStorage.setItem('cove.e2e', '1')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
})

test.afterAll(async () => {
  await app?.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('the menus carry the new chords', async () => {
  const menus = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!.items.map((m) => ({
      label: m.label,
      items: (m.submenu?.items ?? []).map((i) => ({
        label: i.label,
        accelerator: i.accelerator ?? null,
        visible: i.visible
      }))
    }))
  )
  const find = (menuLabel: string, label: string): { accelerator: string | null } | undefined =>
    menus.find((m) => m.label === menuLabel)?.items.find((i) => i.label === label)
  expect(find('File', 'New Chat in Project')?.accelerator).toBe('CmdOrCtrl+T')
  expect(find('File', 'New Project…')?.accelerator).toBe('CmdOrCtrl+N')
  expect(find('Edit', 'Find…')?.accelerator).toBe('CmdOrCtrl+F')
  expect(find('View', 'Toggle Agents Column')?.accelerator).toBe('Control+Command+A')
  expect(find('Go', 'Conductor')?.accelerator).toBe('CmdOrCtrl+Shift+C')
  expect(find('Go', "Previous Project's Conductor")?.accelerator).toBe('Alt+CmdOrCtrl+Up')
  expect(find('Go', "Next Project's Conductor")?.accelerator).toBe('Alt+CmdOrCtrl+Down')
  expect(find('Go', 'Back to Agents')?.accelerator).toBe('CmdOrCtrl+[')
  expect(find('Go', 'Next Agent')?.accelerator).toBe('CmdOrCtrl+]')
  expect(find('Go', 'Newest Question for You')?.accelerator).toBe('CmdOrCtrl+Shift+I')
  expect(find('Go', 'Project 3')?.accelerator).toBe('CmdOrCtrl+3')
  expect(find('Chat', 'Focus Message Box')?.accelerator).toBe('CmdOrCtrl+L')
  expect(find('Chat', 'Jump to Newest Message')?.accelerator).toBe('CmdOrCtrl+Down')
  expect(find('Chat', 'Stop Agent')?.accelerator).toBe('CmdOrCtrl+.')
  expect(find('Help', 'Keyboard Shortcuts')?.accelerator).toBe('CmdOrCtrl+/')
  // The Go menu sits between View and Window, like Finder's.
  const order = menus.map((m) => m.label)
  expect(order.indexOf('Go')).toBeGreaterThan(order.indexOf('View'))
  expect(order.indexOf('Go')).toBeLessThan(order.indexOf('Window'))
})

test('⌘⇧C opens the Conductor; ↑/↓ walk the agents outside the box, ⌥↑/⌥↓ from it', async () => {
  test.setTimeout(90_000)
  await page.evaluate((id) => window.__store?.getState().setActive(id), A)
  await menu('menu:conductor')
  await expect(list().getByTestId('conductor-session')).toHaveCount(5, { timeout: 15_000 })
  const order = await list()
    .getByTestId('conductor-session')
    .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.chat!))

  // Message box focused, even empty: plain arrows are the box's (earlier messages), ⌥ arrows walk.
  await composer().click()
  await page.keyboard.press('ArrowDown')
  await expect.poll(selected).toBeNull()
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(selected).toBe(order[0])
  await page.keyboard.press('Alt+ArrowDown')
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(selected).toBe(order[2])
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(selected).toBe(order[1])
  await shot('agents-selected')

  // Text in the box: plain arrows are the box's, ⌥ arrows still walk.
  await page.keyboard.type('a draft')
  await page.keyboard.press('ArrowDown')
  await expect.poll(selected).toBe(order[1])
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(selected).toBe(order[2])
  // Esc never throws the draft away.
  await page.keyboard.press('Escape')
  await expect(composer()).toHaveValue('a draft')
  await composer().fill('')

  // Not focused anywhere: the arrows still walk, and stop at the ends.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown')
  await expect.poll(selected).toBe(order[order.length - 1])
})

test('Return opens the selected agent; Esc and ⌘[ go back; ⌘] goes forward', async () => {
  test.setTimeout(60_000)
  const insp = page.getByTestId('conductor-inspector')
  const sel = (await selected())!
  await page.keyboard.press('Enter')
  await expect(insp).toBeVisible()
  await expect(insp).toHaveAttribute('data-chat', sel)
  // Esc back to the list, which keeps the agent you came from selected.
  await page.keyboard.press('Escape')
  await expect(insp).toHaveCount(0)
  await expect.poll(selected).toBe(sel)
  // ⌘] reopens it, ⌘[ goes back.
  await page.keyboard.press('Meta+BracketRight')
  await expect(insp).toHaveAttribute('data-chat', sel)
  await page.keyboard.press('Meta+BracketLeft')
  await expect(insp).toHaveCount(0)
  // From the Conductor's empty message box too: Return opens, Esc comes back.
  await composer().click()
  await page.keyboard.press('Enter')
  await expect(insp).toHaveAttribute('data-chat', sel)
  await page.keyboard.press('Escape')
  await expect(insp).toHaveCount(0)
  // Esc on the list lets go of the selection.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Escape')
  await expect.poll(selected).toBeNull()
})

test('⌘⇧I lands on the question: Esc is Not now, a number picks the option', async () => {
  test.setTimeout(60_000)
  await expect(list().getByTestId('conductor-card-ask')).toBeVisible({ timeout: 15_000 })
  await menu('menu:question')
  const first = list().locator('[data-testid=conductor-card-ask] .easy-choice').first()
  await expect(first).toBeFocused()
  await shot('question-numbers')
  await page.keyboard.press('Escape')
  await expect(list().getByTestId('conductor-ask-aside')).toBeVisible()
  await list().getByTestId('conductor-ask-show').click()
  await menu('menu:question')
  await expect(
    list().locator('[data-testid=conductor-card-ask] .easy-choice').first()
  ).toBeFocused()
  await page.keyboard.press('2')
  await expect(list().getByTestId('conductor-sent')).toContainText('Wait for review')
  await expect
    .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''))
    .toContain('Wait for review')
})

test('between Conductors: ⌥⌘↓/↑, ⌃Tab, ⌘1–9', async () => {
  test.setTimeout(60_000)
  const active = (): Promise<string | null> =>
    page.evaluate(() => window.__store?.getState().activeWorkspaceId ?? null)
  await menu('menu:conductor-next')
  await expect.poll(active).not.toBe(A)
  await expect.poll(active).toBe(B)
  await expect(list().getByTestId('conductor-session')).toHaveCount(1, { timeout: 15_000 })
  await menu('menu:conductor-prev')
  await expect.poll(active).toBe(A)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Control+Tab')
  await expect.poll(active).toBe(B)
  await page.keyboard.press('Control+Shift+Tab')
  await expect.poll(active).toBe(A)
  await menu('menu:project-2')
  await expect.poll(active).toBe(B)
  await menu('menu:project-1')
  await expect.poll(active).toBe(A)
  await expect(list().getByTestId('conductor-session')).toHaveCount(5, { timeout: 15_000 })
})

test('⌃⌘A hides the agents column and brings it back', async () => {
  await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1)
  await menu('menu:toggle-agents')
  await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(0)
  await expect(composer()).toBeVisible()
  await menu('menu:toggle-agents')
  await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1)
})

test('⌘L and / focus the message box; ⌘F searches the agents or opens the palette', async () => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await menu('menu:focus-composer')
  await expect(composer()).toBeFocused()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('/')
  await expect(composer()).toBeFocused()
  await expect(composer()).toHaveValue('')
  // Five agents: no search field on the list, so ⌘F is the palette.
  await menu('menu:find')
  await expect(page.locator('.cmdk-backdrop')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.cmdk-backdrop')).toHaveCount(0)
})

test('⌘/ and ? show the cheat sheet; Esc closes it', async () => {
  await menu('menu:shortcuts')
  const sheet = page.getByTestId('shortcut-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText('Move through the agents')
  await expect(sheet).toContainText("Previous / next project's Conductor")
  await shot('sheet')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Shift+Slash')
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  // Typing ? in the message box is just a question mark.
  await composer().click()
  await page.keyboard.type('why?')
  await expect(sheet).toHaveCount(0)
  await expect(composer()).toHaveValue('why?')
  await composer().fill('')
})
