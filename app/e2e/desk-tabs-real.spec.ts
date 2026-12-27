import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'

/**
 * Files, Todo, Terminal and Browser behave like tabs (lib/desk-tabs.ts), on a COPY of the real
 * stores (COVE_PERF_DATA): a click on one shows it and closes the others, every order, also through
 * the menu's ⌃` (terminal), and exactly one button is lit at a time. "this should be like tabs where
 * when i select it switch between them" (2026-12-21). Light / dark pictures: DESKTABS_SHOTS=<dir>.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.DESKTABS_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

const bar = '.workspace-toolbar:visible'
const btn = {
  files: `${bar} .tile-files-btn`,
  board: `${bar} .tile-todo-btn`,
  term: `${bar} .tile-term-btn`,
  browser: `${bar} button.toolbar-btn:has(.toolbar-label:text-is("Browser"))`
} as const
type Tab = keyof typeof btn

async function lit(page: Page): Promise<Tab[]> {
  const out: Tab[] = []
  for (const t of Object.keys(btn) as Tab[]) {
    const cls = (await page.locator(btn[t]).first().getAttribute('class')) ?? ''
    if (/\bon\b/.test(cls)) out.push(t)
  }
  return out
}

async function shows(page: Page): Promise<Tab[]> {
  const vis = async (sel: string): Promise<boolean> =>
    (await page.locator(sel).filter({ visible: true }).count()) > 0
  const out: Tab[] = []
  if (await vis('.files-side')) out.push('files')
  if (await vis('.board-head')) out.push('board')
  if (await vis('[data-testid="terminal-pane"]')) out.push('term')
  if (await vis('.cbt-strip')) out.push('browser')
  return out
}

test('real data: Files, Todo, Terminal and Browser switch like tabs', async () => {
  test.setTimeout(240_000)
  const app = await electron.launch({
    args: ['--use-mock-keychain', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: DATA!, NODE_ENV: 'production', COVE_E2E_QUIET: '1' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector(btn.term, { timeout: 60_000 })
    await page.waitForTimeout(1500)
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }

    // Start from nothing open: close whatever this chat had up.
    for (const t of await lit(page)) await page.locator(btn[t]).first().click()
    await expect.poll(() => lit(page)).toEqual([])

    // Every order: each click shows that tab alone and lights only its button.
    const order: Tab[] = ['files', 'board', 'term', 'browser', 'files', 'term', 'board', 'browser', 'board', 'files', 'browser', 'term']
    for (const t of order) {
      await page.locator(btn[t]).first().click()
      await expect.poll(() => lit(page), { message: `after ${t}: lit` }).toEqual([t])
      await expect.poll(() => shows(page), { message: `after ${t}: on screen` }).toEqual([t])
    }
    await shoot('terminal')

    // A click on the tab showing closes it: nothing lit, nothing shown.
    await page.locator(btn.term).first().click()
    await expect.poll(() => lit(page)).toEqual([])

    // The menu's View → Toggle Terminal (⌃`) switches the same way.
    await page.locator(btn.browser).first().click()
    await expect.poll(() => lit(page)).toEqual(['browser'])
    await shoot('browser')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:menu-toggle-terminal')))
    await expect.poll(() => lit(page)).toEqual(['term'])
    await expect.poll(() => shows(page)).toEqual(['term'])

    await page.locator(btn.board).first().click()
    await expect.poll(() => shows(page)).toEqual(['board'])
    await shoot('todo')
    await page.locator(btn.files).first().click()
    await expect.poll(() => shows(page)).toEqual(['files'])
    await shoot('files')

    // Remembered per chat after a reload: still one tab.
    await page.reload()
    await page.waitForSelector(btn.term, { timeout: 60_000 })
    await page.waitForTimeout(1500)
    expect(await lit(page)).toEqual(['files'])
  } finally {
    await app.close()
  }
})
