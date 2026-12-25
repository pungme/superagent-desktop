import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer } from 'http'
import type { AddressInfo } from 'net'

/**
 * Where a prompt goes, and what is never lost (review of 2026-12-25). It goes to the chat that is
 * selected: in a split, after moving by click or by key, and to an agent opened beside Main, also
 * through ⌘K. "Save what is in the message box" reads that same box. A half-written prompt stays
 * when the library is opened again, every delete can be undone, code brackets do not take Tab, a
 * busy box is not "no chat", and Browser first's chat comes back beside the page.
 * SHOT=<folder> saves light and dark pictures.
 */
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-k', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`
const SHOT = process.env.SHOT

type Store = Record<string, (...x: unknown[]) => void>
let app: ElectronApplication
let page: Page
let ids: { a: string; b: string; one: string; two: string; main: string; agent: string }

const menu = (name: string): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, n) => BrowserWindow.getAllWindows()[0]?.webContents.send(`menu:${n}`),
    name
  )
const store = (fn: string, ...args: unknown[]): Promise<void> =>
  page.evaluate(
    ([fn, args]) =>
      (window as unknown as { __store: { getState: () => Store } }).__store
        .getState()
        [fn as string](...(args as unknown[])),
    [fn, args] as const
  )
const desk = (id: string): Locator => page.locator(`.workspace-view[data-desk="${id}"]`)
const box = (id: string): Locator => desk(id).locator('textarea.easy-input')
const panel = (): Locator => page.locator('.plib-panel')
const search = (): Locator => panel().locator('.cmdk-input')
const rows = (): Locator => panel().locator('.plib-row-name')
const undoToast = (): Locator => page.getByRole('button', { name: 'Undo', exact: true })
const save = (name: string, text: string): Promise<unknown> =>
  page.evaluate((p) => window.cove.promptLibrarySave(p), { name, text })
const shot = async (name: string): Promise<void> => {
  if (!SHOT) return
  mkdirSync(SHOT, { recursive: true })
  for (const t of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), t)
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(SHOT, `${name}-${t}.png`) })
  }
}
async function openLibrary(): Promise<void> {
  await menu('prompts')
  await expect(search()).toBeFocused()
}
async function insert(name: string): Promise<void> {
  await openLibrary()
  await search().fill(name)
  await search().press('Enter')
  await expect(panel()).toHaveCount(0)
}
async function palette(words: string, item: string): Promise<void> {
  await menu('command-palette')
  const field = page.locator('.cmdk-panel:not(.plib-panel) .cmdk-input')
  await field.fill(words)
  await page.locator('.cmdk-item', { hasText: item }).first().click()
}

test.beforeAll(async () => {
  const dirs = ['data', 'a', 'b', 'bin'].map((n) => mkdtempSync(join(tmpdir(), `cove-plibt-${n}-`)))
  const [data, projA, projB, bin] = dirs
  for (const p of [projA, projB]) writeFileSync(join(p, 'README.md'), '# e2e\n')
  writeFileSync(join(bin, 'claude'), FAKE)
  chmodSync(join(bin, 'claude'), 0o755)
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: projA,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.e2e', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  ids = await page.evaluate(async (projB) => {
    const tree = await window.cove.storeTree()
    const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
    const b = (await window.cove.createWorkspace(tree[0].id, 'portal', projB)).workspaceId
    const make = async (ws: string, title: string): Promise<string> => {
      const id = await window.cove.chatCreate(ws)
      await window.cove.chatUpdate(id, { title })
      const say = (role: string, text: string): unknown => ({
        kind: 'msg',
        msg: { id: `${role}-${id}`, role, text }
      })
      window.cove.chatSave(
        id,
        JSON.stringify([
          say('user', `${title}: check it at 900px and on a phone.`),
          say('assistant', `Reply in ${title}. The header wraps below 900px, so I moved it.`)
        ])
      )
      return id
    }
    const one = await make(a, 'Fix the header')
    const two = await make(a, 'Onboarding copy')
    const agent = await make(b, 'Release notes')
    const main = await window.cove.conductorEnable(b, [agent])
    return { a, b, one, two, agent, main: (main as { chatId?: string })?.chatId ?? '' }
  }, projB)
  await page.evaluate(async () => {
    await window.cove.promptLibraryList()
    await window.cove.promptLibraryRemove((await window.cove.promptLibraryList()).map((p) => p.id))
  })
  await save('Marker', 'MARKER PROMPT')
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await store('setActive', ids.a)
  await store('selectChat', ids.a, ids.one)
  await expect(box(ids.one)).toBeEnabled({ timeout: 20_000 })
})
test.afterAll(async () => {
  await app?.close()
})

