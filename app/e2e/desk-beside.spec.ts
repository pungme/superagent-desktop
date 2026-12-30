import { test, expect, _electron as electron, type Page, type Locator } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The desk's tabs (Files, Todo, Terminal, Browser) show one pane at a time; ⌥-click, or "Open
 * beside" on a tab's right-click, opens one more NEXT to it ("or no its more like its add more to
 * the split view?", 2026-12-21). A plain click never stacks. The one beside is lit with an outline,
 * closes with ⌥-click again, becomes the tab when the tab closes, and is remembered per chat.
 * DESK_BESIDE_SHOTS=<folder> saves light and dark pictures.
 */
const OUT = process.env.DESK_BESIDE_SHOTS
type Tab = 'files' | 'board' | 'term' | 'browser'

const bar = (page: Page): Locator => page.locator('.desk-tabs:visible').first()
const btn = (page: Page, t: Tab): Locator => bar(page).locator(`[data-tab="${t}"]`)
const lit = (page: Page): Promise<string[]> =>
  bar(page)
    .locator('[data-tab].on')
    .evaluateAll((els) =>
      els.map((e) => `${e.getAttribute('data-tab')}${e.classList.contains('beside') ? '+' : ''}`)
    )
/** What each visible desk card holds: the tab's card first, then the one beside (if any). */
const cards = (
  page: Page
): Promise<{ main: string | null; beside: string | null; tree: boolean }> =>
  page.evaluate(() => {
    const vis = (el: Element): boolean => (el as HTMLElement).getBoundingClientRect().width > 0
    const kind = (el: Element | undefined): string | null =>
      !el
        ? null
        : el.querySelector('[data-testid="terminal-pane"]')
          ? 'term'
          : el.querySelector('.board-head')
            ? 'board'
            : el.querySelector('.file-viewer')
              ? 'files'
              : el.querySelector('.cbt-strip, [data-testid="browser-toolbar"]')
                ? 'browser'
                : 'other'
    const main = [...document.querySelectorAll('.desk-card:not(.desk-card-beside)')].find(vis)
    const beside = [...document.querySelectorAll('.desk-card-beside')].find(vis)
    return {
      main: kind(main),
      beside: kind(beside),
      tree: [...document.querySelectorAll('.files-side')].some(vis)
    }
  })

test('⌥-click and "Open beside" open a second pane next to the tab', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-beside-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-beside-proj-'))
  writeFileSync(join(proj, 'README.md'), '# beside\n')
  const app = await electron.launch({
    args: ['--use-mock-keychain', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      NODE_ENV: 'production',
      COVE_E2E_QUIET: '1'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      // A new install starts with an empty strip.
      localStorage.setItem(
        'cove.stripApps.v1',
        JSON.stringify({ builtins: ['files', 'board', 'term', 'browser'], removed: [] })
      )
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const a = await window.cove.chatCreate(wsId)
      await window.cove.chatUpdate(a, { title: 'Beside chat A' })
      const b = await window.cove.chatCreate(wsId)
      await window.cove.chatUpdate(b, { title: 'Beside chat B' })
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await page.locator('.sidebar').getByText('Beside chat A').first().click()
    await expect(btn(page, 'term')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => lit(page)).toEqual([])

    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    // Plain clicks stay tabs: one at a time.
    await btn(page, 'term').click()
    await btn(page, 'browser').click()
    await expect.poll(() => lit(page)).toEqual(['browser'])
    expect(await cards(page)).toEqual({ main: 'browser', beside: null, tree: false })
    // The open tab is the only button with a box, and says so to a screen reader (the look itself:
    // desk-tabs-look-real.spec.ts).
    const boxed = (): Promise<string[]> =>
      bar(page)
        .locator('[data-tab]:not(:hover)')
        .evaluateAll((els) =>
          els
            .filter((e) => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)')
            .map((e) => `${e.getAttribute('aria-label')} ${e.getAttribute('aria-pressed')}`)
        )
    await btn(page, 'term').hover()
    await expect.poll(boxed).toEqual(['Browser true'])

    // ⌥-click Terminal: the terminal opens beside the page, lit with an outline.
    await btn(page, 'term').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['term+', 'browser'])
    await expect.poll(() => cards(page)).toEqual({ main: 'browser', beside: 'term', tree: false })
    await shoot('1-terminal-beside-browser')

    // ⌥-click Todo: it replaces the terminal beside.
    await btn(page, 'board').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['board+', 'browser'])
    await expect.poll(() => cards(page)).toEqual({ main: 'browser', beside: 'board', tree: false })
    await shoot('2-todo-beside-browser')

    // Remembered per chat: B has nothing, A comes back with both.
    await page.locator('.sidebar').getByText('Beside chat B').first().click()
    await expect(page.locator('.workspace-toolbar:visible .workspace-chat')).toContainText('Beside chat B')
    await expect.poll(() => lit(page)).toEqual([])
    await page.locator('.sidebar').getByText('Beside chat A').first().click()
    await expect(page.locator('.workspace-toolbar:visible .workspace-chat')).toContainText('Beside chat A')
    await expect.poll(() => lit(page)).toEqual(['board+', 'browser'])

    // ⌥-click on the one beside closes it.
    await btn(page, 'board').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['browser'])
    await expect.poll(() => cards(page)).toEqual({ main: 'browser', beside: null, tree: false })

    // A plain click never stacks: with a pane beside, it switches to that one tab alone.
    await btn(page, 'term').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['term+', 'browser'])
    await btn(page, 'board').click()
    await expect.poll(() => lit(page)).toEqual(['board'])
    await expect.poll(() => cards(page)).toEqual({ main: 'board', beside: null, tree: false })
    // ...and a plain click on the one beside makes it the tab, alone.
    await btn(page, 'browser').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['board', 'browser+'])
    await btn(page, 'browser').click()
    await expect.poll(() => lit(page)).toEqual(['browser'])

    // Closing the tab leaves the one beside as the tab.
    await btn(page, 'term').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['term+', 'browser'])
    await btn(page, 'browser').click()
    await expect.poll(() => lit(page)).toEqual(['term'])
    await expect.poll(() => cards(page)).toEqual({ main: 'term', beside: null, tree: false })

    // Right-click → Open beside: the file tree beside the terminal.
    await btn(page, 'files').click({ button: 'right' })
    await page.getByTestId('ctx-menu').getByText('Open beside').click()
    await expect.poll(() => lit(page)).toEqual(['files+', 'term'])
    await expect.poll(() => cards(page)).toMatchObject({ main: 'term', tree: true })
    await shoot('3-files-beside-terminal')
    // Right-click on it again offers to close it there.
    await btn(page, 'files').click({ button: 'right' })
    await page.getByTestId('ctx-menu').getByText('Close Files beside').click()
    await expect.poll(() => lit(page)).toEqual(['term'])

    // With nothing on the desk, ⌥-click is a plain pick.
    await btn(page, 'term').click()
    await expect.poll(() => lit(page)).toEqual([])
    await btn(page, 'board').click({ modifiers: ['Alt'] })
    await expect.poll(() => lit(page)).toEqual(['board'])
    await expect.poll(() => cards(page)).toEqual({ main: 'board', beside: null, tree: false })
  } finally {
    await app.close()
    for (const dir of [data, proj]) rmSync(dir, { recursive: true, force: true })
  }
})
