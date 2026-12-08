import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'
import { execSync, spawn } from 'child_process'

/**
 * A project whose agent browses in the user's real Brave: pick it, then drive it
 * with the agent's own tools (called over the tool server, as an agent would),
 * and check the pane streams that tab live. Needs Brave installed, so it skips
 * where it isn't (CI).
 */

const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
test.skip(!existsSync(BRAVE), 'Brave is not installed')

let app: ElectronApplication
let window: Page

/** With the browser pane open the chat is narrow, and its settings are folded
 *  into the agent's logo in the message box; open them so a pill can be reached. */
async function unfoldControls(): Promise<void> {
  const summary = window.locator('.easy-input-agent:visible').first()
  if ((await summary.isVisible()) && (await summary.getAttribute('aria-expanded')) !== 'true')
    await summary.click()
}
let userDataDir: string
let projectDir: string
let mcpUrl: string
let wsId: string
let chatId: string
let site: Server
let siteUrl: string
let everyday: string

/** Call one of the agent's tools, the way Claude Code does over HTTP. */
async function tool(name: string, args: Record<string, unknown>, chat = chatId): Promise<string> {
  // With the chat, as a real session's tool calls are: the pane is per chat.
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chat)}`,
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
    result?: { content: { text?: string; data?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  // Text, or an image's base64 (browser_screenshot).
  return msg.result!.content.map((c) => c.text ?? c.data ?? '').join('\n')
}

const braveProfile = (): string => join(userDataDir, 'browsers', 'brave')
/** Any process still using that profile. The [-] keeps pgrep from matching its own shell. */
const braveRunning = (): string =>
  execSync(`pgrep -f ${JSON.stringify('[-]-user-data-dir=' + braveProfile())} || true`)
    .toString()
    .trim()
/**
 * A stand-in for the user's everyday Brave profile, signed in to a shop and a
 * bank: Chromium's cookie schema (v24), values stored unencrypted, which
 * Chromium also reads. The real encrypted path is sign-ins.test.ts.
 */
function everydayFixture(dir: string): void {
  const expires = (Date.now() + 86_400_000) * 1000 + 11_644_473_600_000_000
  const row = (host: string, name: string, value: string): string =>
    `INSERT INTO cookies VALUES (13400000000000000,'${host}','','${name}','${value}',X'','/',${expires},0,0,13400000000000000,1,1,1,0,1,80,13400000000000000,0,0);`
  execSync(`sqlite3 '${join(dir, 'Cookies')}'`, {
    input: [
      'CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);',
      "INSERT INTO meta VALUES ('version','24'),('last_compatible_version','24');",
      'CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,top_frame_site_key TEXT NOT NULL,name TEXT NOT NULL,value TEXT NOT NULL,encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL,is_secure INTEGER NOT NULL,is_httponly INTEGER NOT NULL,last_access_utc INTEGER NOT NULL,has_expires INTEGER NOT NULL,is_persistent INTEGER NOT NULL,priority INTEGER NOT NULL,samesite INTEGER NOT NULL,source_scheme INTEGER NOT NULL,source_port INTEGER NOT NULL,last_update_utc INTEGER NOT NULL,source_type INTEGER NOT NULL,has_cross_site_ancestor INTEGER NOT NULL);',
      'CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);',
      row('admin.shopfixture.test', 'sid', 'shop'),
      row('.bankfixture.test', 'b', 'bank')
    ].join('\n')
  })
}

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-ext-data-'))
  everyday = mkdtempSync(join(tmpdir(), 'cove-e2e-everyday-'))
  everydayFixture(everyday)
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-ext-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  site = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(
      '<meta name="viewport" content="width=device-width"><title>Shop</title>' +
        '<h1 style="width:1100px">A heading too wide for a phone</h1>'
    )
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`

  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_EVERYDAY_PROFILE: everyday,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
  const tree = await window.evaluate(() => window.cove.storeTree())
  wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
  await window.click('.sidebar-item:has-text("e2e-project")')
  // A conversation to act for, made the way a person would (the seeded project
  // starts without one): ⌘K → New chat, which also makes it the active chat.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
  )
  await window.waitForSelector('.cmdk-panel')
  await window.keyboard.type('New chat')
  await window.keyboard.press('Enter')
  await expect
    .poll(async () => (await window.evaluate((id) => window.cove.chatList(id), wsId)).length)
    .toBeGreaterThan(0)
  chatId = (await window.evaluate((id) => window.cove.chatList(id), wsId))[0].id
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  // Quitting Superagent quits the Brave it started (closeExternalBrowsers).
  await new Promise((r) => setTimeout(r, 2000))
  const left = braveRunning()
  for (const dir of [userDataDir, projectDir, everyday])
    rmSync(dir, { recursive: true, force: true })
  expect(left, 'Brave should quit with Superagent').toBe('')
})

