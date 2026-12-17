import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Every Settings page on a COPY of the person's real stores (COVE_PERF_DATA, cloned per run),
 * tall, light and dark, wide and narrow; plus a list of every option's words per page.
 * SETall_SHOTS=<folder>, SETALL_TAG (before / after), COVE_APP_OUT for an older build inside app/.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SETALL_SHOTS
const TAG = process.env.SETALL_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const SECTIONS = [
  'general',
  'agents',
  'statistics',
  'conductor',
  'skills',
  'connections',
  'logins',
  'phone',
  'keyboard',
  'advanced',
  'about'
]

test.skip(!OUT || !DATA, 'set SETALL_SHOTS and COVE_PERF_DATA')

async function shoot(page: Page, name: string): Promise<void> {
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      window.cove.setTheme?.(d ? 'dark' : 'light')
    }, dark)
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
  }
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light')
    window.cove.setTheme?.('light')
  })
}

test('every Settings page, real data', async () => {
  test.setTimeout(600_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-setall-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
      w.webContents.setZoomFactor(1)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(1500)
    const words: Record<string, unknown> = {}
    for (const [label, width] of [
      ['wide', 1440],
      ['narrow', 760]
    ] as const) {
      await page.setViewportSize({ width, height: 2600 }).catch(() => {})
      for (const id of SECTIONS) {
        if (!(await page.locator('.settings-page').count()))
          await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
        await page
          .locator('.settings-nav-item', { hasText: new RegExp(`^${id}$`, 'i') })
          .first()
          .click()
        await page.waitForTimeout(
          id === 'agents' || id === 'advanced' || id === 'connections' ? 3500 : 1800
        )
        if (id === 'connections') await page.waitForTimeout(6500)
        if (id === 'agents') {
          // The agent check may take long on a real Mac; the page must not sit on "Checking…" past 15 s.
          const t0 = Date.now()
          await page
            .waitForFunction(() => !document.body.innerText.includes('Checking…'), null, {
              timeout: 20_000
            })
            .catch(() => {})
          console.log('agents: "Checking…" gone after', Date.now() - t0, 'ms (+3.5 s)')
          await page.waitForTimeout(500)
        }
        await shoot(page, `${id}-${label}`)
        if (label === 'wide')
          words[id] = await page.evaluate(() => ({
            groups: [...document.querySelectorAll('.settings-content .settings-group-label')].map(
              (e) => e.textContent
            ),
            rows: [...document.querySelectorAll('.settings-content .settings-row')].map((r) => ({
              title: r.querySelector('strong')?.textContent,
              desc: r.querySelector('.settings-label span')?.textContent,
              control: [...r.querySelectorAll('input,select,button')].length
            })),
            text: (document.querySelector('.settings-content') as HTMLElement)?.innerText
          }))
      }
    }
    writeFileSync(join(OUT!, `${TAG}-words.json`), JSON.stringify(words, null, 2))
    expect(Object.keys(words).length).toBe(SECTIONS.length)
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
