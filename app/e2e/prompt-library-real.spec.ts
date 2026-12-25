import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Real data: the prompt library over a real Conductor and its message box: empty, one prompt, 60
 * prompts, a very long one, a narrow window, light and dark; and what typing costs with the library
 * full. COVE_PERF_DATA = copies of cove.db and transcripts.sqlite (cloned per run with `cp -c`);
 * PLIB_SHOTS=<folder> keeps the pictures, PLIB_PROJECT the project (default the
 * first one with a Conductor). The agents are
 * stand-ins with a temp HOME, so nothing runs in the real folders.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PLIB_SHOTS
const PROJECT = process.env.PLIB_PROJECT ?? ''

test.skip(!DATA, 'set COVE_PERF_DATA')

const TOPICS =
  'landing page,sign-up form,pricing table,release notes,weekly report,app icon,search box,invoice email,help page,onboarding,dashboard,settings screen'.split(
    ','
  )
const JOBS = [
  'Review the',
  'Rewrite the',
  'Find what is slow in the',
  'Compare three versions of the',
  'Test on a phone: the'
]
const CLAUDE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update' || process.argv.includes('text')) process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-p', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test('real data: the prompt library, empty to full, wide and narrow', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-plib-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const home = mkdtempSync(join(tmpdir(), 'cove-plib-home-'))
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  for (const name of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, name), name === 'claude' ? CLAUDE : '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, name), 0o755)
  }
  if (OUT) mkdirSync(OUT, { recursive: true })
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.e2e', '1')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const shots = async (name: string): Promise<void> => {
      if (!OUT) return
      for (const t of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), t)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${name}-${t}.png`) })
      }
    }
    const menu = (n: string): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, n) => BrowserWindow.getAllWindows()[0].webContents.send(`menu:${n}`),
        n
      )
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: PROJECT })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const box = page
      .locator('[data-conductor-main]')
      .filter({ visible: true })
      .first()
      .locator('textarea.easy-input')
    await expect(box).toBeEnabled({ timeout: 30_000 })
    await box.click()
    await box.fill('')
    const panel = page.locator('.plib-panel')
    const search = panel.locator('.cmdk-input')
    const rows = panel.locator('.plib-row')

    // 1. First open: the examples; then empty.
    await menu('prompts')
    await expect(rows).toHaveCount(5)
    await shots('1-examples')
    await panel.getByRole('button', { name: 'Remove them' }).click()
    await expect(rows).toHaveCount(0)
    await shots('2-empty')

    // 2. One prompt, written here.
    await panel.locator('.plib-empty').getByRole('button', { name: 'New prompt' }).click()
    await panel
      .locator('#plib-text')
      .fill('Review the [page] on a phone.\n\nList what is hard to read or tap, worst first.')
    const name = panel.locator('#plib-name')
    await name.fill('Phone review')
    await shots('3-form')
    await name.press('Enter')
    await expect(rows).toHaveCount(1)
    await shots('4-one')

    // 3. Sixty more, and a very long one.
    const long = Array.from(
      { length: 1500 },
      (_, i) => `${i + 1}. Look at part ${i + 1} again, slowly, and write down what to change.`
    ).join('\n')
    await page.evaluate(
      async ({ topics, jobs, long }) => {
        for (const j of jobs)
          for (const t of topics)
            await window.cove.promptLibrarySave({
              name: `${j} ${t}`,
              text: `${j} ${t}.\n\nStart with [what matters most], then go through the rest in order.\nSay what you changed and why.`
            })
        await window.cove.promptLibrarySave({ name: 'Very long checklist', text: long })
      },
      { topics: TOPICS, jobs: JOBS, long }
    )
    await expect(rows).toHaveCount(62)
    await shots('5-many')
    await search.fill('phone')
    await search.press('ArrowDown')
    await shots('6-search')

    // 4. The very long one: how long the insert takes, and that it is whole.
    await search.fill('Very long')
    await expect(rows).toHaveCount(1)
    await shots('7-long')
    const t0 = Date.now()
    await search.press('Enter')
    await expect(box).toHaveValue(long, { timeout: 20_000 })
    report.push(`insert ${long.length} characters: ${Date.now() - t0} ms`)
    await shots('8-long-in-box')
    await box.fill('')

    // 5. A prompt after words already typed, its blank selected.
    await box.fill('For the new site:')
    await menu('prompts')
    await expect(panel.locator('.plib-keep')).toBeVisible()
    await shots('9-over-typed-words')
    await search.fill('Phone review')
    await search.press('Enter')
    await expect(box).toHaveValue(/^For the new site:\n\nReview the \[page\]/)
    await expect
      .poll(() =>
        box.evaluate((el: HTMLTextAreaElement) =>
          el.value.slice(el.selectionStart, el.selectionEnd)
        )
      )
      .toBe('[page]')
    await shots('10-inserted')

    // 6. ⌘K.
    await menu('command-palette')
    const palette = page.locator('.cmdk-input')
    await palette.fill('phone review')
    await expect(page.locator('[data-section="Prompts"]')).toBeVisible()
    await shots('11-palette')
    await palette.press('Escape')
    await expect(page.locator('.cmdk-panel')).toHaveCount(0)

    // 7. What a character costs with a full library: the box's own work, one per frame.
    await box.fill('')
    const cost = await box.evaluate(async (el: HTMLTextAreaElement) => {
      el.focus()
      const ms: number[] = []
      for (let i = 0; i < 120; i++) {
        const t = performance.now()
        document.execCommand('insertText', false, 'abcdefg '[i % 8])
        ms.push(performance.now() - t)
        await new Promise((r) => requestAnimationFrame(r))
      }
      ms.sort((a, b) => a - b)
      return { median: ms[60], p95: ms[114] }
    })
    report.push(`a character: median ${cost.median.toFixed(2)} ms, p95 ${cost.p95.toFixed(2)} ms`)

    // A message the person sent, pointed at.
    const sent = page.locator('.easy-user:has(.easy-msg-keep)').filter({ visible: true }).last()
    if (await sent.count()) {
      await sent.hover()
      await shots('16-sent-message')
    } else report.push('no sent message on screen')

    // Split view with real conversations: the cursor is in the first window, the second is selected.
    const pair = await page.evaluate(() => {
      type S = {
        chats: Record<string, { id: string; title?: string }[]>
        activeWorkspaceId: string
        activeChatId: Record<string, string>
        openBeside: (ws: string, chat: string) => boolean
      }
      const st = (window as unknown as { __store: { getState: () => S } }).__store.getState()
      const ws = st.activeWorkspaceId
      const one = st.activeChatId[ws]
      const two = (st.chats[ws] ?? []).find((c) => c.id !== one)?.id ?? null
      if (two) st.openBeside(ws, two)
      return { one, two }
    })
    if (pair.two) {
      const desk = (id: string): ReturnType<Page['locator']> =>
        page.locator(`.workspace-view[data-desk="${id}"]`)
      const [one, two] = [pair.one, pair.two].map((id) => desk(id).locator('textarea.easy-input'))
      await expect(two).toBeEnabled({ timeout: 30_000 })
      await page.waitForTimeout(1500)
      await one.click()
      await one.fill('Typed in the first window')
      await desk(pair.two)
        .locator('.tile-head')
        .click({ position: { x: 200, y: 12 } })
      await expect(desk(pair.two)).toHaveClass(/tile-focused/)
      await shots('30-split-second-selected')
      await menu('prompts')
      await search.fill('Phone review')
      await shots('31-split-library')
      await search.press('Enter')
      await expect(two).toHaveValue(/^Review the \[page\]/)
      await expect(one).toHaveValue('Typed in the first window')
      await page.waitForTimeout(300)
      await shots('32-split-inserted')
      await two.fill('')
      await one.fill('')
      await page.evaluate(() =>
        (
          window as unknown as { __store: { getState: () => { closeTile: (n: number) => void } } }
        ).__store
          .getState()
          .closeTile(1)
      )
      await expect(page.locator('.workspace-view.in-tile')).toHaveCount(0)
    } else report.push('no second conversation for a split')

    // 8. The message box itself, and a narrow window.
    await box.fill('A short message')
    await shots('12-message-box')
    await size(800, 500)
    await page.waitForTimeout(800)
    await shots('13-narrow-box')
    await menu('prompts')
    await expect(search).toBeFocused()
    await shots('14-narrow')
    const fits = await panel.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
    })
    expect(fits).toBe(true)
    await search.press('Meta+e')
    await expect(panel.locator('.plib-form')).toBeVisible()
    await shots('15-narrow-form')
    await panel.getByRole('button', { name: 'Cancel' }).click()
    // Zoomed in on the smallest window: the list alone, with every action still there.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.4)
    )
    await expect(panel.locator('.plib-preview')).toBeHidden()
    await expect(panel.getByRole('button', { name: 'Delete', exact: true })).toBeInViewport()
    await expect(panel.getByRole('button', { name: /^Insert/ })).toBeInViewport()
    await expect(panel.getByRole('button', { name: /Undo delete/ })).toBeInViewport({ ratio: 1 })
    if (OUT) {
      // The window's own picture: Playwright's is cut off when the page is zoomed.
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage())
          .toPNG()
          .toString('base64')
      )
      writeFileSync(join(OUT, '17-zoomed-dark.png'), Buffer.from(png, 'base64'))
    }
  } finally {
    console.log('REPORT\n' + report.join('\n'))
    await app.close().catch(() => undefined)
  }
})
