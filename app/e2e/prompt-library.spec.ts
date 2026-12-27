import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The prompt library: ⌘P (or the button in the message box, or ⌘K) finds a prompt and puts it in
 * the box without sending or replacing anything; [blanks] are walked with Tab; prompts are saved
 * from the box and from a sent message, edited, deleted with Undo, and are there after a restart.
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

let app: ElectronApplication
let page: Page
const data = mkdtempSync(join(tmpdir(), 'cove-e2e-plib-data-'))
const proj = mkdtempSync(join(tmpdir(), 'cove-e2e-plib-proj-'))
const bin = mkdtempSync(join(tmpdir(), 'cove-e2e-plib-bin-'))

async function launch(): Promise<void> {
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
}

const menu = (name: string): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, n) => BrowserWindow.getAllWindows()[0]?.webContents.send(`menu:${n}`),
    name
  )
const box = (): ReturnType<Page['locator']> => page.locator('textarea.easy-input:visible')
const panel = (): ReturnType<Page['locator']> => page.locator('.plib-panel')
const search = (): ReturnType<Page['locator']> => panel().locator('.cmdk-input')
const rows = (): ReturnType<Page['locator']> => panel().locator('.plib-row-name')
const toast = (): ReturnType<Page['locator']> => page.getByTestId('prompt-toast')
const selected = (): Promise<string> =>
  box().evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))
async function openLibrary(): Promise<void> {
  await menu('prompts')
  await expect(search()).toBeFocused()
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  writeFileSync(join(bin, 'claude'), FAKE)
  chmodSync(join(bin, 'claude'), 0o755)
  await launch()
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  const name = await page.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces)[0]
    await window.cove.chatCreate(ws.id)
    return ws.name
  })
  await page.click(`.sidebar-item:has-text("${name}")`)
  await expect(box()).toBeEnabled({ timeout: 20_000 })
})
test.afterAll(async () => {
  await app?.close()
})

test('the examples are there, go in one step, come back with Undo', async () => {
  await openLibrary()
  await expect(rows()).toHaveCount(5)
  await panel().getByRole('button', { name: 'Remove them' }).click()
  await expect(panel().getByText('Keep the prompts you use again and again')).toBeVisible()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(rows()).toHaveCount(5)
  await panel().getByRole('button', { name: 'Remove them' }).click()
  await expect(rows()).toHaveCount(0)
})

test('from an empty library: write one, insert it with the keyboard, nothing is sent', async () => {
  await panel().locator('.plib-empty').getByRole('button', { name: 'New prompt' }).click()
  const text = panel().locator('#plib-text')
  await expect(text).toBeFocused()
  await text.fill('Write about [subject] for [reader].\n\nKeep it short. More on [subject].')
  await expect(panel().locator('.plib-hint')).toContainText('subject, reader')
  await text.press('Meta+Enter')
  await expect(rows()).toHaveText(['Write about [subject] for [reader]'])
  await expect(search()).toBeFocused()
  await search().press('Enter')
  await expect(panel()).toHaveCount(0)
  await expect(box()).toHaveValue(
    'Write about [subject] for [reader].\n\nKeep it short. More on [subject].'
  )
  await expect(box()).toBeFocused()
  await expect(page.locator('.easy-user')).toHaveCount(0)
})

test('Tab walks the blanks, then is Tab again', async () => {
  await expect.poll(selected).toBe('[subject]')
  await page.waitForTimeout(100)
  await box().pressSequentially('bees')
  await box().press('Tab')
  expect(await selected()).toBe('[reader]')
  await box().pressSequentially('children')
  await box().press('Tab')
  expect(await selected()).toBe('[subject]')
  await box().press('Tab')
  expect(await selected()).toBe('[subject]')
  await box().pressSequentially('honey')
  await box().press('Tab')
  await expect(box()).toBeFocused()
  await expect(box()).toHaveValue('Write about bees for children.\n\nKeep it short. More on honey.')
  await box().press('Tab')
  await expect(box()).not.toBeFocused()
})

