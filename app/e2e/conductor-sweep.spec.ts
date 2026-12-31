import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The Conductor view, used for real: a small project and a 17-agent one. Open and back from an
 * agent, search, folding Closed, approve, reopen, narrow and wide windows, dark, focus, an empty
 * list, very long titles. SHOT=<folder> saves a picture of each.
 */
const LONG =
  'WD-999 A very long agent title that goes on and on about the downpayment flow, the payout rounding and everything else the ticket mentions'

async function boot(
  titles: string[],
  mcpFile: boolean
): Promise<{
  app: Awaited<ReturnType<typeof electron.launch>>
  page: Page
  ids: string[]
  ws: string
  main: string
  mcp: string
  cleanup: () => void
}> {
  const data = mkdtempSync(join(tmpdir(), 'cove-sweep-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-sweep-proj-'))
  writeFileSync(join(proj, 'README.md'), '# sweep\n')
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      ...(mcpFile ? { COVE_E2E_MCP_URL_FILE: urlFile } : {}),
      NODE_ENV: 'production'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  let mcp = ''
  if (mcpFile) {
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcp = readFileSync(urlFile, 'utf8')
  }
  const made = await page.evaluate(async (names) => {
    const tree = await window.cove.storeTree()
    const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
    const ids: string[] = []
    for (const n of names) {
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: n })
      ids.push(id)
    }
    const st = await window.cove.conductorEnable(w.id, ids)
    return { ws: w.id, ids, main: st!.chatId }
  }, titles)
  return {
    app,
    page,
    ...made,
    mcp,
    cleanup: () => {
      for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
    }
  }
}

