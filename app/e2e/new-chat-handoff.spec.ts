import {
  test,
  expect,
  _electron as electron,
  ElectronApplication,
  Page,
  Locator
} from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * New chat right after making a workspace, and the start box's words when the workspace is switched
 * before the chat is up (review of the 2026-12-26 workspace fix). Its own empty store every time, an
 * agent that only writes down what it is sent. COVE_APP_OUT=<out folder> tests another build.
 * It fills fields and runs the page's own buttons in the DOM: no input events.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const DESK = '__desktop_chat__'
const FAKE = `#!${process.execPath}
const fs = require('fs')
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.330 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdin.on('data', (d) => fs.appendFileSync(process.env.NCH_HEARD, d))
setTimeout(() => process.exit(0), 60000)
`

let app: ElectronApplication
let page: Page
let data = ''
let heard = ''

async function start(env: Record<string, string> = {}): Promise<void> {
  data = mkdtempSync(join(tmpdir(), 'cove-nch-'))
  heard = join(data, 'heard.txt')
  const home = mkdtempSync(join(tmpdir(), 'cove-nch-home-'))
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  for (const b of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(bin, b), b === 'claude' ? FAKE : '#!/bin/sh\nexit 1\n')
    chmodSync(join(bin, b), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      NCH_HEARD: heard,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production',
      ...env
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(async () => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.e2e', '1')
    await window.cove.spacesCreate('Hobby', false)
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 60_000 })
  await page.waitForFunction(() => !!(window as unknown as { __store?: unknown }).__store)
}
test.afterEach(async () => app?.close())

/** Hold one IPC back: before main does it, or only its answer. */
const slow = (channel: string, ms: number, answerOnly = false): Promise<void> =>
  app.evaluate(
    ({ ipcMain }, { channel, ms, answerOnly }) => {
      type Fn = (...a: unknown[]) => unknown
      const map = (ipcMain as unknown as { _invokeHandlers: Map<string, Fn> })._invokeHandlers
      const run = map.get(channel)!
      const wait = (): Promise<void> => new Promise((r) => setTimeout(r, ms))
      map.set(channel, async (...a) => {
        if (!answerOnly) await wait()
        const r = await run(...a)
        if (answerOnly) await wait()
        return r
      })
    },
    { channel, ms, answerOnly }
  )

type Row = { id: string; workspaceId: string; spaceId: string }
const sql = <T>(q: string): T[] => {
  const out = execFileSync('sqlite3', ['-json', '-cmd', '.timeout 5000', join(data, 'cove.db'), q])
  return out.toString().trim() ? (JSON.parse(out.toString()) as T[]) : []
}
const chats = (): Row[] => sql('SELECT id, workspaceId, spaceId FROM chats')
/** The element's own click(), run in the page. */
const run = (l: Locator): Promise<void> => l.evaluate((el) => (el as HTMLElement).click())
const openMenu = (): Promise<void> => run(page.locator('[data-testid=workspace-switcher]'))
const pick = async (name: string): Promise<void> => {
  await openMenu()
  await run(page.getByRole('menuitemradio', { name }))
}
/** How often the agent was sent these words. */
const heardTimes = (words: string): number =>
  existsSync(heard) ? readFileSync(heard, 'utf8').split(words).length - 1 : 0
const saved = (id: string): Promise<string> =>
  page.evaluate(async (c) => (await window.cove.chatLoad(c)) ?? '', id)

for (const late of [false, true])
  test(`New chat right after making a workspace belongs to it${late ? ', its answer late' : ''}`, async () => {
    await start()
    // The window still draws the workspace before: its projects take a moment.
    await slow('store:tree', 900)
    if (late) await slow('spaces:create', 500, true)
    await openMenu()
    await run(page.getByRole('menuitem', { name: 'New workspace' }))
    const name = page.getByLabel('Workspace name')
    await name.fill('Side Hustle')
    // Leaving the field makes it; New chat follows at once.
    await name.evaluate((el) => {
      ;(el as HTMLInputElement).blur()
      window.dispatchEvent(new CustomEvent('cove:new-chat'))
    })
    await expect.poll(() => chats().length, { timeout: 15_000 }).toBe(1)
    await page.waitForTimeout(2500)
    const made = sql<{ id: string }>("SELECT id FROM spaces WHERE name = 'Side Hustle'")
    expect(made).toHaveLength(1)
    expect(chats()).toEqual([expect.objectContaining({ workspaceId: DESK, spaceId: made[0].id })])
    await expect(page.locator('[data-testid=workspace-switcher]')).toContainText('Side Hustle')
    // And it is the chat on screen there.
    const open = await page.evaluate((d) => {
      type S = { activeChatId: Record<string, string>; chats: Record<string, { id: string }[]> }
      const s = (window as unknown as { __store: { getState: () => S } }).__store.getState()
      return { open: s.activeChatId[d], listed: (s.chats[d] ?? []).map((c) => c.id) }
    }, DESK)
    expect(open).toEqual({ open: chats()[0].id, listed: [chats()[0].id] })
  })

const WORDS = 'Plan my film night please'
const ask = async (): Promise<void> => {
  const box = page.getByTestId('start-ask').first()
  await expect(box).toBeVisible({ timeout: 20_000 })
  await box.fill(WORDS)
  await run(page.getByTestId('start-send').first())
}
/** The words are in that one chat and the agent got them, once. */
const reached = async (space?: string): Promise<void> => {
  await expect.poll(() => chats().length, { timeout: 15_000 }).toBe(1)
  await expect.poll(() => heardTimes(WORDS), { timeout: 20_000 }).toBe(1)
  await page.waitForTimeout(2500)
  expect(heardTimes(WORDS)).toBe(1)
  const [c] = chats()
  if (space) expect(c.spaceId).toBe(space)
  await expect.poll(async () => (await saved(c.id)).split(WORDS).length - 1).toBe(1)
}

test('the start box: no switch, the words go to the new chat once', async () => {
  await start()
  await ask()
  await reached('default')
})

test('the start box: switched while the chat is made', async () => {
  await start()
  await slow('desktop:chat-home', 1200)
  await ask()
  await pick('Hobby')
  await reached('default')
  // Back where it was asked: the chat is in the sidebar and shows the words.
  await pick('Default')
  await run(page.locator(`.sidebar [data-chat-id="${chats()[0].id}"]`).first())
  await expect(page.getByText(WORDS).first()).toBeVisible({ timeout: 15_000 })
})

test('the start box: switched when the chat is made but not up yet', async () => {
  await start()
  await ask()
  await expect.poll(() => chats().length, { intervals: [20] }).toBe(1)
  await pick('Hobby')
  await reached('default')
})

test("a project's start box: switched while the chat is made", async () => {
  await start({ COVE_E2E_PROJECT: mkdtempSync(join(tmpdir(), 'cove-nch-proj-')) })
  await slow('chat:create', 1200, true)
  await ask()
  await pick('Hobby')
  await reached()
})
