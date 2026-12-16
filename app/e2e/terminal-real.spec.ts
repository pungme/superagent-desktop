import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync } from 'fs'

/**
 * The Terminal pane on a COPY of the real stores (COVE_PERF_DATA, cloned with cp -c): the toolbar
 * button, a real login shell in the chat's folder, colours, tabs, the shell staying alive across
 * a chat switch, paste, the environment without the app's variables, the shell ending, and
 * light / dark pictures (TERM_SHOTS=<folder>). Read-only for the real data; no agent is started.
 * Input goes to the page through Playwright (the page's own events), never to the Mac.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TERM_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

const text = (page: Page): Promise<string> =>
  page.locator('.term-host:visible .xterm-rows').first().innerText()

async function run(page: Page, cmd: string, expectIn: string | RegExp): Promise<string> {
  await page.locator('.term-host:visible .xterm-helper-textarea').first().focus()
  await page.keyboard.type(cmd)
  await page.keyboard.press('Enter')
  await expect.poll(() => text(page), { timeout: 20_000 }).toMatch(expectIn)
  return text(page)
}

test('real data: a terminal beside the chat', async () => {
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
    await page.waitForSelector('.tile-term-btn', { timeout: 60_000, state: 'attached' })
    await page.waitForTimeout(1500)
    const theme = (d: boolean): Promise<void> =>
      page.evaluate(
        (dark) => document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light'),
        d
      )
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }

    // The button opens it; a shell starts in the chat's folder.
    await page.locator('.tile-term-btn:visible').first().click()
    await expect(page.getByTestId('terminal-pane')).toBeVisible()
    await page.waitForSelector('.term-host .xterm-rows')
    const out = await run(
      page,
      "echo ready-$((6*7)) pid-$$ && pwd && echo shell=$SHELL && env | grep -c '^COVE_' ; printf '\\033[31mred \\033[32mgreen \\033[34mblue \\033[33myellow\\033[0m\\n'",
      /ready-42 pid-\d+/
    )
    const pid1 = /pid-(\d+)/.exec(out)![1]
    expect(out).toMatch(/shell=\/.*(zsh|bash|fish|sh)/)
    expect(out).toMatch(/\n0\n/) // none of the app's COVE_* variables reach the shell
    console.log('DESK first', await page.getByTestId('terminal-pane').getAttribute('data-desk'))
    // Computer use works in Superagent's window except in refused regions: the pane is one, and the
    // keyboard focus inside the shell counts as being in a refused region (shared/self-guard.ts).
    const guard = await page.evaluate(() => {
      const r = (
        window as unknown as {
          __agentGuard: () => {
            regions: { x: number; y: number; w: number; h: number }[]
            focusIn: boolean
            composer: boolean
            editable: boolean
          }
        }
      ).__agentGuard()
      const b = document.querySelector('[data-testid=terminal-pane]')!.getBoundingClientRect()
      const covers = r.regions.some(
        (g) =>
          g.x <= b.left + 1 &&
          g.y <= b.top + 1 &&
          g.x + g.w >= b.right - 1 &&
          g.y + g.h >= b.bottom - 1
      )
      return { covers, focusIn: r.focusIn, composer: r.composer, editable: r.editable }
    })
    expect(guard).toEqual({ covers: true, focusIn: true, composer: false, editable: false })
    await shoot('terminal-1-shell')

    // A second tab, its own shell.
    await page.getByLabel('New terminal tab').click()
    await expect(page.locator('.term-tab')).toHaveCount(2)
    const out2 = await run(page, 'echo second-$$', /second-\d+/)
    expect(/second-(\d+)/.exec(out2)![1]).not.toBe(pid1)

    // Paste goes in as typed text; Return runs it.
    await page.evaluate(() => {
      const ta = document.querySelector<HTMLTextAreaElement>(
        '.term-host:not([style*="none"]) .xterm-helper-textarea'
      )!
      const dt = new DataTransfer()
      dt.setData('text/plain', 'echo pasted-ok')
      ta.focus()
      ta.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      )
    })
    await page.keyboard.press('Enter')
    await expect.poll(() => text(page)).toMatch(/\npasted-ok/)

    // The pane follows the window's size.
    const width = (): Promise<number> =>
      page.evaluate(
        () => document.querySelector('.term-host:not([style*="none"]) .xterm-screen')!.clientWidth
      )
    const w0 = await width()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 800))
    await page.waitForTimeout(800)
    expect(await width()).toBeLessThan(w0)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.waitForTimeout(600)

    // The shells outlive the pane and the chat on screen.
    await page.locator('.term-tab').first().click()
    await page.waitForTimeout(300)
    await page.getByTitle(/Hide the terminal/).click()
    await expect(page.getByTestId('terminal-pane')).toHaveCount(0)
    const rows = page.getByTestId('recent-row')
    expect(await rows.count()).toBeGreaterThan(1)
    // The chat on screen is the highlighted row; leave for another one and come back by name.
    const mine = page.locator('[data-testid=recent-row].on, .activity-row.on').first()
    const mineText = ((await mine.textContent()) ?? '').slice(0, 14)
    const other = rows.filter({ hasNotText: mineText }).first()
    await other.evaluate((e: HTMLElement) => e.click())
    await page.waitForTimeout(1200)
    await rows
      .filter({ hasText: mineText })
      .first()
      .evaluate((e: HTMLElement) => e.click())
    await page.waitForTimeout(1200)
    await page.locator('.tile-term-btn:visible').first().click()
    await expect(page.getByTestId('terminal-pane')).toBeVisible()
    console.log(
      'DESK back',
      await page.getByTestId('terminal-pane').getAttribute('data-desk'),
      mineText
    )
    await expect(page.locator('.term-tab')).toHaveCount(2)
    await page.locator('.term-tab').first().click()
    const again = await run(page, 'echo again-$$', /again-\d+/)
    expect(/again-(\d+)/.exec(again)![1]).toBe(pid1) // the same shell, history and all
    expect(again).toContain('ready-42') // the earlier output was kept
    await shoot('terminal-2-tabs')

    // A shell that ends says so, and Return starts a new one.
    await page.locator('.term-tab').nth(1).click()
    await run(page, 'exit', /Process ended/)
    await page.keyboard.press('Enter')
    await expect.poll(() => page.locator('.term-tab').count()).toBe(2)
    await run(page, 'echo reborn-$$', /reborn-\d+/)
    await shoot('terminal-3-restarted')

    // Closing the last tab closes the pane.
    for (let i = 0; i < 2; i++) await page.locator('.term-tab-x').first().click({ force: true })
    await expect(page.getByTestId('terminal-pane')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