/** The cursor in window one, with words there; window two empty. */
async function split(): Promise<{ one: Locator; two: Locator }> {
  if (!(await page.locator('.workspace-view.in-tile').count()))
    await store('openBeside', ids.a, ids.two)
  const one = box(ids.one)
  const two = box(ids.two)
  await expect(two).toBeEnabled({ timeout: 20_000 })
  await two.fill('')
  await one.click()
  await one.fill('typed in one')
  await expect(desk(ids.one)).toHaveClass(/tile-focused/)
  return { one, two }
}

test('split view: a window selected with a click in its conversation takes it', async () => {
  const { one, two } = await split()
  // A click in the other window's conversation, which does not take the cursor.
  await desk(ids.two).locator('.easy-assistant').first().click()
  await expect(desk(ids.two)).toHaveClass(/tile-focused/)
  await insert('Marker')
  await expect(two).toHaveValue('MARKER PROMPT')
  await expect(two).toBeFocused()
  await expect(one).toHaveValue('typed in one')
  await shot('20-split-inserted')
})

test('split view: a window selected by key takes it', async () => {
  const { one, two } = await split()
  await store('focusTile', 1)
  await insert('Marker')
  await expect(two).toHaveValue('MARKER PROMPT')
  await expect(one).toHaveValue('typed in one')
})

test('split view: ⌘K, "Save what is in the message box" and each window’s own button', async () => {
  const { one, two } = await split()
  await two.fill('words in two')
  await one.click()
  await desk(ids.two).locator('.easy-assistant').first().click()
  await openLibrary()
  await expect(panel().locator('.plib-keep-text')).toHaveText('words in two')
  await shot('21-split-library')
  await search().press('Escape')
  await palette('save message', 'Save message to the prompt library')
  await expect(panel().locator('#plib-text')).toHaveValue('words in two')
  await panel().locator('#plib-name').press('Escape')
  await panel().getByRole('button', { name: 'Discard' }).click()
  await expect(panel()).toHaveCount(0)
  await two.fill('')
  await one.click()
  await desk(ids.two).locator('.easy-assistant').first().click()
  await palette('Marker', 'Marker')
  await expect(two).toHaveValue('MARKER PROMPT')
  await expect(one).toHaveValue('typed in one')
  // The button in a window's own box is that window's.
  await one.fill('')
  await two.fill('')
  await desk(ids.one).locator('.easy-prompts').click()
  await search().press('Enter')
  await expect(one).toHaveValue('MARKER PROMPT')
  await expect(two).toHaveValue('')
  await one.fill('')
})

test('an agent opened beside Main: the one selected takes it, also from ⌘K', async () => {
  test.setTimeout(60_000)
  if (await page.locator('.workspace-view.in-tile').count()) await store('closeTile', 1)
  await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
  await page.getByTestId('conductor-session').first().locator('.cr-open').click()
  const docked = page.getByTestId('agent-docked-chat')
  const agent = docked.locator('textarea.easy-input')
  const main = page.locator('[data-conductor-main] textarea.easy-input:visible')
  await expect(agent).toBeEnabled({ timeout: 20_000 })
  await expect(main).toBeEnabled({ timeout: 20_000 })
  // The cursor was in Main, then the agent's conversation is clicked.
  await main.fill('typed in Main')
  await docked.locator('.easy-assistant').first().click()
  await insert('Marker')
  await expect(agent).toHaveValue('MARKER PROMPT')
  await expect(main).toHaveValue('typed in Main')
  await shot('22-agent-inserted')
  await agent.fill('')
  await main.click()
  await docked.locator('.easy-assistant').first().click()
  await palette('Marker', 'Marker')
  await expect(agent).toHaveValue('MARKER PROMPT')
  await expect(main).toHaveValue('typed in Main')
  // Its box busy: "Try again" is for the agent too, not for Main (pressing it must not select Main).
  await agent.fill('')
  await docked.locator('.easy-assistant').first().click()
  await agent.evaluate((e: HTMLTextAreaElement) => void (e.readOnly = true))
  await insert('Marker')
  const said = page.getByTestId('prompt-toast').filter({ hasText: 'message box is busy' })
  await expect(said).toBeVisible({ timeout: 20_000 })
  await agent.evaluate((e: HTMLTextAreaElement) => void (e.readOnly = false))
  await said.getByRole('button', { name: 'Try again' }).click()
  await expect(agent).toHaveValue('MARKER PROMPT')
  await expect(main).toHaveValue('typed in Main')
  // And back to Main after a click there.
  await agent.fill('typed to the agent')
  await main.fill('')
  await agent.click()
  await page.locator('[data-conductor-main]:visible').click({ position: { x: 20, y: 60 } })
  await insert('Marker')
  await expect(main).toHaveValue('MARKER PROMPT')
  await expect(agent).toHaveValue('typed to the agent')
  await agent.fill('')
  await main.fill('')
  await store('setActive', ids.a)
  await store('selectChat', ids.a, ids.one)
  await expect(box(ids.one)).toBeVisible()
})

