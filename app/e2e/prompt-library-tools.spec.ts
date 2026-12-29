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
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Agent tools for the prompt library (app_prompts, app_prompts_add):
 * - exposed on interactive chat MCP sessions (and kept off background routines)
 * - lists and searches existing prompts
 * - adds a realistic batch of named prompts while preserving existing ones
 * - avoids duplicates on retry and never sends or executes saved content
 * - live-updates an open Prompt Library modal and persists across restarts
 */
const FAKE_CLAUDE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-pt', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

const SHOTS = process.env.PLIB_TOOLS_SHOTS

let app: ElectronApplication
let page: Page
let data: string
let proj: string
let bin: string
let mcpUrl: string
let wsId: string
let chatId: string

async function launch(): Promise<void> {
  const urlFile = join(data, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
}

async function rpc(
  method: string,
  params: Record<string, unknown>,
  ws = wsId,
  chat = chatId
): Promise<{ result?: Record<string, unknown>; error?: { message: string } }> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(ws)}&chat=${encodeURIComponent(chat)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  return JSON.parse(json)
}

async function tool(
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ text: string; isError: boolean }> {
  const msg = await rpc('tools/call', { name, arguments: args })
  if (msg.error) throw new Error(msg.error.message)
  const r = msg.result as { isError?: boolean; content: { text?: string }[] }
  return { text: r.content.map((c) => c.text ?? '').join('\n'), isError: !!r.isError }
}

const menu = (name: string): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, n) => BrowserWindow.getAllWindows()[0]?.webContents.send(`menu:${n}`),
    name
  )

const box = (): ReturnType<Page['locator']> => page.locator('textarea.easy-input:visible')
const panel = (): ReturnType<Page['locator']> => page.locator('.plib-panel')
const rows = (): ReturnType<Page['locator']> => panel().locator('.plib-row-name')

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'cove-e2e-plib-tools-data-'))
  proj = mkdtempSync(join(tmpdir(), 'cove-e2e-plib-tools-proj-'))
  bin = mkdtempSync(join(tmpdir(), 'cove-e2e-plib-tools-bin-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE)
  chmodSync(join(bin, 'claude'), 0o755)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })

  await launch()
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 840))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  const made = await page.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces)[0]
    const id = await window.cove.chatCreate(ws.id)
    return { wsId: ws.id, name: ws.name, chatId: id }
  })
  wsId = made.wsId
  chatId = made.chatId
  await page.click(`.sidebar-item:has-text("${made.name}")`)
  await expect(box()).toBeEnabled({ timeout: 20_000 })
})

test.afterAll(async () => {
  await app?.close()
  for (const d of [data, proj, bin]) if (d) rmSync(d, { recursive: true, force: true })
})

const REALISTIC_BATCH = [
  {
    name: '10x bottleneck audit',
    text: `Measure before touching code in [service or flow].

1. Profile the real hot path and name the top three bottlenecks with timings.
2. Separate algorithmic waste from I/O, redundant renders, and lock contention.
3. Propose the smallest change that gives an order-of-magnitude improvement without breaking [invariants].
4. Verify with before/after measurements on realistic data.`
  },
  {
    name: 'Dead code & complexity sweep',
    text: `Inspect [directory or module] for code that no longer earns its keep.

List unused exports, stale feature flags, duplicated helpers, and over-abstracted wrappers. For each item, cite the exact file and confirm nothing references it before suggesting removal.`
  },
  {
    name: 'Error path stress test',
    text: `Trace every failure path in [feature] as if the network drops or a disk write fails halfway through.

Check for silent data loss, half-written state, stuck spinners, and missing recovery actions. Reproduce the worst failure in a targeted test before fixing it.`
  },
  {
    name: 'UI polish in light and dark',
    text: `Open [screen] in both light and dark themes at wide and narrow widths with realistic data.

Check contrast, truncation, keyboard navigation, empty states, and focus rings. Fix every rough edge and inspect updated screenshots before reporting.`
  }
]

test('exposes app_prompts and app_prompts_add on chat sessions, not routines', async () => {
  const chatTools = await rpc('tools/list', {})
  const chatNames = ((chatTools.result?.tools as { name: string }[]) ?? []).map((t) => t.name)
  expect(chatNames).toContain('app_prompts')
  expect(chatNames).toContain('app_prompts_add')

  const routineTools = await rpc('tools/list', {}, `${wsId}::routine`, '')
  const routineNames = ((routineTools.result?.tools as { name: string }[]) ?? []).map((t) => t.name)
  expect(routineNames).not.toContain('app_prompts')
  expect(routineNames).not.toContain('app_prompts_add')
})

