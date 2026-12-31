import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openFromPage, rig, shoot, type Rig } from './_user-apps'

/**
 * What the review of b580a5a3 found, on real-shaped data (COVE_PERF_DATA: a data_copy; pictures to
 * APPS_SHOTS): "Not saved" beside "needs you", a damaged file said in words, and an agent changed in
 * the middle of a request. Stand-in agents only.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.APPS_SHOTS

const CODEX = `#!${process.execPath}
const fs = require('fs')
if (process.argv.includes('--version')) { console.log('codex 0.100.0'); process.exit() }
if (process.argv.includes('login')) { console.error('Logged in using ChatGPT'); process.exit() }
if (!process.argv.includes('app-server')) process.exit()
const threadId = 'fake-codex-' + process.pid, out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const answer = (m) => /^thread\\/(start|resume)$/.test(m.method) ? { thread: { id: threadId } }
  : m.method === 'turn/start' ? { turn: { id: 'turn1' } }
  : m.method === 'model/list' ? { data: [{ id: 'gpt-5.3-codex', model: 'gpt-5.3-codex', displayName: 'Codex stand-in', isDefault: true }] } : {}
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id === undefined) continue
    out({ id: m.id, result: answer(m) })
    if (m.method !== 'turn/start') continue
    out({ method: 'turn/started', params: { threadId, turn: { id: 'turn1' } } })
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ by: 'codex', text: m.params.input.map((p) => p.text || '').join('') }) + '\\n')
    setTimeout(() => {
      out({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', id: 'a' + Math.random(), text: 'Done by the Codex stand-in.' } } })
      out({ method: 'turn/completed', params: { threadId, turn: { id: 'turn1', status: 'completed' } } })
    }, 1000)
  }
})
`

async function start(theme: string): Promise<{ r: Rig; app: ElectronApplication; page: Page }> {
  const r = rig()
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(r.data, f)])
    const scratch = join(r.tmp, 'proj')
    execFileSync('/usr/bin/sqlite3', [
      join(r.data, 'cove.db'),
      `update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}';`
    ])
  }
  const bin = join(r.tmp, 'home', '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  copyFileSync(join(r.tmp, 'claude'), join(bin, 'claude'))
  for (const f of [join(bin, 'codex'), join(r.tmp, 'bin', 'codex')]) {
    writeFileSync(f, CODEX)
    chmodSync(f, 0o755)
  }
  const { app, page } = await r.launch({ COVE_E2E_FAKE_WORKING: '1', FAKE_MS: '6000' })
  await app.evaluate(({ ipcMain, nativeTheme }, theme) => {
    nativeTheme.themeSource = theme as 'light' | 'dark'
    ipcMain.removeHandler('env:detect')
    ipcMain.handle('env:detect', () => ({
      claude: { installed: true, loggedIn: true },
      codex: { installed: true, loggedIn: true },
      antigravity: { installed: false, loggedIn: false }
    }))
  }, theme)
  await page.evaluate((t) => {
    localStorage.setItem('cove.theme', t)
    localStorage.setItem('cove.provider', 'claude')
  }, theme)
  await page.reload()
  await page.waitForSelector('.sidebar')
  return { r, app, page }
}

/** An app of the person's own, open with its chat, its agent (Claude) at rest. */
async function own(page: Page): Promise<{ id: string; chatId: string; chat: Locator }> {
  const a = await page.evaluate(async () => {
    const m = (await window.cove.userApps.make('Freezer list', 'claude'))!
    return (await window.cove.userApps.list()).find((x) => x.id === m.id)!
  })
  const working = async (): Promise<boolean | undefined> =>
    (await page.evaluate(() => window.cove.userApps.list())).find((x) => x.id === a.id)?.working
  await expect.poll(working, { timeout: 30_000 }).toBe(false)
  if (!(await page.getByTestId('app-bar').isVisible())) await openFromPage(page, a.id)
  const chat = page.locator(`[data-chat-view="${a.chatId}"]`)
  await expect(chat.locator('textarea.easy-input:visible').first()).toBeVisible()
  return { id: a.id, chatId: a.chatId, chat }
}
/** Written in the app's chat and sent with its button. */
async function say(chat: Locator, words: string): Promise<void> {
  await chat.locator('textarea.easy-input:visible').first().fill(words)
  await chat.locator('button.easy-send:visible').first().click()
}
/** Its agent, picked in the row under the message box. */
async function pick(page: Page, provider: 'claude' | 'codex'): Promise<void> {
  const settings = page.getByRole('button', { name: 'Show the settings', exact: true })
  if (await settings.isVisible()) await settings.click()
  await page.locator('button[title="Which agent and account run this chat"]:visible').click()
  await page.locator(`.easy-agent-group[data-provider="${provider}"] > button.easy-agent-row:visible`).click()
}
/** Who was given these words, in order. */
const told = (r: Rig, words: string): string[] =>
  readFileSync(r.log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { by?: string; text?: string })
    .filter((l) => l.text?.includes(words))
    .map((l) => l.by ?? 'claude')
const NOTE = 'Not finished: you switched to Codex.'