test('a half-written prompt stays when the library is opened again', async () => {
  await box(ids.one).fill('what is in the box')
  await openLibrary()
  await panel().locator('.plib-new').click()
  const text = panel().locator('#plib-text')
  await text.fill('Half a prompt I spent ten minutes on')
  await palette('Prompt library', 'Prompt library')
  await expect(text).toHaveValue('Half a prompt I spent ten minutes on')
  await expect(panel().getByText('This is not saved.')).toBeVisible()
  await shot('23-not-saved')
  await panel().getByRole('button', { name: 'Keep editing' }).click()
  await palette('save message', 'Save message to the prompt library')
  await expect(text).toHaveValue('Half a prompt I spent ten minutes on')
  // Let go of on purpose: what was asked for comes.
  await panel().getByRole('button', { name: 'Discard' }).click()
  await expect(text).toHaveValue('what is in the box')
  await panel().locator('#plib-name').press('Escape')
  await panel().getByRole('button', { name: 'Discard' }).click()
  await expect(panel()).toHaveCount(0)
})

test('every delete can be undone, whatever was said since', async () => {
  await box(ids.one).fill('words to keep')
  for (const n of ['First', 'Second', 'Third']) await save(n, `${n} text`)
  await openLibrary()
  await expect(rows()).toHaveCount(4)
  for (const n of ['First', 'Second']) {
    await search().fill(n)
    await expect(rows()).toHaveText([n])
    await panel().getByRole('button', { name: 'Delete', exact: true }).click()
  }
  await search().fill('')
  await expect(rows()).toHaveCount(2)
  // A save's own message does not take Undo away.
  await search().press('Meta+s')
  await panel().locator('#plib-name').press('Enter')
  await expect(page.getByText('is in your prompt library')).toBeVisible()
  await expect(undoToast()).toBeVisible()
  await shot('24-two-messages')
  await undoToast().click()
  await undoToast().click()
  await openLibrary()
  await expect(rows()).toHaveCount(5)
  // Long after the message has gone, the library itself still offers it.
  await search().fill('Third')
  await panel().getByRole('button', { name: 'Delete', exact: true }).click()
  await search().fill('')
  await expect(undoToast()).toHaveCount(0, { timeout: 12_000 })
  await shot('25-undo-in-library')
  await panel()
    .getByRole('button', { name: /Undo delete/ })
    .click()
  await expect(rows()).toHaveCount(5)
  await expect(panel().getByRole('button', { name: /Undo delete/ })).toHaveCount(0)
  await search().press('Escape')
})

test('Return pressed before the list has loaded still inserts, and ⌘Z takes it out', async () => {
  const one = box(ids.one)
  await save('Two parts', 'First [part].\n\nSecond part.\nThe end.')
  await one.fill('My own words')
  // The list answers late, as on a busy Mac.
  await app.evaluate(({ ipcMain }) => {
    type H = (...a: unknown[]) => unknown
    const all = (ipcMain as unknown as { _invokeHandlers: Map<string, H> })._invokeHandlers
    const real = all.get('prompt-library:list')!
    all.set('prompt-library:list', async (...a) => {
      await new Promise((r) => setTimeout(r, 700))
      return real(...a)
    })
    ;(globalThis as unknown as { __list: () => void }).__list = () =>
      all.set('prompt-library:list', real)
  })
  await openLibrary()
  await search().pressSequentially('Two parts')
  await search().press('Enter')
  await expect(one).toHaveValue('My own words\n\nFirst [part].\n\nSecond part.\nThe end.')
  await page.waitForTimeout(100)
  await one.press('Meta+z')
  await expect(one).toHaveValue('My own words')
  await app.evaluate(() => (globalThis as unknown as { __list: () => void }).__list())
  await one.fill('')
})