async function tool(
  mcp: string,
  ws: string,
  chat: string,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  const res = await fetch(`${mcp}?ws=${ws}&chat=${chat}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  })
  return res.text()
}

const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  await page.screenshot({ path: join(process.env.SHOT, `sweep-${name}.png`) })
}

test('small project: open and back, focus, dark, narrow, long titles, close and reopen', async () => {
  test.setTimeout(120_000)
  const t = await boot(['Fix the header', LONG, 'Pricing page'], true)
  const { page } = t
  try {
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    const panel = page.getByTestId('conductor-panel')
    await expect(panel).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('conductor-session')).toHaveCount(3)
    // Three agents: no search box. The header says Agents, and nothing says session or Main.
    await expect(page.locator('.cd-search')).toHaveCount(0)
    await expect(panel).toContainText('Conductor agents')
    for (const id of ['conductor-panel', 'conductor-mainhead', 'sidebar-conductor'])
      for (const word of [/\bSessions?\b/, /\bMain\b/])
        await expect(page.getByTestId(id)).not.toContainText(word)
    // Each row carries the agent's id as a pill after its icon: its ticket key when its title
    // starts with one (the long "WD-999 …"), else the number the Conductor says (#101…).
    const refs = page.locator('[data-testid=conductor-session] [data-testid=agent-ref]')
    await expect(refs).toHaveCount(3)
    await expect(refs.filter({ hasText: /^#10\d$/ })).toHaveCount(2)
    await expect(refs.filter({ hasText: /^WD-999$/ })).toHaveCount(1)
    await shot(page, 'small-light')

    // Long titles are cut with an ellipsis, never wider than the row.
    const over = await page.evaluate(() =>
      [...document.querySelectorAll('.cr')].some((r) => r.scrollWidth > r.clientWidth + 1)
    )
    expect(over).toBe(false)

    // Open an agent and come back.
    await page.getByTestId('conductor-session').first().locator('.cr-open').click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible()
    await expect(page.getByTestId('agent-header').getByTestId('agent-ref')).toContainText(/#10\d/)
    await shot(page, 'small-inspector')
    await page.getByTestId('conductor-inspector-back').first().click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(3)
    await expect(page.getByTestId('conductor-inspector')).toHaveCount(0)

    // A row takes focus and shows no orange ring.
    await page.getByTestId('conductor-session').first().locator('.cr-open').focus()
    const ring = await page.evaluate(() => {
      const cs = getComputedStyle(document.activeElement as HTMLElement)
      return { outline: cs.outlineStyle, shadow: cs.boxShadow }
    })
    expect(ring.outline === 'none' || ring.outline === '').toBe(true)
    expect(ring.shadow).toBe('none')

    // Dark, narrow, wide.
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await shot(page, 'small-dark')
    await page.setViewportSize({ width: 900, height: 700 })
    await page.waitForTimeout(400)
    await shot(page, 'small-narrow')
    await page.setViewportSize({ width: 1800, height: 1000 })
    await page.waitForTimeout(400)
    await shot(page, 'small-wide')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))

    // Close one: it goes under a folded Closed with its count; Reopen brings it back.
    await page.getByTestId('conductor-session').first().hover()
    await page.getByRole('button', { name: 'Close', exact: true }).first().click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(2)
    await expect(page.getByTestId('conductor-filter-closed')).toContainText('1')
    await expect(panel).toContainText('Conductor agents 2')
    await page.getByTestId('conductor-filter-closed').click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(1)
    await page.getByTestId('conductor-session').first().hover()
    await page.getByRole('button', { name: 'Reopen' }).click()
    await expect(page.getByTestId('conductor-filter-closed')).toHaveText('Closed')
    await page.getByTestId('conductor-filter-active').click()
    await expect(panel).toContainText('Conductor agents 3')

    // A permission waiting: a short line, and Approve answers it.
    const ask = tool(t.mcp, t.ws, t.ids[0], 'permission_prompt', {
      tool_name: 'Edit',
      input: { file_path: '/p/e2e/conductor.spec.ts' }
    })
    ask.catch(() => undefined)
    await expect(page.getByTestId('conductor-approval')).toContainText(
      'Wants to edit /p/e2e/conductor.spec.ts'
    )
    await shot(page, 'small-approval')
    await page.getByTestId('conductor-approve').click()
    expect(await ask).toContain('allow')
    await expect(page.getByTestId('conductor-approval')).toHaveCount(0)
    await expect(panel).toContainText('Conductor agents 3')
  } finally {
    await t.app.close()
    t.cleanup()
  }
})

test('empty Conductor: says what to do, no stray group headers', async () => {
  test.setTimeout(60_000)
  const t = await boot([], false)
  try {
    await t.page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    const panel = t.page.getByTestId('conductor-panel')
    await expect(panel).toContainText('No agents yet')
    await expect(t.page.locator('.cr')).toHaveCount(0)
    await shot(t.page, 'empty')
  } finally {
    await t.app.close()
    t.cleanup()
  }
})

test('17 agents: search, fold Closed, To-dos left with the list narrow, back again', async () => {
  test.setTimeout(120_000)
  const titles = Array.from({ length: 17 }, (_, i) =>
    i % 3 === 0
      ? `WD-${200 + i} Fix crash in flow ${i}`
      : `Agent number ${i} ${i === 4 ? LONG : ''}`
  )
  const t = await boot(titles, true)
  const { page } = t
  try {
    for (let i = 0; i < 6; i++)
      await tool(t.mcp, t.ws, t.main, 'conductor_note_session', {
        ticket: 101 + i,
        summary: '**Done** — `x` ![image](a.png) [link](http://x)'
      })
    for (const id of t.ids.slice(-3))
      await page.evaluate(([w, c]) => window.cove.conductorClose(w, c), [t.ws, id])
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    const panel = page.getByTestId('conductor-panel')
    await expect(page.getByTestId('conductor-session')).toHaveCount(14, { timeout: 15_000 })
    // Search narrows the list and says when nothing matches.
    await page.locator('.cd-search').fill('flow 3')
    await expect(page.getByTestId('conductor-session')).toHaveCount(1)
    await page.locator('.cd-search').fill('zzzz')
    await expect(panel).toContainText('No agent matches')
    await page.locator('.cd-search').fill('')
    await expect(page.getByTestId('conductor-session')).toHaveCount(14)
    // Closed folds and unfolds; the header count leaves closed ones out.
    await expect(panel).toContainText('Conductor agents 14')
    await page.getByTestId('conductor-filter-closed').click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(3)
    await page.getByTestId('conductor-filter-active').click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(14)
    await shot(page, 'many-light')
    // To-dos open on the left, the agents go to a compact column right of the chat; an agent opens in it.
    await page.getByRole('button', { name: 'Todo' }).click()
    await expect(page.locator('.cd-tree.compact')).toBeVisible()
    await expect(page.locator('.cd-search')).toHaveCount(0)
    await page.waitForTimeout(400)
    await shot(page, 'many-todo')
    await page.getByTestId('conductor-session').nth(2).click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible()
    await page.waitForTimeout(400)
    await shot(page, 'many-todo-inspector')
    await page.getByTestId('conductor-inspector-back').first().click()
    // Closing To-dos brings the full layout back.
    await page.getByRole('button', { name: 'Todo' }).click()
    await expect(page.locator('.cd-tree.compact')).toHaveCount(0)
    await expect(page.locator('.cd-search')).toBeVisible()
    await page.waitForTimeout(500)
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await shot(page, 'many-dark')
  } finally {
    await t.app.close()
    t.cleanup()
  }
})

test('a saved Agents tab opens on Todo, and the pane has no tabs of its own', async () => {
  test.setTimeout(90_000)
  const t = await boot(['Fix the header', 'Pricing page'], false)
  const { page } = t
  try {
    // The panel once had an Agents tab (a copy of the Conductor's list); a saved choice of it
    // must land on Todo.
    await page.evaluate((ws) => {
      localStorage.setItem('cove.e2e', '1')
      localStorage.setItem(`deskTab:${ws}`, 'sessions')
      // A new install starts with an empty strip.
      localStorage.setItem(
        'cove.stripApps.v1',
        JSON.stringify({ builtins: ['files', 'board', 'term', 'browser'], removed: [] })
      )
    }, t.ws)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    // Every mounted conversation keeps its desk; look at the one on screen.
    const check = async (): Promise<void> => {
      await expect(page.locator('[data-testid=board-title]:visible')).toHaveText('Todo')
      await expect(page.locator('.board-head:visible [role="tab"]')).toHaveCount(0)
      await expect(page.getByTestId('conductor-routing')).toHaveCount(0)
    }
    // In the Conductor view, To-dos open on the left beside the narrow list.
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-session]:visible')).toHaveCount(2, {
      timeout: 15_000
    })
    await page.locator('.desk-tabs:visible [data-tab=board]').click()
    await check()
    await page.waitForTimeout(400)
    await shot(page, 'todos-tabs-light')
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await page.waitForTimeout(300)
    await shot(page, 'todos-tabs-dark')
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    // In an agent's own chat, the panel is the same: no copy of the agents list in it.
    await page.evaluate(
      ([ws, id]) =>
        (
          window as unknown as {
            __store: { getState: () => { selectChat: (w: string, c: string) => void } }
          }
        ).__store
          .getState()
          .selectChat(ws, id),
      [t.ws, t.ids[0]]
    )
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('cove:app-pane', { detail: { pane: 'board' } }))
    )
    await check()
    await expect(page.locator('[data-testid="conductor-panel"]:visible')).toHaveCount(0)
    await page.waitForTimeout(400)
    await shot(page, 'todos-tabs-agent')
  } finally {
    await t.app.close()
    t.cleanup()
  }
})
