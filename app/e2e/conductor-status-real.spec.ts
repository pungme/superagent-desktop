import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { expectConductorStyled } from './styled'

/**
 * The Conductor header's one Mac status on a COPY of the user's real stores (COVE_PERF_DATA = a
 * folder holding copies of cove.db and transcripts.sqlite; each run clones them again, so the copy
 * is never changed either). Two runs: calm (load 4 on 18 cores) and busy (load 40, one agent held
 * as queued). STATUS_SHOTS=<folder> saves light and dark at normal and narrow width, and the open
 * popover; STATUS_TAG names them (before / after); STATUS_BEFORE=1 only takes the pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.STATUS_SHOTS
const TAG = process.env.STATUS_TAG ?? 'after'
const BEFORE = process.env.STATUS_BEFORE === '1'
const PROJECT = process.env.STATUS_PROJECT ?? 'superagent'

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

const sql = (db: string, q: string): string =>
  execFileSync('/usr/bin/sqlite3', [db, q], { encoding: 'utf8' }).trim()

for (const mode of ['calm', 'busy'] as const) {
  test(`real data: the Conductor's Mac status, ${mode}`, async () => {
    test.setTimeout(240_000)
    const dir = mkdtempSync(join(tmpdir(), 'cove-status-'))
    const data = join(dir, 'data')
    mkdirSync(data)
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('/bin/cp', ['-c', join(DATA!, f), join(data, f)])
    const loadFile = join(dir, 'load')
    writeFileSync(loadFile, mode === 'busy' ? '40 18' : '4 18')
    let held = ''
    if (mode === 'busy') {
      // The project's most recent open agent, held as if spawned while the Mac was busy.
      const db = join(data, 'cove.db')
      held = sql(
        db,
        `SELECT c.id FROM chats c JOIN workspaces w ON c.conductorParentId = w.conductorChatId
         WHERE w.name = '${PROJECT}' AND c.conductorClosedAt IS NULL ORDER BY c.updatedAt DESC LIMIT 1`
      )
      sql(
        db,
        `INSERT OR REPLACE INTO kv (key, value) VALUES ('conductor.held:${held}', '{"task":"(shots)","since":${Date.now()}}')`
      )
    }
    writeFileSync(join(dir, 'claude'), FAKE)
    chmodSync(join(dir, 'claude'), 0o755)
    const app = await electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(dir, 'claude'),
        COVE_E2E_LOAD: loadFile,
        NODE_ENV: 'production'
      }
    })
    try {
      const page: Page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      const size = (w: number, h: number): Promise<void> =>
        app.evaluate(
          ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
          [w, h]
        )
      await size(1440, 900)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows.first()).toBeVisible({ timeout: 30_000 })
      await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
      const panel = page.locator('[data-testid=conductor-panel]:visible')
      await expect(panel).toHaveCount(1, { timeout: 30_000 })
      await page.waitForTimeout(2500)
      await expectConductorStyled(page, `Conductor view, ${mode}`)

      const theme = (dark: boolean): Promise<void> =>
        page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
      const shoot = async (name: string): Promise<void> => {
        if (!OUT) return
        mkdirSync(OUT, { recursive: true })
        for (const dark of [false, true]) {
          await theme(dark)
          await page.waitForTimeout(350)
          await page.screenshot({
            path: join(OUT, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`)
          })
        }
        await theme(false)
      }
      /** The header row's height and where the search field and first card sit. */
      const geometry = (): Promise<number[]> =>
        page.evaluate(() => {
          const y = (sel: string): number => {
            const el = [...document.querySelectorAll<HTMLElement>(sel)].find(
              (e) => e.offsetParent !== null
            )
            return el ? Math.round(el.getBoundingClientRect().top) : -1
          }
          return [y('.cd-listhead'), y('.cd-search'), y('.cd-tree')]
        })

      for (const [label, w] of [
        ['normal', 1440],
        ['narrow', 980]
      ] as const) {
        await size(w, 900)
        await page.waitForTimeout(800)
        const status = panel.getByTestId('conductor-mac-busy')
        if (!BEFORE) {
          await expect(status).toHaveCount(1)
          // What shows: the whole line, or its short form when the header is narrow.
          const text = (await status.innerText()).trim()
          if (mode === 'busy')
            expect([
              'Mac busy · 1 queued',
              'Busy · 1 queued',
              'Mac busy · 1 build waiting',
              'Busy · 1 waiting',
              'Busy'
            ]).toContain(text)
          else expect(text).toBe('')
          console.log(`STATUS ${TAG} ${mode} ${label} text: ${text}`)
          expect(await panel.getByTestId('folders-line').count()).toBe(0)
          expect(await panel.getByTestId('mac-load').count()).toBe(0)
        }
        console.log(`STATUS ${TAG} ${mode} ${label}`, JSON.stringify(await geometry()))
        await shoot(`${mode}-${label}`)
        if (!BEFORE) {
          await status.hover()
          const pop = page.getByTestId('mac-status-pop')
          await expect(pop).toBeVisible()
          await expect(pop).toContainText(mode === 'busy' ? 'This Mac is busy' : 'This Mac')
          if (mode === 'busy') await expect(pop).toContainText('Waiting to start')
          const box = (await pop.boundingBox())!
          expect(box.x).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width).toBeLessThanOrEqual(w)
          await shoot(`${mode}-${label}-popover`)
          await page.mouse.move(5, 5)
          await expect(pop).toHaveCount(0)
        }
      }
    } finally {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
}