test('words selected right after an insert stay selected, however slow the Mac is', async () => {
  const one = box(ids.one)
  await one.fill('')
  // Frames that come late, as on a busy Mac.
  await page.evaluate(() => {
    const w = window as unknown as { __raf: typeof requestAnimationFrame }
    w.__raf = window.requestAnimationFrame
    window.requestAnimationFrame = (f) => window.setTimeout(() => f(performance.now()), 150)
  })
  await insert('Marker')
  await expect(one).toHaveValue('MARKER PROMPT')
  await one.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(0, 6))
  await page.waitForTimeout(600)
  expect(
    await one.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd])
  ).toEqual([0, 6])
  await page.evaluate(() => {
    const w = window as unknown as { __raf: typeof requestAnimationFrame }
    window.requestAnimationFrame = w.__raf
  })
  await one.fill('')
})

test('brackets in code do not take Tab', async () => {
  await save('Code', 'Fix this:\n```ts\nconst [count, setCount] = useState(0)\n```\nIt is wrong.')
  const one = box(ids.one)
  await one.fill('')
  await insert('Code')
  await expect(one).toHaveValue(/It is wrong\.$/)
  await page.waitForTimeout(100)
  expect(
    await one.evaluate((e: HTMLTextAreaElement) => [
      e.selectionStart,
      e.selectionEnd,
      e.value.length
    ])
  ).toEqual([70, 70, 70])
  await one.press('Tab')
  await expect(one).not.toBeFocused()
  await one.fill('')
})

test('a busy box is waited for, then said; the clipboard is left alone', async () => {
  test.setTimeout(60_000)
  const one = box(ids.one)
  await app.evaluate(({ clipboard }) => clipboard.writeText('mine'))
  const lock = (on: boolean): Promise<void> =>
    one.evaluate((e: HTMLTextAreaElement, on) => void (e.readOnly = on), on)
  await lock(true)
  await insert('Marker')
  await page.waitForTimeout(500)
  await lock(false)
  await expect(one).toHaveValue('MARKER PROMPT')
  await one.fill('')
  await lock(true)
  await insert('Marker')
  const said = page.getByTestId('prompt-toast').filter({ hasText: 'message box is busy' })
  await expect(said).toBeVisible({ timeout: 20_000 })
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('mine')
  await lock(false)
  await said.getByRole('button', { name: 'Try again' }).click()
  await expect(one).toHaveValue('MARKER PROMPT')
  await one.fill('')
})

test('Browser first: the chat comes back beside the page, with the prompt in it', async () => {
  const site = createServer((_q, r) => {
    r.writeHead(200, { 'Content-Type': 'text/html' })
    r.end('<title>Shop</title><h1>Plants that arrive happy</h1>')
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  await page.locator('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")').click()
  const address = page.locator('.browser-address:visible')
  await address.fill(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`)
  await address.press('Enter')
  await menu('browser-first')
  // The chat floats: its own box is still there, in a column with no width.
  const floating = page.locator('[data-floating]')
  await expect(floating).toHaveCount(1)
  // Words typed in the floating chat's own line come along, before the prompt.
  let float: Page | undefined
  await expect
    .poll(() => !!(float = app.windows().find((p) => p.url().endsWith('#float'))))
    .toBe(true)
  // As a click on the mark does (the hidden test window does not paint the mark's animation).
  await float!.locator('.fl-mark').evaluate((e: HTMLElement) => e.click())
  const line = float!.locator('.fl-box input')
  await line.fill('typed while it floats')
  await insert('Marker')
  await expect(box(ids.one)).toHaveValue('typed while it floats\n\nMARKER PROMPT')
  await expect(line).toHaveValue('')
  await expect(floating).toHaveCount(0)
  await expect(box(ids.one)).toBeInViewport({ ratio: 1 })
  await expect(box(ids.one)).toBeFocused()
  await expect(page.getByTestId('prompt-toast')).toContainText('beside the page')
  await shot('26-browser-first')
  await box(ids.one).press('Meta+z')
  await expect(box(ids.one)).toHaveValue(/^typed while it floats\s*$/)
  site.close()
})
