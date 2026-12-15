import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Real data (2026-12-15, "drag and drop project into a split screen doesnt work anymore?"): on a
 * CLONE of the person's stores (COVE_PERF_DATA), in every workspace, carry project rows out of the
 * sidebar onto the window and check the second window opens with that project. Switches workspace
 * through the same IPC the switcher's menu calls. SPLITDRAG_SHOTS=<dir> saves pictures.
 * SPLITDRAG_EXPECT=0 records an old build without failing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SPLITDRAG_SHOTS
const STRICT = process.env.SPLITDRAG_EXPECT !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')
/** A project's own row in the Projects list (not a Conductor card, not a chat). */
const PROJECT_ROWS = '.sidebar .sidebar-item-wrap > .sidebar-item'

type Store = {
  getState: () => {
    split: { tiles: { ws: string; chat: string }[] } | null
    closeTile: (i: number) => void
    activeWorkspaceId: string | null
  }
}
const store = (p: Page): Promise<{ split: string[]; active: string | null }> =>
  p.evaluate(() => {
    const s = (window as unknown as { __store: Store }).__store.getState()
    return { split: (s.split?.tiles ?? []).map((t) => t.ws), active: s.activeWorkspaceId }
  })

test('real data: a project dragged out of the sidebar opens beside, in every workspace', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-splitdrag-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const page = await app.firstWindow()
  const fails: string[] = []
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const spaces = await page.evaluate(() => window.cove.spacesList())
    // Each workspace twice: on arrival, and after leaving it and coming back.
    const order = [...spaces.spaces, ...spaces.spaces]
    for (const [k, sp] of order.entries()) {
      await page.evaluate((id) => window.cove.spacesSwitch(id), sp.id)
      await page.waitForTimeout(2500)
      const st0 = await store(page)
      if (st0.split.length)
        await page.evaluate(() =>
          (window as unknown as { __store: Store }).__store.getState().closeTile(1)
        )
      const rows = await page.evaluate(
        (PROJECT_ROWS) =>
          [...document.querySelectorAll<HTMLElement>(PROJECT_ROWS)]
            .filter((e) => e.offsetParent !== null)
            .map((e) => ({
              name:
                e.querySelector('.sidebar-name, .sidebar-item-name')?.textContent ??
                e.innerText.split('\n')[0],
              ws: e.closest<HTMLElement>('[data-ws-id]')?.dataset.wsId ?? null,
              chat: e.dataset.splitChat ?? null
            })),
        PROJECT_ROWS
      )
      console.log(
        `SPLITDRAG ${sp.name} (${k < spaces.spaces.length ? 'first' : 'again'}): ${rows.length} project rows, without a chat: ${JSON.stringify(rows.filter((r) => !r.chat).map((r) => r.name))}`
      )
      // From each surface the person works on: a project's chat, a Conductor, the Chats section.
      for (const surface of ['project', 'conductor', 'chats'] as const) {
        if (surface === 'conductor') {
          const card = page
            .locator('[data-testid=sidebar-conductor-row] .sidebar-conductor-name:visible')
            .first()
          if (!(await card.count())) continue
          await card.click()
          await page.waitForTimeout(1200)
        }
        if (surface === 'chats') {
          await page.evaluate(() =>
            (
              window as unknown as {
                __store: { getState: () => { setOverlay: (o: string) => void } }
              }
            ).__store
              .getState()
              .setOverlay('chats')
          )
          await page.waitForTimeout(800)
        }
        const active = (await store(page)).active
        // Two projects that are not the one on screen.
        const items = page.locator(`${PROJECT_ROWS}:visible`)
        const n = await items.count()
        let tried = 0
        for (let i = 0; i < n && tried < 2; i++) {
          const row = items.nth(i)
          const wsOf = await row.evaluate((e) => {
            const tree = (
              window as unknown as {
                __store: {
                  getState: () => { tree: { workspaces: { id: string; name: string }[] }[] }
                }
              }
            ).__store.getState().tree
            const name = (e as HTMLElement).innerText.split('\n')[0].trim()
            return tree.flatMap((g) => g.workspaces).find((w) => w.name === name)?.id ?? null
          })
          if (!wsOf || wsOf === active) continue
          tried++
          await row.scrollIntoViewIfNeeded()
          const from = (await row.boundingBox())!
          const target = (await page.locator('.content').first().boundingBox())!
          await page.mouse.move(from.x + 40, from.y + from.height / 2)
          await page.mouse.down()
          await page.mouse.move(from.x + 70, from.y + from.height / 2, { steps: 4 })
          await page.mouse.move(target.x + target.width * 0.85, target.y + target.height / 2, {
            steps: 14
          })
          const ghost = await page.locator('.split-ghost.new').isVisible()
          await page.mouse.up()
          await page.waitForTimeout(800)
          const st = await store(page)
          const ok = st.split.includes(wsOf)
          const name = await row.evaluate((e) => (e as HTMLElement).innerText.split('\n')[0].trim())
          console.log(
            `SPLITDRAG ${sp.name} from ${surface}: drag "${name}" → preview ${ghost}, opened beside ${ok}`
          )
          if (!ok) fails.push(`${sp.name} from ${surface}: ${name}`)
          if (OUT && ok) {
            mkdirSync(OUT, { recursive: true })
            await page.screenshot({
              path: join(OUT, `${k}-${sp.name}-${name}.png`.replace(/[^\w.-]+/g, '_'))
            })
          }
          if (st.split.length)
            await page.evaluate((n) => {
              const s = (window as unknown as { __store: Store }).__store.getState()
              for (let i = n - 1; i > 0; i--) s.closeTile(i)
            }, st.split.length)
          await page.waitForTimeout(300)
        }
      }
    }
    if (STRICT) expect(fails).toEqual([])
  } finally {
    await app.close().catch(() => {})
    rmSync(tmp, { recursive: true, force: true })
  }
})