test('the project offers the installed browsers and starts on the built-in one', async () => {
  const list = await window.evaluate(() => window.cove.browsersList())
  expect(list.map((b) => b.id)).toEqual(expect.arrayContaining(['builtin', 'brave']))
  expect(await window.evaluate((id) => window.cove.browsersGet(id), `${wsId}::${chatId}`)).toBe(
    'builtin'
  )
})

/** Answer the next ask to use the user's browser with "Use", from the window:
 *  for a chat that is not on screen, whose card is not drawn. Listening has
 *  started by the time this resolves. */
async function useWhenAsked(): Promise<void> {
  await window.evaluate(() => {
    const off = window.cove.onGuardrailAsk((a) => {
      if (a.kind !== 'browser') return
      off()
      window.cove.guardrailResolve(a.requestId, true, false)
    })
  })
}

test("the agent moves to the user's browser once the user agrees, and back", async () => {
  // The user never names a browser: the agent picks theirs (the Mac's default if
  // it can drive it, else the first installed of Brave, Chrome, Edge), and asks
  // first (browser-ask.spec.ts covers the card itself).
  const pending = tool('browser_use', { which: 'yours' })
  const card = window.locator('.easy-browser-ask:visible')
  await card.getByRole('button', { name: 'Use Brave' }).click({ timeout: 10_000 })
  expect(await pending).toContain('Brave')
  expect(await window.evaluate((id) => window.cove.browsersGet(id), `${wsId}::${chatId}`)).toBe(
    'brave'
  )
  // Navigate says where it landed, since the user can switch mid-conversation.
  expect(await tool('browser_navigate', { url: siteUrl })).toContain('(in Brave)')
  await expect(window.locator('.pane-source:visible')).toHaveAttribute('aria-label', /Brave/, {
    timeout: 10_000
  })
  expect(await tool('browser_use', { which: 'built-in' })).toContain('built-in')
  expect(await window.evaluate((id) => window.cove.browsersGet(id), `${wsId}::${chatId}`)).toBe(
    'builtin'
  )
})

test('a chat the Mac is not showing still gets a browser when its agent asks', async () => {
  // Driven from the phone, a chat's agent can run before the window has ever
  // shown it — so nothing has made its pane. The tool used to answer "No
  // browser pane … is the browser open?"; it should make one and carry on.
  const other = await window.evaluate((id) => window.cove.chatCreate(id), wsId)
  const answer = await tool('browser_navigate', { url: siteUrl }, other)
  expect(answer).not.toContain('No browser pane')
  expect(answer).toMatch(/Shop|127\.0\.0\.1/)
})

test('the browser stays live while the agent waits for you', async () => {
  // The waiting card sits in the chat column beside the browser. It used to
  // freeze the browser into a still picture for as long as the agent waited —
  // including when what it waited for was you, in that browser.
  await tool('browser_navigate', { url: siteUrl })
  const attached = (): Promise<number> =>
    app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length
    )
  await expect.poll(attached, { timeout: 10_000 }).toBeGreaterThan(0)
  const before = await attached()
  const pending = tool('browser_ask_user', { what: 'Log in on the page, then press Done.' })
  const card = window.locator('.easy-handoff:visible')
  await expect(card).toContainText('Log in on the page')
  await window.waitForTimeout(800)
  expect(await attached()).toBe(before)
  await card.getByRole('button', { name: 'Done' }).click()
  await pending
})