for (const theme of ['light', 'dark']) {
  test(`"Not saved" stays in the sidebar while another app needs the person: ${theme}`, async () => {
    test.setTimeout(120_000)
    const { app, page } = await start(theme)
    try {
      const list = ['Freezer', 'Habits'].map((name, i) => ({
        id: `look-${i}`, name, chatId: `look-chat-${i}`, icon: 'food', color: 'blue', spaceId: null, position: i,
        createdAt: 1, origin: 'made', catalogId: null, undo: 0, empty: false, working: false, unsaved: i === 0
      }))
      await app.evaluate(({ BrowserWindow, ipcMain }, list) => {
        ipcMain.removeHandler('user-apps:list')
        ipcMain.handle('user-apps:list', () => list)
        const wc = BrowserWindow.getAllWindows()[0].webContents
        wc.send('user-apps:changed', list)
        wc.send('guardrail:ask', {
          requestId: 'ask-1', workspaceId: 'w', sessionId: 'look-chat-1', toolName: 'Bash', preview: 'x', kind: 'permission'
        })
      }, list)
      const row = page.getByTestId('sidebar-apps')
      await expect(row).toContainText('1 needs you')
      await expect(row).toContainText('Not saved')
      for (const w of [200, 220, 324, 460]) {
        await page.evaluate((w) => {
          document.querySelector<HTMLElement>('.sidebar')!.style.setProperty('width', `${w}px`, 'important')
        }, w)
        await page.waitForTimeout(300)
        const whole = await row.evaluate((e) => {
          const box = e.getBoundingClientRect()
          const badges = [...e.querySelectorAll('.sidebar-dash-badge')].map((b) => b.getBoundingClientRect())
          return badges.length === 2 && badges.every((b) => b.left >= box.left && b.right <= box.right + 0.5 && b.bottom <= box.bottom + 0.5)
        })
        expect(whole, `both whole at ${w}`).toBe(true)
        if (SHOTS)
          await page.screenshot({ path: join(SHOTS, `badge-${w}-${theme}.png`), clip: { x: 0, y: 0, width: w + 10, height: 420 } })
      }
    } finally {
      await app.close()
    }
  })

  test(`agent changed in the middle of a request: said, and sent again once: ${theme}`, async () => {
    test.setTimeout(150_000)
    const { r, app, page } = await start(theme)
    try {
      const a = await own(page)
      await say(a.chat, 'add-the-dates')
      await expect.poll(() => told(r, 'add-the-dates'), { timeout: 20_000 }).toEqual(['claude'])
      await pick(page, 'codex')
      const offer = page.getByTestId('switch-offer')
      await expect(a.chat.getByText(NOTE)).toBeVisible()
      await expect(offer).toContainText('Shall Codex do it instead?')
      // Whole, in the narrow chat beside an app too.
      expect(await a.chat.getByText(NOTE).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
      await page.waitForTimeout(3000)
      if (SHOTS) await shoot(app, page, a.id, join(SHOTS, `switch-note-${theme}.png`))
      expect(told(r, 'add-the-dates'), 'nothing goes by itself').toEqual(['claude'])
      // Pressed twice in one go.
      await offer.getByRole('button', { name: 'Send it again' }).evaluate((b: HTMLButtonElement) => {
        b.click()
        b.click()
      })
      await expect(offer).toHaveCount(0)
      await expect.poll(() => told(r, 'add-the-dates'), { timeout: 20_000 }).toEqual(['claude', 'codex'])
      await expect(a.chat.getByText('Done by the Codex stand-in.')).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(3000)
      expect(told(r, 'add-the-dates')).toEqual(['claude', 'codex'])
      await expect(offer).toHaveCount(0)
      await expect(a.chat.locator('.easy-user', { hasText: 'add-the-dates' })).toHaveCount(1)
      if (SHOTS) await shoot(app, page, a.id, join(SHOTS, `switch-sent-${theme}.png`))
    } finally {
      await app.close()
    }
  })
}

test('the offer goes with a new message, is sent once when pressed at once, and is not there at rest', async () => {
  test.setTimeout(150_000)
  const { r, app, page } = await start('light')
  try {
    const { chat, chatId } = await own(page)
    const offer = page.getByTestId('switch-offer')
    const send = async (words: string): Promise<void> => {
      await say(chat, words)
      await expect.poll(() => told(r, words).length, { timeout: 20_000 }).toBeGreaterThan(0)
    }
    const rest = (): Promise<void> =>
      expect
        .poll(async () => (await page.evaluate((id) => window.cove.agentPhase(id), chatId))?.inTurn ?? false, { timeout: 20_000 })
        .toBe(false)
    const byCodex = (words: string): number => told(r, words).filter((b) => b === 'codex').length

    // Two messages in the same turn go again as one, and the new agent may still be starting.
    await send('at-once')
    await send('and-another')
    await pick(page, 'codex')
    await offer.getByRole('button', { name: 'Send it again' }).click()
    await expect.poll(() => byCodex('at-once'), { timeout: 20_000 }).toBe(1)
    await page.waitForTimeout(2500)
    expect([byCodex('at-once'), byCodex('and-another')]).toEqual([1, 1])
    await rest()

    // Nothing runs: nothing is said.
    await page.waitForTimeout(500)
    await pick(page, 'claude')
    await page.waitForTimeout(1500)
    await expect(offer).toHaveCount(0)
    await expect(chat.getByText('Not finished: you switched to Claude.')).toHaveCount(0)

    await send('left-behind')
    await pick(page, 'codex')
    await expect(offer).toBeVisible()
    await send('something-else')
    await expect(offer).toHaveCount(0)
    await rest()
    await page.waitForTimeout(1500)
    await expect(offer).toHaveCount(0)
  } finally {
    await app.close()
  }
})

for (const kind of ['app', 'ordinary', 'opened-first']) {
  test(`a request that ran before its chat was opened, one message added: the note, and no button: ${kind}`, async () => {
    test.setTimeout(150_000)
    const { r, app, page } = await start('light')
    try {
      // Begun by main in a chat no window shows, as from the phone or the start screen.
      const { chatId, workspaceId } = await page.evaluate(async (kind) => {
        const { workspaceId } = await window.cove.desktopChatHome()
        if (kind !== 'app') {
          const chatId = await window.cove.chatCreate(workspaceId)
          await window.cove.chatUpdate(chatId, { provider: 'claude' })
          return { chatId, workspaceId }
        }
        const m = (await window.cove.userApps.make('Water the plants', 'claude'))!
        const a = (await window.cove.userApps.list()).find((x) => x.id === m.id)!
        return { chatId: a.chatId, workspaceId }
      }, kind)
      const first = `${kind}-original`
      const open = (): Promise<void> =>
        app.evaluate(
          ({ BrowserWindow }, t) => BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', t),
          { chatId, workspaceId }
        )
      if (kind === 'opened-first') {
        await open()
        await expect(page.locator(`[data-chat-view="${chatId}"] textarea.easy-input:visible`).first()).toBeVisible()
      }
      if (kind !== 'app') {
        expect(await page.evaluate(([id, t]) => window.cove.chatSendFirst(id, t), [chatId, first])).toEqual({ ok: true })
        await expect.poll(() => told(r, first), { timeout: 20_000 }).toEqual(['claude'])
        if (kind === 'ordinary') await open()
      } else await expect.poll(() => told(r, 'Water the plants'), { timeout: 20_000 }).toEqual(['claude'])
      const chat = page.locator(`[data-chat-view="${chatId}"]`)
      await expect(chat.locator('textarea.easy-input:visible').first()).toBeVisible()
      const runs = (): Promise<boolean> =>
        page.evaluate(async (id) => (await window.cove.agentPhase(id))?.inTurn ?? false, chatId)
      expect(await runs(), `${kind}: it runs while the chat opens`).toBe(true)
      const added = `${kind}-addition`
      await say(chat, added)
      await expect.poll(() => told(r, added), { timeout: 5000 }).toEqual(['claude'])
      expect(await runs(), `${kind}: it still runs`).toBe(true)
      await pick(page, 'codex')
      await expect(chat.getByText(NOTE)).toBeVisible()
      await page.waitForTimeout(2500)
      if (SHOTS) await shoot(app, page, null, join(SHOTS, `joined-${kind}-light.png`))
      await expect(chat.getByTestId('switch-offer')).toHaveCount(0)
      expect(told(r, added), `${kind}: nothing went by itself`).toEqual(['claude'])
    } finally {
      await app.close()
    }
  })
}

test('a turn this window began is offered again after the button was pressed and the agent changed once more', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start('light')
  try {
    const { chat } = await own(page)
    await say(chat, 'all-of-it')
    await expect.poll(() => told(r, 'all-of-it'), { timeout: 20_000 }).toEqual(['claude'])
    await pick(page, 'codex')
    const offer = chat.getByTestId('switch-offer')
    await offer.getByRole('button', { name: 'Send it again' }).click()
    await expect.poll(() => told(r, 'all-of-it'), { timeout: 20_000 }).toEqual(['claude', 'codex'])
    await pick(page, 'claude')
    await expect(offer).toBeVisible()
  } finally {
    await app.close()
  }
})

test('a file whose name is not text says so in words, and adds nothing', async () => {
  test.setTimeout(90_000)
  const { r, app, page } = await start('light')
  try {
    const file = join(r.tmp, 'broken.superagent-app')
    const html = Buffer.from('<h1>x</h1>').toString('base64')
    writeFileSync(file, JSON.stringify({ superagentApp: 1, name: { toString: 1 }, files: { 'index.html': html } }))
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as never
    }, file)
    await page.getByTestId('sidebar-apps').click()
    const before = await page.locator('.appsp-mine').count()
    await page.getByRole('button', { name: 'Add from a file…' }).click()
    await expect(page.getByText('This agent’s file is damaged: its name is not text.')).toBeVisible()
    if (SHOTS) await shoot(app, page, null, join(SHOTS, 'damaged-file-light.png'))
    expect(await page.locator('.appsp-mine').count()).toBe(before)
  } finally {
    await app.close()
  }
})
