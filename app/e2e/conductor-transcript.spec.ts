import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The inspector's transcript (Conductor → open an agent). Its tool steps once rendered as thin
 * squashed bars: the body is a scrolling flex column and a row with `overflow: hidden` is the one
 * flex shrinks first, so with enough steps every one was cut to a few pixels and they overlapped.
 *
 * Seeded with the shapes of a real store (anonymised): very long Bash output, one 5000-character
 * line, binary junk, errors, Read / Edit / Write / web fetch / MCP / sub-agent / thinking steps,
 * a few hundred steps, and a step that arrives while the inspector is open (a running agent).
 * The second test runs the same checks on COPIES of the real stores (COVE_PERF_DATA, never the
 * originals) and opens real agents (INSPECT_CHATS=<id,id>). SHOT=<folder> saves pictures.
 */
const DB = 'cove.db'
const sql = (db: string, text: string): void => {
  execFileSync('/usr/bin/sqlite3', [db], { input: text })
}
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const ev = (chat: string, seq: number, kind: string, d: object): string =>
  `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(chat)},${seq},${Date.now() + seq},${q(kind)},${q(JSON.stringify({ kind, ...d }))});`

/** The step rows as they are laid out: tall enough to read, nothing clipped, nothing overlapping. */
async function expectSaneSteps(page: Page, where: string): Promise<number> {
  const r = await page.evaluate(() => {
    const body = document.querySelector('.cd-insp-body') as HTMLElement
    const kids = [...body.children] as HTMLElement[]
    const steps = kids.filter((k) => k.classList.contains('cd-insp-tool'))
    const tooShort: string[] = []
    const clipped: string[] = []
    for (const s of steps) {
      const line = s.querySelector('.cd-insp-tool-line') as HTMLElement
      if (s.getBoundingClientRect().height < 20) tooShort.push(s.textContent?.slice(0, 40) ?? '')
      if (line.scrollHeight > line.clientHeight + 1) clipped.push(s.textContent?.slice(0, 40) ?? '')
    }
    const overlaps: number[] = []
    for (let i = 1; i < kids.length; i++) {
      const a = kids[i - 1].getBoundingClientRect()
      const b = kids[i].getBoundingClientRect()
      if (b.top < a.bottom - 0.5) overlaps.push(i)
    }
    return { n: steps.length, tooShort, clipped, overlaps }
  })
  expect(r.tooShort, `${where}: squashed step rows`).toEqual([])
  expect(r.clipped, `${where}: clipped step rows`).toEqual([])
  expect(r.overlaps, `${where}: overlapping rows`).toEqual([])
  return r.n
}

async function shots(page: Page, name: string): Promise<void> {
  if (!process.env.SHOT) return
  mkdirSync(process.env.SHOT, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(process.env.SHOT, `transcript-${name}-${theme}.png`) })
  }
}

/** Open and close the first few steps: the expanded block is bounded and scrolls. */
async function expectExpands(page: Page, shot?: string): Promise<void> {
  const steps = page.getByTestId('cd-insp-step')
  const n = await steps.count()
  let opened = 0
  for (let i = n - 1; i >= 0 && opened < 4; i--) {
    const btn = steps.nth(i).locator('.cd-insp-tool-line')
    if (await btn.isDisabled()) continue
    await btn.scrollIntoViewIfNeeded()
    await btn.click()
    const full = steps.nth(i).locator('.cd-insp-tool-full')
    await expect(full).toBeVisible()
    const box = await full.boundingBox()
    expect(box!.height).toBeLessThanOrEqual(222)
    const fam = await full.evaluate((e) => getComputedStyle(e).fontFamily)
    expect(fam).toMatch(/mono|Menlo|SFMono/i)
    opened++
  }
  expect(opened).toBeGreaterThan(0)
  await expectSaneSteps(page, 'expanded')
  if (shot) await shots(page, shot)
  const openLines = page.locator('.cd-insp-tool.open .cd-insp-tool-line')
  while (await openLines.count()) {
    await openLines.first().scrollIntoViewIfNeeded()
    await openLines.first().click()
  }
  await expect(page.locator('.cd-insp-tool-full')).toHaveCount(0)
}