test('picking Brave launches it with its own profile', async () => {
  const res = await window.evaluate(
    (id) => window.cove.browsersSet(id, 'brave'),
    `${wsId}::${chatId}`
  )
  expect(res.ok).toBe(true)
  // Shown right away: the pane streams Brave's own tab before the agent has
  // done anything, instead of "Waiting for the agent to open a page".
  const browserBtn = window.locator('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
  if ((await browserBtn.getAttribute('title')) !== 'Hide the browser') await browserBtn.click()
  await expect(window.locator('.external-pane-view img')).toBeVisible({ timeout: 15_000 })
  await expect(window.locator('.external-pane-url')).not.toContainText('Waiting for the agent')
  expect(await window.evaluate((id) => window.cove.browsersGet(id), `${wsId}::${chatId}`)).toBe(
    'brave'
  )
  // Its profile is Superagent's, under the app's data folder — never the user's own.
  expect(existsSync(join(userDataDir, 'browsers', 'brave'))).toBe(true)
})

test("one chat's browser is its own: another chat in the project stays where it was", async () => {
  // This chat is on Brave now. A new chat in the same project starts on the
  // built-in browser, and its agent moving to the user's browser and back
  // leaves this chat alone — it used to switch every chat in the project.
  const other = await window.evaluate((id) => window.cove.chatCreate(id), wsId)
  const get = (c: string): Promise<string> =>
    window.evaluate((scope) => window.cove.browsersGet(scope), `${wsId}::${c}`)
  expect(await get(chatId)).toBe('brave')
  expect(await get(other)).toBe('builtin')
  await tool('browser_use', { which: 'built-in' }, other)
  expect(await get(chatId)).toBe('brave')
  await useWhenAsked()
  await tool('browser_use', { which: 'yours' }, other)
  expect(await get(other)).toBe('brave')
  await tool('browser_use', { which: 'built-in' }, other)
  expect(await get(other)).toBe('builtin')
  expect(await get(chatId)).toBe('brave')
})

test('bringing sign-ins over copies only the sites you tick', async () => {
  await unfoldControls()
  const pill = window.locator('.easy-control-btn:has(.easy-control-key:text-is("Browser"))').first()
  await expect(pill.locator('.easy-control-val')).toHaveText('Brave')
  await pill.click()
  // Each browser shows its own app icon.
  await expect(
    window.locator('.easy-control-item:has-text("Brave") img.easy-browser-icon')
  ).toBeVisible()
  await expect(
    window.locator('.easy-control-item:has-text("Superagent") img.easy-browser-icon')
  ).toBeVisible()
  await window.locator('.easy-control-item:has-text("Bring sign-ins over")').click()
  const dialog = window.getByRole('dialog', { name: 'Bring sign-ins over' })
  await expect(dialog.locator('.signins-row')).toHaveText(['bankfixture.test', 'shopfixture.test'])
  await dialog.getByText('shopfixture.test').click()
  await dialog.getByRole('button', { name: 'Bring over 1 site' }).click()
  await expect(dialog).toContainText('now signed in to shopfixture.test', { timeout: 20_000 })
  await dialog.getByRole('button', { name: 'Done' }).click()
  // The agent's profile has the shop's sign-in and not the bank's.
  const hosts = execSync(
    `sqlite3 '${join(userDataDir, 'browsers', 'brave', 'Default', 'Cookies')}' 'SELECT host_key FROM cookies'`
  )
    .toString()
    .trim()
    .split('\n')
  expect(hosts).toContain('admin.shopfixture.test')
  expect(hosts).not.toContain('.bankfixture.test')
})

test("the agent's navigate drives Brave, and the pane streams it live", async () => {
  const out = await tool('browser_navigate', { url: siteUrl })
  expect(out).toContain('127.0.0.1')
  await expect(window.locator('.external-pane')).toBeVisible({ timeout: 10_000 })
  await expect(window.locator('.pane-source:visible')).toHaveAttribute('aria-label', /Brave/)
  await expect(window.locator('.external-pane-view img')).toBeVisible({ timeout: 10_000 })
  await expect(window.locator('.external-pane-url')).toContainText('127.0.0.1')
  await expect(window.locator('.pane-source.live')).toHaveText('Brave')
  expect(await tool('browser_evaluate', { expression: 'document.title' })).toContain('Shop')
})

test('the agent checks the page at phone size in Brave', async () => {
  expect(await tool('browser_set_viewport', { viewport: 'mobile' })).toContain('mobile')
  expect(
    await tool('browser_evaluate', { expression: 'document.documentElement.clientWidth' })
  ).toBe('390')
  const wide = Number(
    await tool('browser_evaluate', { expression: 'document.documentElement.scrollWidth' })
  )
  expect(wide).toBeGreaterThan(390)
  await tool('browser_set_viewport', { viewport: 'desktop' })
})

test('click, type, read and screenshot work in Brave', async () => {
  await tool('browser_evaluate', {
    expression: `(() => { document.body.innerHTML = '<input id="q"><button onclick="document.title=document.getElementById(\\'q\\').value">Go</button>'; return 1 })()`
  })
  // As an agent does: read the page (which numbers what can be clicked), then act.
  const page = await tool('browser_read_page', {})
  expect(page).toContain('Go')
  await tool('browser_click', { index: 0 })
  await tool('browser_type', { text: 'hello' })
  await tool('browser_click', { text: 'Go' })
  expect(await tool('browser_evaluate', { expression: 'document.title' })).toContain('hello')
  const shot = await tool('browser_screenshot', {})
  expect(Buffer.from(shot, 'base64').subarray(1, 4).toString()).toBe('PNG')
})

test('fields, a select, dialogs, scrolling and a file work in Brave too', async () => {
  const html =
    '<label for=n>Your name</label><input id=n name=who value=Ada>' +
    '<label for=c>Colour</label><select id=c name=colour><option>Red</option><option>Blue</option></select>' +
    "<button onclick=\"document.title = 'c:' + confirm('Sure?')\">Ask</button>" +
    "<button onclick=\"document.title = 'p:' + prompt('Name?', 'x')\">Name it</button>" +
    '<input type=file id=f style=display:none onchange="document.title = \'f:\' + this.files[0].name">' +
    '<div style=height:3000px></div><button onclick="document.title = \'end\'">The end</button>'
  await tool('browser_evaluate', {
    expression: `(document.body.innerHTML = ${JSON.stringify(html)}, 1)`
  })
  const title = (): Promise<string> => tool('browser_evaluate', { expression: 'document.title' })

  const page = await tool('browser_read_page', {})
  expect(page).toContain('"label":"Your name"')
  expect(page).toContain('"value":"Ada"')
  expect(page).toContain('"options":["Red","Blue"]')
  expect(page).toContain('"fileInputs"')

  expect(await tool('browser_select_option', { text: 'Colour', option: 'Blue' })).toContain('Blue')
  expect(
    await tool('browser_evaluate', { expression: 'document.getElementById("c").value' })
  ).toContain('Blue')

  // A question is answered Cancel and reported; told to, OK.
  expect(await tool('browser_click', { text: 'Ask' })).toContain('"Sure?" — answered Cancel')
  expect(await title()).toContain('c:false')
  await tool('browser_dialog', { accept: true })
  expect(await tool('browser_click', { text: 'Ask' })).toContain('answered OK')
  expect(await title()).toContain('c:true')
  await tool('browser_dialog', { accept: true, text: 'Zed' })
  expect(await tool('browser_click', { text: 'Name it' })).toContain('answered "Zed"')
  expect(await title()).toContain('p:Zed')

  expect(await tool('browser_scroll', { direction: 'bottom' })).toContain('(the bottom)')
  await tool('browser_click', { text: 'The end' })
  expect(await title()).toContain('end')

  const file = join(userDataDir, 'for-brave.txt')
  writeFileSync(file, 'x')
  expect(await tool('browser_upload_file', { paths: [file] })).toContain('for-brave.txt')
  await expect.poll(title).toContain('f:for-brave.txt')

  expect(await tool('browser_reload', {})).toContain('Now at')
  expect(await title()).toContain('Shop')
})

test('asking the user for help waits for Done', async () => {
  // Listen first, then ask — the ask reaches the window like a permission prompt.
  await window.evaluate(() => {
    ;(window as unknown as { __ask: Promise<unknown> }).__ask = new Promise((resolve) => {
      const off = window.cove.onGuardrailAsk((a) => {
        off()
        resolve(a)
      })
    })
  })
  const pending = tool('browser_ask_user', {
    what: 'Solve the check on the page, then press Done.'
  })
  const ask = (await window.evaluate(
    () => (window as unknown as { __ask: Promise<unknown> }).__ask
  )) as { requestId: string; kind: string; preview: string }
  expect(ask.kind).toBe('handoff')
  expect(ask.preview).toContain('Solve the check')
  // Readable in both themes: the message is in the card's own ink, well apart
  // from its background (it was near-black on the dark card).
  const card = window.locator('.easy-handoff:visible')
  await expect(card.locator('.easy-handoff-what')).toContainText('Solve the check')
  for (const colorScheme of ['dark', 'light'] as const) {
    await window.emulateMedia({ colorScheme })
    const [ink, paper] = await card.evaluate((el) => {
      const what = el.querySelector('.easy-handoff-what')!
      return [getComputedStyle(what).color, getComputedStyle(el).backgroundColor]
    })
    const lum = (rgb: string): number => {
      const [r, g, b] = (rgb.match(/\d+/g) ?? []).slice(0, 3).map((v) => {
        const c = Number(v) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [hi, lo] = [lum(ink), lum(paper)].sort((a, b) => b - a)
    expect((hi + 0.05) / (lo + 0.05), `${colorScheme}: ${ink} on ${paper}`).toBeGreaterThan(7)
  }
  await window.emulateMedia({ colorScheme: null })
  await window.evaluate((id) => window.cove.guardrailResolve(id, true, false), ask.requestId)
  expect(await pending).toContain('done')
})

// --- When things go wrong around the agent -----------------------------------

test('two chats in one project each get their own tab', async () => {
  const other = await window.evaluate((id) => window.cove.chatCreate(id), wsId)
  // Each chat picks its own browser; put this one in Brave as well.
  await window.evaluate((scope) => window.cove.browsersSet(scope, 'brave'), `${wsId}::${other}`)
  await tool('browser_navigate', { url: `${siteUrl}?chat=one` })
  await tool('browser_navigate', { url: `${siteUrl}?chat=two` }, other)
  // A mark left in one tab isn't in the other: they're separate tabs.
  await tool('browser_evaluate', { expression: '(window.name = "chat-one")' })
  expect(await tool('browser_evaluate', { expression: 'location.search' })).toContain('one')
  expect(await tool('browser_evaluate', { expression: 'location.search' }, other)).toContain('two')
  expect(await tool('browser_evaluate', { expression: 'window.name' }, other)).not.toContain(
    'chat-one'
  )
})

test('the agent sees every tab in its Brave window and can move between them', async () => {
  // After the test above there are two: this chat's and the other chat's.
  const list = await tool('browser_tabs', {})
  expect(list).toContain("the agent's window")
  expect(list).toMatch(/chat=one.*<-- yours/)
  expect(list).toMatch(/chat=two.*<-- another chat's/)
  const theirs = Number(/^(\d+): .*chat=two/m.exec(list)![1])
  // Another chat's tab is off limits.
  expect(await tool('browser_switch_tab', { index: theirs })).toContain("another chat's")

  // A new tab becomes the agent's; the old one stays open to come back to.
  expect(await tool('browser_open_tab', { url: `${siteUrl}?tab=new` })).toContain('yours now')
  expect(await tool('browser_evaluate', { expression: 'location.search' })).toContain('tab=new')
  const after = await tool('browser_tabs', {})
  expect(after).toMatch(/tab=new.*<-- yours/)
  const first = Number(/^(\d+): .*chat=one/m.exec(after)![1])
  expect(await tool('browser_switch_tab', { index: first })).toContain('Switched to tab')
  expect(await tool('browser_evaluate', { expression: 'location.search' })).toContain('chat=one')
  // The pane's live view follows the agent to the tab it is on.
  await expect(window.locator('.external-pane-url')).toContainText('chat=one', { timeout: 10_000 })
  // That tab is behind the newer one in Brave's window, where a browser draws
  // nothing: the pane had the address and no picture. While the pane watches
  // it, the tab is kept drawing.
  await expect
    .poll(() => tool('browser_evaluate', { expression: 'document.visibilityState' }))
    .toContain('visible')

  const fresh = Number(/^(\d+): .*tab=new/m.exec(await tool('browser_tabs', {}))![1])
  expect(await tool('browser_close_tab', { index: fresh })).toContain('Closed tab')
  expect(await tool('browser_tabs', {})).not.toContain('tab=new')
})

test('quitting Brave mid-task: the next step starts it again', async () => {
  execSync(`pkill -TERM -f ${JSON.stringify(join(userDataDir, 'browsers', 'brave'))} || true`)
  await expect.poll(braveRunning, { timeout: 15_000 }).toBe('')
  expect(await tool('browser_navigate', { url: `${siteUrl}?back` })).toContain('back')
  expect(await tool('browser_evaluate', { expression: 'document.title' })).toContain('Shop')
})

test('Brave already open with its profile, outside Superagent: a clear message, no hang', async () => {
  // Quit ours, then open the same profile the way a person might — without
  // remote control. Superagent can't take it over, and must say so.
  execSync(`pkill -TERM -f ${JSON.stringify(join(userDataDir, 'browsers', 'brave'))} || true`)
  await expect.poll(braveRunning, { timeout: 15_000 }).toBe('')
  const manual = spawn(
    BRAVE,
    [
      `--user-data-dir=${join(userDataDir, 'browsers', 'brave')}`,
      '--no-first-run',
      ...(process.env.COVE_E2E_QUIET === '1' ? ['--headless=new'] : [])
    ],
    {
      stdio: 'ignore',
      detached: true
    }
  )
  try {
    await new Promise((r) => setTimeout(r, 2500))
    const started = Date.now()
    const out = await tool('browser_navigate', { url: siteUrl }).catch((e: Error) => e.message)
    expect(Date.now() - started).toBeLessThan(25_000)
    expect(out).toMatch(/quit it and try again/i)
  } finally {
    manual.kill('SIGTERM')
    execSync(`pkill -TERM -f ${JSON.stringify(join(userDataDir, 'browsers', 'brave'))} || true`)
    await new Promise((r) => setTimeout(r, 1500))
  }
})

test('switching back to the built-in browser restores the normal pane', async () => {
  await window.evaluate((id) => window.cove.browsersSet(id, 'builtin'), `${wsId}::${chatId}`)
  await tool('browser_navigate', { url: siteUrl })
  await expect(window.locator('.external-pane')).toHaveCount(0)
  await expect(window.locator('.browser-address').first()).toBeVisible({ timeout: 10_000 })
})

test('"Sign in yourself…" opens it without the agent and says what happens next', async () => {
  await window.evaluate((id) => window.cove.browsersSet(id, 'brave'), `${wsId}::${chatId}`)
  await tool('browser_navigate', { url: siteUrl })
  await unfoldControls()
  const pill = window.locator('.easy-control-btn:has(.easy-control-key:text-is("Browser"))').first()
  await pill.click()
  await window.locator('.easy-control-item:has-text("Sign in yourself")').click()
  await expect(window.locator('.external-pane-signin')).toContainText('carries on by itself', {
    timeout: 10_000
  })
  // It says how to finish, and offers to end it now.
  await expect(
    window.locator('.external-pane-signin').getByRole('button', { name: 'I’m signed in' })
  ).toBeVisible()
  // The agent waits rather than taking the profile back mid-sign-in.
  expect(await tool('browser_navigate', { url: siteUrl })).toMatch(/signing in/)
  // Quitting Superagent closes that window too (checked in afterAll).
})

test("the built-in browser is a Firefox on Google's sign-in pages, and Chrome everywhere else", async () => {
  // Google refuses a bare Chromium ("This browser or app may not be secure");
  // a Firefox has no brand list to fail. Faked pages: no real network.
  await window.evaluate((s) => window.cove.browsersSet(s, 'builtin'), `${wsId}::${chatId}`)
  await app.evaluate(({ session, net }) => {
    session.fromPartition('persist:browser').protocol.handle('https', (req) => {
      const host = new URL(req.url).hostname
      if (host.endsWith('google.com'))
        return new Response(`<title>${host}</title><h1>${host}</h1>`, {
          headers: { 'content-type': 'text/html' }
        })
      return net.fetch(req, { bypassCustomProtocolHandlers: true })
    })
  })
  const see = (expression: string): Promise<string> => tool('browser_evaluate', { expression })
  await tool('browser_navigate', { url: 'https://accounts.google.com/v3/signin/identifier' })
  expect(await see('navigator.userAgent')).toMatch(/Gecko\/20100101 Firefox\/\d+\.0/)
  expect(await see('typeof navigator.userAgentData')).toContain('undefined')
  expect(await see('typeof window.chrome')).toContain('undefined')
  expect(await see('"vendor=[" + navigator.vendor + "]"')).toContain('vendor=[]')
  await tool('browser_navigate', { url: 'https://ads.google.com/' })
  const elsewhere = await see('navigator.userAgent')
  expect(elsewhere).toMatch(/Chrome\/\d+/)
  expect(elsewhere).not.toMatch(/Firefox|Electron/)
  expect(await see('typeof navigator.userAgentData')).toContain('object')
})

test('Google refusing sign-in in the built-in browser pauses the agent until you are through', async () => {
  // Google's pages, faked inside the pane's browser session: no real network.
  await app.evaluate(({ session, net }) => {
    // The test before this one faked Google's pages too; replace its handler.
    session.fromPartition('persist:browser').protocol.unhandle('https')
    session.fromPartition('persist:browser').protocol.handle('https', (req) => {
      const host = new URL(req.url).hostname
      const page = (title: string): Response =>
        new Response(`<title>${title}</title><h1>${title}</h1>`, {
          headers: { 'content-type': 'text/html' }
        })
      if (host === 'accounts.google.com')
        return page(req.url.includes('/rejected') ? 'Couldn’t sign you in' : 'Sign in')
      if (host === 'ads.google.com') return page('Google Ads')
      return net.fetch(req, { bypassCustomProtocolHandlers: true })
    })
  })
  // On the built-in browser, where this applies.
  await window.evaluate((s) => window.cove.browsersSet(s, 'builtin'), `${wsId}::${chatId}`)
  const REJECTED =
    'https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fads.google.com%2F'
  const paneUrl = (): Promise<string> =>
    app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .map((w) => w.getURL())
        .filter((u) => u.includes('google.com'))
        .join(' ')
    )
  // As Google does it: the sign-in page, then on to the refusal without loading
  // a page (history.pushState).
  await tool('browser_navigate', { url: 'https://accounts.google.com/v3/signin/identifier' })
  expect(
    await tool('browser_evaluate', {
      expression: `(history.pushState({}, '', ${JSON.stringify(REJECTED.replace('https://accounts.google.com', ''))}), 'moved')`
    })
  ).toContain('moved')
  const banner = window.locator('.browser-handsoff:visible')
  await expect(banner).toContainText('the agent is paused', { timeout: 10_000 })
  // It tried the sign-in again, going on to Ads, with the agent's debugger off.
  await expect.poll(paneUrl).toContain('accounts.google.com/ServiceLogin?continue=')
  expect(
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((w) => w.getURL().includes('accounts.google.com'))
        .some((w) => w.debugger.isAttached())
    )
  ).toBe(false)
  // The agent waits rather than grabbing the page mid-sign-in.
  expect(await tool('browser_evaluate', { expression: 'document.title' })).toMatch(
    /signing in to Google/
  )
  // Signed in: Google sends the user on to Ads, and the agent carries on.
  await app.evaluate(({ webContents }) => {
    for (const w of webContents.getAllWebContents())
      if (w.getURL().includes('accounts.google.com')) void w.loadURL('https://ads.google.com/')
  })
  await expect(banner).toHaveCount(0, { timeout: 10_000 })
  expect(await tool('browser_evaluate', { expression: 'document.title' })).toContain('Google Ads')

  // Refused again with the agent off: the built-in browser can't get past it —
  // say so, and don't loop.
  await tool('browser_navigate', { url: REJECTED })
  await expect.poll(paneUrl).toContain('ServiceLogin')
  await app.evaluate(({ webContents }, url) => {
    for (const w of webContents.getAllWebContents())
      if (w.getURL().includes('accounts.google.com')) void w.loadURL(url)
  }, REJECTED)
  await expect(banner).toContainText('still won’t sign in here', { timeout: 10_000 })
  // The agent is told to switch browsers itself rather than wait.
  const told = await tool('browser_evaluate', { expression: 'document.title' }).catch(
    (e: Error) => e.message
  )
  expect(told).toMatch(/browser_use\('yours'\)/)
  // One click: this chat moves to Brave, and the banner goes.
  await banner.getByRole('button', { name: 'Continue in Brave' }).click()
  await expect
    .poll(() => window.evaluate((s) => window.cove.browsersGet(s), `${wsId}::${chatId}`), {
      timeout: 10_000
    })
    .toBe('brave')
  await expect(banner).toHaveCount(0, { timeout: 10_000 })
})

test("loop_wait with no loop running says there's no next round", async () => {
  // An agent that remembers a stopped loop must not be told a round is coming.
  expect(await tool('loop_wait', { delaySeconds: 360, reason: 'check the build' })).toContain(
    'No /loop is running'
  )
})