test('lists, batch-adds, deduplicates on retry, preserves existing prompts, and never auto-sends', async () => {
  // Seed one user-owned prompt first so we verify existing prompts stay intact.
  await page.evaluate(() =>
    window.cove.promptLibrarySave({
      name: 'Release checklist',
      text: 'Verify changelog, targeted tests, and rollback notes for [version].'
    })
  )

  const initial = await tool('app_prompts')
  expect(initial.isError).toBe(false)
  expect(initial.text).toContain('6 prompts in the prompt library')
  expect(initial.text).toContain('Release checklist')

  const added = await tool('app_prompts_add', { prompts: REALISTIC_BATCH })
  expect(added.isError).toBe(false)
  expect(added.text).toContain('Added 4 prompts to the prompt library')
  expect(added.text).toContain('nothing was sent or run')
  expect(added.text).toContain('Total in library: 10')

  // Retry the same batch plus a duplicate of the existing prompt under a new name.
  const retry = await tool('app_prompts_add', {
    prompts: [
      ...REALISTIC_BATCH,
      {
        name: 'Attempted overwrite of existing',
        text: 'Verify changelog, targeted tests, and rollback notes for [version].'
      }
    ]
  })
  expect(retry.isError).toBe(false)
  expect(retry.text).toContain('No new prompts added')
  expect(retry.text).toContain('all 5 already exist')
  expect(retry.text).toContain('Release checklist (already in library)')
  expect(retry.text).toContain('Total in library: 10')

  // Saved content is never sent or dropped into the composer automatically.
  await expect(page.locator('.easy-user')).toHaveCount(0)
  await expect(box()).toHaveValue('')

  // Query with full text returns the saved prompt intact.
  const searchRes = await tool('app_prompts', { query: 'bottleneck', include_text: true })
  expect(searchRes.isError).toBe(false)
  expect(searchRes.text).toContain('10x bottleneck audit')
  expect(searchRes.text).toContain('blanks: [service or flow], [invariants]')
  expect(searchRes.text).toContain('Profile the real hot path')
})

test('saved entries appear in the prompt library modal, live-update while open, and look clean in light and dark', async () => {
  await menu('prompts')
  await expect(panel()).toBeVisible()
  await expect(rows()).toHaveCount(10)
  await expect(rows().nth(0)).toHaveText('10x bottleneck audit')
  await expect(rows().nth(1)).toHaveText('Dead code & complexity sweep')
  await expect(rows().nth(2)).toHaveText('Error path stress test')
  await expect(rows().nth(3)).toHaveText('UI polish in light and dark')
  await expect(rows().nth(4)).toHaveText('Release checklist')

  // Add one more while the modal is already open — verifies live prompt-library:changed updates.
  const live = await tool('app_prompts_add', {
    prompts: [
      {
        name: 'Write crisp release notes',
        text: 'Summarize the changes in [release] for end users: lead with what changed for them, skip internal refactors, and list any breaking steps.'
      }
    ]
  })
  expect(live.isError).toBe(false)
  await expect(rows()).toHaveCount(11)
  await expect(rows().first()).toHaveText('Write crisp release notes')

  // Select a multi-blank prompt for clean visual inspection in light and dark.
  await panel().locator('.plib-row', { hasText: '10x bottleneck audit' }).click()
  await expect(panel().locator('.plib-preview h3')).toHaveText('10x bottleneck audit')
  await expect(panel().locator('.plib-preview mark')).toHaveCount(2)

  if (SHOTS) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(SHOTS, `prompt-library-agent-added-${theme}.png`) })
    }
  }
})

test('agent-added prompts persist across an app restart', async () => {
  await app.close()
  await launch()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  await menu('prompts')
  await expect(panel()).toBeVisible()
  await expect(rows()).toHaveCount(11)
  await expect(rows().first()).toHaveText('Write crisp release notes')
  await expect(panel().locator('.plib-row-name', { hasText: '10x bottleneck audit' })).toBeVisible()
  await expect(panel().locator('.plib-row-name', { hasText: 'Release checklist' })).toBeVisible()
})
