import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real-data verification of the prompt library agent tools (app_prompts, app_prompts_add)
 * against an isolated cp -c clone of COVE_PERF_DATA (from data_copy):
 * - exercises the actual exposed MCP HTTP route (tools/list, tools/call)
 * - preserves every pre-existing prompt in the populated store
 * - batch-adds realistic named prompts, deduplicates on retry, and never auto-sends
 * - live-updates an open Prompt Library modal over the populated app in light and dark
 * - persists across an app restart against the same isolated clone
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PLIB_TOOLS_REAL_SHOTS
const PROJECT = process.env.PLIB_PROJECT ?? ''

test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE_CLAUDE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update' || process.argv.includes('text')) process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-ptr', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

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

const LIVE_PROMPT = {
  name: 'Write crisp release notes',
  text: 'Summarize the changes in [release] for end users: lead with what changed for them, skip internal refactors, and list any breaking steps.'
}

async function rpc(
  mcpUrl: string,
  method: string,
  params: Record<string, unknown>,
  ws: string,
  chat: string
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

async function callTool(
  mcpUrl: string,
  ws: string,
  chat: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ text: string; isError: boolean }> {
  const msg = await rpc(mcpUrl, 'tools/call', { name, arguments: args }, ws, chat)
  if (msg.error) throw new Error(msg.error.message)
  const r = msg.result as { isError?: boolean; content: { text?: string }[] }
  return { text: r.content.map((c) => c.text ?? '').join('\n'), isError: !!r.isError }
}

test('populated data_copy: MCP tool batch, live add, retry dedupe, preservation, light/dark, restart', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-plib-tools-real-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-plib-tools-home-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])

  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, name), name === 'claude' ? FAKE_CLAUDE : '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, name), 0o755)
  }
  if (OUT) mkdirSync(OUT, { recursive: true })

  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const urlFile = join(data, 'mcp-url.txt')

  let app: ElectronApplication | null = null
  const launch = async (): Promise<{ page: Page; mcpUrl: string }> => {
    if (existsSync(urlFile)) unlinkSync(urlFile)
    app = await electron.launch({
      args: [entry],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${bin}:${process.env.PATH}`,
        COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
        COVE_E2E_AGY_BIN: join(bin, 'agy'),
        COVE_E2E_QUIET: '1',
        COVE_E2E_MCP_URL_FILE: urlFile,
        COVE_USER_DATA: data,
        NODE_ENV: 'production'
      }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await expect.poll(() => existsSync(urlFile), { timeout: 30_000 }).toBe(true)
    const mcpUrl = readFileSync(urlFile, 'utf8').trim()
    return { page, mcpUrl }
  }

  try {
    let { page, mcpUrl } = await launch()
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.e2e', '1')
    })
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    // Open a real populated Conductor row so the populated workspace & composer sit behind the modal.
    const conductorRow = page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
    await expect(conductorRow).toBeVisible({ timeout: 30_000 })
    await conductorRow.locator('.sidebar-conductor-name').click()

    const box = page
      .locator('[data-conductor-main]')
      .filter({ visible: true })
      .first()
      .locator('textarea.easy-input')
    await expect(box).toBeEnabled({ timeout: 30_000 })

    const target = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const allWs = tree.flatMap((g) => g.workspaces)
      const ws = allWs.find((w) => w.conductorChatId) ?? allWs[0]
      const chatId = ws.conductorChatId ?? (await window.cove.chatCreate(ws.id))
      const prompts = await window.cove.promptLibraryList()
      return {
        projectCount: allWs.length,
        wsId: ws.id,
        chatId,
        baseline: prompts
      }
    })
    expect(target.projectCount).toBeGreaterThan(1)

    const userMsgsBefore = await page.locator('.easy-user').count()
    const composerBefore = await box.inputValue()

    // 1. Verify actual MCP HTTP route exposes app_prompts + app_prompts_add on chats, not routines.
    const chatTools = await rpc(mcpUrl, 'tools/list', {}, target.wsId, target.chatId)
    const chatToolNames = ((chatTools.result?.tools as { name: string }[]) ?? []).map((t) => t.name)
    expect(chatToolNames).toContain('app_prompts')
    expect(chatToolNames).toContain('app_prompts_add')

    const routineTools = await rpc(mcpUrl, 'tools/list', {}, `${target.wsId}::routine`, '')
    const routineToolNames = ((routineTools.result?.tools as { name: string }[]) ?? []).map(
      (t) => t.name
    )
    expect(routineToolNames).not.toContain('app_prompts')
    expect(routineToolNames).not.toContain('app_prompts_add')

    // 2. List existing prompts over MCP before mutating anything.
    const initial = await callTool(mcpUrl, target.wsId, target.chatId, 'app_prompts')
    expect(initial.isError).toBe(false)
    expect(initial.text).toContain(`${target.baseline.length} prompt`)
    for (const p of target.baseline.slice(0, 5)) expect(initial.text).toContain(p.name)

    // 3. Batch add 4 realistic named prompts over MCP.
    const batchRes = await callTool(mcpUrl, target.wsId, target.chatId, 'app_prompts_add', {
      prompts: REALISTIC_BATCH
    })
    expect(batchRes.isError).toBe(false)
    expect(batchRes.text).toContain('Added 4 prompts to the prompt library')
    expect(batchRes.text).toContain('nothing was sent or run')
    const afterBatchCount = target.baseline.length + REALISTIC_BATCH.length
    expect(batchRes.text).toContain(`Total in library: ${afterBatchCount}`)

    // 4. Retry exact batch + an existing prompt's text under a new name: zero duplicates, existing intact.
    const sampleExisting = target.baseline[0]
    const retryRes = await callTool(mcpUrl, target.wsId, target.chatId, 'app_prompts_add', {
      prompts: [
        ...REALISTIC_BATCH,
        ...(sampleExisting
          ? [{ name: 'Attempted rename on retry', text: sampleExisting.text }]
          : [])
      ]
    })
    expect(retryRes.isError).toBe(false)
    expect(retryRes.text).toContain('No new prompts added')
    expect(retryRes.text).toContain(`Total in library: ${afterBatchCount}`)
    if (sampleExisting) {
      expect(retryRes.text).toContain(`${sampleExisting.name} (already in library)`)
    }

    // Confirm no auto-sending or composer mutation happened.
    expect(await page.locator('.easy-user').count()).toBe(userMsgsBefore)
    expect(await box.inputValue()).toBe(composerBefore)

    // Confirm every single pre-existing prompt kept its exact id, name, text, and timestamps.
    const afterRetry = await page.evaluate(() => window.cove.promptLibraryList())
    expect(afterRetry).toHaveLength(afterBatchCount)
    for (const orig of target.baseline) {
      expect(afterRetry.find((p) => p.id === orig.id)).toEqual(orig)
    }

    // 5. Open the Prompt Library modal over the populated app and live-add 1 more prompt via MCP.
    const menu = (n: string): Promise<void> =>
      app!.evaluate(
        ({ BrowserWindow }, n) => BrowserWindow.getAllWindows()[0]?.webContents.send(`menu:${n}`),
        n
      )
    const panel = page.locator('.plib-panel')
    const rows = panel.locator('.plib-row-name')

    await menu('prompts')
    await expect(panel).toBeVisible()
    await expect(rows).toHaveCount(afterBatchCount)
    await expect(rows.nth(0)).toHaveText('10x bottleneck audit')

    const liveRes = await callTool(mcpUrl, target.wsId, target.chatId, 'app_prompts_add', {
      prompts: [LIVE_PROMPT]
    })
    expect(liveRes.isError).toBe(false)
    const finalCount = afterBatchCount + 1
    await expect(rows).toHaveCount(finalCount)
    await expect(rows.first()).toHaveText(LIVE_PROMPT.name)

    // Select a multi-blank prompt for clean visual inspection in light & dark.
    await panel.locator('.plib-row', { hasText: '10x bottleneck audit' }).click()
    await expect(panel.locator('.plib-preview h3')).toHaveText('10x bottleneck audit')
    await expect(panel.locator('.plib-preview mark')).toHaveCount(2)

    if (OUT) {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `populated-${theme}.png`) })
      }
    }

    // 6. Restart against the SAME isolated clone and verify persistence via both UI and MCP route.
    await app!.close()
    app = null
    ;({ page, mcpUrl } = await launch())
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900))
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const afterRestart = await callTool(mcpUrl, target.wsId, target.chatId, 'app_prompts', {
      query: 'bottleneck',
      include_text: true
    })
    expect(afterRestart.isError).toBe(false)
    expect(afterRestart.text).toContain(`(${finalCount} total in library)`)
    expect(afterRestart.text).toContain('10x bottleneck audit')
    expect(afterRestart.text).toContain('Profile the real hot path')

    await app!.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:prompts')
    )
    await expect(page.locator('.plib-panel')).toBeVisible()
    await expect(page.locator('.plib-panel .plib-row-name')).toHaveCount(finalCount)
    await expect(page.locator('.plib-panel .plib-row-name').first()).toHaveText(LIVE_PROMPT.name)

    const persisted = await page.evaluate(() => window.cove.promptLibraryList())
    for (const orig of target.baseline) {
      expect(persisted.find((p) => p.id === orig.id)).toEqual(orig)
    }

    console.log(
      `[populated-check] projects=${target.projectCount} baseline=${target.baseline.length} final=${finalCount}`
    )
  } finally {
    await app?.close()
    for (const d of [data, home]) rmSync(d, { recursive: true, force: true })
  }
})