function seed(db: string, chat: string): void {
  const lines: string[] = ['BEGIN;']
  let s = 1
  const add = (kind: string, d: object): void => {
    lines.push(ev(chat, s++, kind, d))
  }
  add('user', { text: 'Why u stopped?' })
  const longOut = Array.from(
    { length: 400 },
    (_, i) => `2026-11-29 10:${String(i % 60).padStart(2, '0')} req ${i} status=200 ms=${100 + i}`
  ).join('\n')
  const oneLong = 'x'.repeat(5000)
  const junk = `   10136 wb.html\n\u001f\b\u0000\u0000\u0003W]s8\u0014}Y\u0002bĢH${'�'.repeat(30)}\u0007end`
  const mk = (
    i: number,
    name: string,
    detail: string,
    summary: string,
    ok = true,
    about?: string
  ): void => {
    add('tool', { id: `t${i}`, name, detail, ...(about ? { about } : {}) })
    add('tool_result', { toolId: `t${i}`, ok, summary })
  }
  for (let i = 100; i < 400; i++)
    mk(
      i,
      i % 3 ? 'Bash' : 'Read',
      `step ${i} ${'detail '.repeat(30)}`,
      i % 11 === 0 ? 'boom\n'.repeat(20) : 'ok\n'.repeat(40),
      i % 11 !== 0
    )
  mk(
    1,
    'Bash',
    'kubectl logs api-7d9 --since=1h | grep -c session',
    longOut,
    true,
    'Count session lines'
  )
  mk(2, 'Bash', `echo ${oneLong}`, oneLong)
  mk(3, 'Bash', 'tar tzf wb.tgz', junk)
  mk(
    4,
    'Bash',
    'curl -s https://dev.example.test/health',
    'curl: (7) Failed to connect\n'.repeat(30),
    false
  )
  mk(5, 'Read', '/repo/app/src/main/store.ts', 'import x from y\n'.repeat(80))
  add('diff', {
    id: 'd1',
    file: 'store.ts',
    hunks: [{ removed: ['const a = 1'], added: ['const a = 2', 'const b = 3'] }]
  })
  add('file', { id: 'f1', file: 'notes.md', hunks: [{ removed: [], added: ['# Notes', 'line'] }] })
  mk(6, 'WebFetch', 'https://example.test/docs/very/long/path/'.repeat(6), '<html>'.repeat(300))
  mk(7, 'mcp__browser__browser_navigate', 'https://example.test', 'Navigated.')
  mk(
    8,
    'Agent',
    'You are doing an adversarial review of a feature. '.repeat(10),
    'Findings: none',
    true,
    'Adversarial review'
  )
  add('thinking', { id: 'th1', text: 'The stall signature matches both days. '.repeat(30) })
  add('user', { text: 'Why u stopped?' })
  add('assistant', {
    text: 'I restarted the test and it is running again.\n\n**Where the hunt stands:**\n\n- Not caused by a release of ours.\n- The ageing shows on pods from before 24 Nov.'
  })
  lines.push('COMMIT;')
  sql(db, lines.join('\n'))
}

test('inspector: tool steps are readable rows, expand to a bounded block, never squashed', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-transcript-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-transcript-proj-'))
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  const launch = (): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const id = await window.cove.chatCreate(w.id)
      await window.cove.chatUpdate(id, { title: 'WD-900 Long transcript' })
      await window.cove.conductorEnable(w.id, [id])
      return { id }
    })
    await page.waitForTimeout(500)
    await app.close()
    seed(join(data, DB), made.id)

    app = await launch()
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.getByTestId('sidebar-conductor-row').first().click()
    await page.getByTestId('conductor-session').first().locator('.cr-open').click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible()
    await expect(page.getByTestId('cd-insp-step').first()).toBeVisible({ timeout: 10_000 })

    // 40 newest messages are shown: ~35 steps, an error among them.
    const n = await expectSaneSteps(page, 'collapsed')
    expect(n).toBeGreaterThan(20)
    await expect(page.locator('.cd-insp-tool.failed').first()).toBeVisible()
    const red = await page
      .locator('.cd-insp-tool.failed .cd-insp-tool-name')
      .first()
      .evaluate((e) => getComputedStyle(e).color)
    const grey = await page
      .locator('.cd-insp-tool:not(.failed) .cd-insp-tool-name')
      .first()
      .evaluate((e) => getComputedStyle(e).color)
    expect(red).not.toBe(grey)
    await shots(page, 'seeded')

    // Expand / collapse; the expanded block is monospace, bounded, scrolls.
    await expectExpands(page, 'seeded-expanded')

    // A running agent: a new step arrives while the inspector is open and is laid out properly.
    sql(
      join(data, DB),
      ev(made.id, 5000, 'tool', { id: 'live1', name: 'Bash', detail: 'sleep 30 # arrives live' })
    )
    await expect(page.locator('.cd-insp-tool', { hasText: 'arrives live' })).toBeVisible({
      timeout: 10_000
    })
    await expectSaneSteps(page, 'after a live step')

    // Narrow width too (the pane beside Main): a long preview is cut, never wraps out of its row.
    await page.setViewportSize({ width: 900, height: 700 })
    await expectSaneSteps(page, 'narrow')
    await shots(page, 'seeded-narrow')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})

test('inspector on copies of the real stores: real agents, every step kind', async () => {
  const dataDir = process.env.COVE_PERF_DATA
  const ids = (process.env.INSPECT_CHATS ?? '').split(',').filter(Boolean)
  test.skip(!dataDir || !ids.length, 'set COVE_PERF_DATA (copies!) and INSPECT_CHATS=<chat ids>')
  test.setTimeout(300_000)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: dataDir!, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    for (const id of ids) {
      const row = execFileSync(
        '/usr/bin/sqlite3',
        [
          '-readonly',
          join(dataDir!, DB),
          `SELECT w.name || char(9) || c.title FROM chats c JOIN workspaces w ON w.id = c.workspaceId WHERE c.id = ${q(id)}`
        ],
        { encoding: 'utf8' }
      ).trim()
      const [wsName, title] = row.split('\t')
      const info = row ? { ws: wsName, title } : null
      expect(info, `chat ${id} is in the copy`).not.toBeNull()
      await page.getByTestId('sidebar-conductor-row').filter({ hasText: info!.ws }).first().click()
      await page.locator('.cr', { hasText: info!.title }).first().locator('.cr-open').click()
      await expect(page.getByTestId('conductor-inspector')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('cd-insp-step').first()).toBeVisible({ timeout: 30_000 })
      await expectSaneSteps(page, id)
      await expectExpands(page)
      await shots(page, `real-${ids.indexOf(id) + 1}`)
      await page
        .getByTestId('conductor-inspector')

        .getByTestId('conductor-inspector-back')
        .click()
    }
  } finally {
    await app.close().catch(() => undefined)
  }
})
