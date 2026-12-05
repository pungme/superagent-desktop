import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data, real Claude: /compact typed into a Conductor's box compacts its conversation, one quiet
 * line says so with the context size, /clear and /help are answered without the model, and a note
 * saved with conductor_remember still reaches Main afterwards.
 *
 *   COVE_PERF_DATA=<data_copy folder> CLAUDE_LIVE=1 COMPACT_SHOTS=<dir> npx playwright test e2e/conductor-compact-real.spec.ts
 *
 * The folder is cloned (`cp -c`) per run and never written; Main is a fresh one in a scratch project
 * so no real Conductor's own session is touched.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.COMPACT_SHOTS
test.skip(!DATA || process.env.CLAUDE_LIVE !== '1', 'set COVE_PERF_DATA and CLAUDE_LIVE=1')

const FACT = 'PELICAN-7319'

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator('[data-conductor-main] textarea.easy-input:visible').first()
  await input.fill(text)
  await input.press('Enter')
}
async function idle(page: Page, ms = 240_000): Promise<void> {
  // The stop button is only there while a turn runs.
  await page.waitForTimeout(1500)
  await expect(page.locator('[data-conductor-main] .easy-stop:visible, [data-conductor-main] [data-testid="stop-button"]:visible')).toHaveCount(0, { timeout: ms })
}
const chatText = (page: Page): Promise<string> =>
  page.locator('[data-conductor-main] .easy-scroll:visible').first().innerText()

test('real data: /compact compacts the Conductor for real and it still knows its notes', async () => {
  test.setTimeout(900_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-compact-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-compact-proj-'))
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, COVE_E2E_QUIET: '1', NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(() => window.cove.kvSet('cove.provider', 'claude'))
    const ws = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      await window.cove.conductorEnable(w.id, [])
      return w.id
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: 'e2e-project' }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid="conductor-main-here"]:visible').first()).toBeVisible({ timeout: 30_000 })
    const theme = async (dark: boolean): Promise<void> => {
      // The sidebar sits on the window's native material: it follows nativeTheme, not the page.
      await app.evaluate(({ nativeTheme }, d) => {
        nativeTheme.themeSource = d ? 'dark' : 'light'
      }, dark)
      await page.evaluate((d) => {
        document.documentElement.dataset.theme = d ? 'dark' : 'light'
      }, dark)
    }
    const shot = async (name: string): Promise<void> => {
      if (!OUT) return
      for (const dark of [false, true]) {
        await theme(dark)
        // The sidebar is see-through (vibrancy): give it the backdrop the window has.
        const style = await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
        })
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
        await style.evaluate((el) => el.remove())
      }
      await theme(false)
    }

    // Some real conversation, so there is something to compact, and a saved note.
    await say(page, `Save this with conductor_remember (kind "fact", key "launch-codename"): the launch codename is ${FACT}. Then answer only "saved".`)
    await idle(page)
    await say(page, 'Name three things you would check before telling me a release is ready. Two lines.')
    await idle(page)
    await say(page, 'And what would you never do without asking me first? Two lines.')
    await idle(page)
    const mem = () => page.evaluate(async (id) => JSON.stringify(await (window.cove as unknown as { conductorMemory?: (w: string) => Promise<unknown> }).conductorMemory?.(id) ?? null), ws)
    await shot('before-compact')

    // /clear and /help: answered at once, never sent to the model.
    const before = await chatText(page)
    await say(page, '/help')
    await expect(page.locator('[data-conductor-main] .easy-scroll:visible').first()).toContainText('/compact [instructions]', { timeout: 5000 })
    await say(page, '/clear')
    await expect(page.locator('[data-conductor-main] .easy-scroll:visible').first()).toContainText('/clear is not available', { timeout: 5000 })
    await page.waitForTimeout(3000)
    expect(await page.locator('[data-conductor-main] .easy-stop:visible').count()).toBe(0)
    await shot('help-clear')

    // /compact: the real one.
    await say(page, '/compact')
    await expect(page.locator('[data-conductor-main] .easy-scroll:visible').first()).toContainText('Compacted: kept notes, open promises and the agent list', { timeout: 300_000 })
    await idle(page)
    const after = await chatText(page)
    const line = after.split('\n').find((l) => l.startsWith('Compacted:')) ?? ''
    console.log('COMPACT_LINE', line)
    expect(after).not.toMatch(/built-in command|type it yourself/i)
    await shot('after-compact')

    // The next answer still has the saved note.
    const seen = (await chatText(page)).split(FACT).length
    await say(page, 'What is the launch codename? Answer with the codename only.')
    await expect.poll(async () => (await chatText(page)).split(FACT).length, { timeout: 240_000 }).toBeGreaterThan(seen)
    await idle(page)
    console.log('MEMORY', await mem())
    await shot('answer-after-compact')
    void before
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
