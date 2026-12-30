import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * How long Today takes on a COPY of the real stores (COVE_PERF_DATA): opening it until its agent
 * rows and to-dos are painted, "Show all" until every to-do is, and one "an agent finished" event
 * with all of them on screen. Every project points at an empty temp folder; claude is a stand-in.
 * TODAY_SPEED=1 to run; COVE_APP_OUT runs another build.
 */
const DATA = process.env.COVE_PERF_DATA
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!DATA || !process.env.TODAY_SPEED, 'set COVE_PERF_DATA and TODAY_SPEED')

test('real data: how long Today takes', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-today-speed-'))
  const [data, home, projects] = ['data', 'home', 'p'].map((d) => join(tmp, d))
  for (const d of [data, join(home, '.claude'), projects]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(data, 'cove.db'),
    `update workspaces set path='${projects}';
     update chats set provider='claude', cwd=case when cwd is null then null else '${projects}' end;`
  ])
  const fake = join(tmp, 'claude')
  writeFileSync(fake, `#!${process.execPath}\nprocess.exit(0)\n`)
  chmodSync(fake, 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(8000)

    const runs: { open: number; all: number; idle: number; rows: number }[] = []
    for (let i = 0; i < 6; i++) {
      runs.push(
        await page.evaluate(async () => {
          const paint = (): Promise<unknown> =>
            new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
          const until = async (ok: () => boolean): Promise<void> => {
            while (!ok()) await new Promise((r) => requestAnimationFrame(r))
          }
          const rows = (s: string): number => document.querySelectorAll(s).length
          const press = (s: string, text: string): void =>
            [...document.querySelectorAll<HTMLElement>(s)]
              .find((e) => e.textContent?.includes(text))!
              .click()

          let t = performance.now()
          press('.sidebar-dash-row', 'Today')
          await until(() => rows('.today-td') > 0 && rows('[data-testid="today-agent"]') > 0)
          await paint()
          const open = performance.now() - t

          const more = [...document.querySelectorAll('.today-col[aria-label="To-do"] .today-more')]
            .map((e) => e.textContent ?? '')
            .find((x) => x.startsWith('Show all'))!
          const total = Number(more.replace(/\D/g, ''))
          t = performance.now()
          press('.today-col[aria-label="To-do"] .today-more', 'Show all')
          await until(() => rows('.today-td') >= total)
          await paint()
          const all = performance.now() - t

          // What an agent finishing costs with every row listening.
          await new Promise((r) => setTimeout(r, 500))
          t = performance.now()
          for (let n = 0; n < 20; n++)
            window.dispatchEvent(
              new CustomEvent('cove:workspace-idle', { detail: { workspaceId: 'none' } })
            )
          const idle = (performance.now() - t) / 20
          return { open, all, idle, rows: total }
        })
      )
      // Away and back: Today mounts afresh.
      await page.locator('.sidebar-dash-row', { hasText: 'Routines' }).click()
      await page.waitForTimeout(2500)
    }
    // The first run also loads code and reads icons: left out.
    const warm = runs.slice(1)
    const median = (k: 'open' | 'all' | 'idle'): number => {
      const v = warm.map((r) => r[k]).sort((a, b) => a - b)
      return Math.round(v[Math.floor(v.length / 2)] * 100) / 100
    }
    console.log(
      'SPEED',
      JSON.stringify({
        todos: warm[0].rows,
        first: { open: Math.round(runs[0].open), all: Math.round(runs[0].all) },
        median: { open: median('open'), showAll: median('all'), idleEvent: median('idle') }
      })
    )
    expect(warm.length).toBe(5)
  } finally {
    await app.close()
  }
})