test('goes after what is typed and selected, and ⌘Z takes it out', async () => {
  // Its own prompt, so it also runs alone: the last one saved is first in the list.
  await page.evaluate(async () => {
    const mine = (await window.cove.promptLibraryList()).filter((p) => /^Write about/.test(p.text))
    await window.cove.promptLibraryRemove(mine.map((p) => p.id))
    await window.cove.promptLibrarySave({
      name: '',
      text: 'Write about [subject] for [reader].\n\nKeep it short. More on [subject].'
    })
  })
  await box().fill('My own words')
  await box().evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 12))
  await page.locator('.easy-prompts:visible').click()
  await expect(search()).toBeFocused()
  await search().press('Enter')
  await expect(box()).toHaveValue(/^My own words\n\nWrite about \[subject\]/)
  await page.waitForTimeout(100)
  await box().press('Meta+z')
  await expect(box()).toHaveValue('My own words')
})

test('saves what is in the box, which stays there; the same words are kept once', async () => {
  await openLibrary()
  await search().press('Meta+s')
  const name = panel().locator('#plib-name')
  await expect(name).toHaveValue('My own words')
  await name.fill('Mine')
  await name.press('Enter')
  await expect(panel()).toHaveCount(0)
  await expect(toast()).toContainText('“Mine” is in your prompt library')
  await expect(box()).toHaveValue('My own words')
  await expect(box()).toBeFocused()
  await openLibrary()
  await expect(panel().locator('.plib-keep')).toHaveCount(0)
  await search().press('Escape')
  await expect(panel()).toHaveCount(0)
})

test('saves a message that was sent', async () => {
  await box().fill('Check every link on the site. Then list the broken ones.')
  await box().press('Enter')
  const sent = page.locator('.easy-user', { hasText: 'Check every link' })
  await sent.hover()
  await sent.getByRole('button', { name: 'Save as prompt' }).click()
  const name = panel().locator('#plib-name')
  await expect(name).toHaveValue('Check every link on the site')
  await name.press('Enter')
  await expect(toast()).toContainText('is in your prompt library')
  await toast().getByRole('button', { name: 'Show' }).click()
  await expect(rows().first()).toHaveText('Check every link on the site')
})

test('search, edit, half-written words are not lost, delete and Undo', async () => {
  await search().fill('broken')
  await expect(rows()).toHaveCount(1)
  await search().press('Meta+e')
  const name = panel().locator('#plib-name')
  await name.fill('Links')
  await name.press('Escape')
  await expect(panel().getByText('This is not saved.')).toBeVisible()
  await panel().getByRole('button', { name: 'Keep editing' }).click()
  await panel().getByRole('button', { name: /^Save/ }).click()
  await expect(rows().first()).toHaveText('Links')
  await search().fill('links')
  await panel().getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(panel().getByText('No prompt has “links” in it.')).toBeVisible()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(rows()).toHaveCount(1)
  // Nothing found: Return starts one with that name.
  await search().fill('Brand new')
  await search().press('Enter')
  await expect(name).toHaveValue('Brand new')
  await name.press('Escape')
  await panel().getByRole('button', { name: 'Discard' }).click()
  await search().press('Escape')
  await search().press('Escape')
  await expect(panel()).toHaveCount(0)
})

test('⌘K finds a prompt and inserts it; from Settings it lands in the chat', async () => {
  await box().fill('')
  await menu('command-palette')
  await page.locator('.cmdk-input').fill('Mine')
  await page.locator('[data-section="Prompts"] .cmdk-item').first().click()
  await expect(box()).toHaveValue('My own words')
  await expect(box()).toBeFocused()
  await box().fill('')
  await menu('settings')
  await expect(box()).toHaveCount(0)
  await openLibrary()
  await search().fill('Mine')
  await search().press('Enter')
  await expect(box()).toHaveValue('My own words')
  await box().fill('')
})

test('everything is there after a restart', async () => {
  await openLibrary()
  const before = (await rows().allInnerTexts()).sort()
  expect(before).toEqual(['Links', 'Mine', 'Write about [subject] for [reader]'])
  await app.close()
  await launch()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await openLibrary()
  expect((await rows().allInnerTexts()).sort()).toEqual(before)
})
