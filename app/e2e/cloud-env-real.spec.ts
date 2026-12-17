import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data: Settings → Cloud on a copy of the person's projects.
 * COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite (cloned per run, `cp -c`).
 * CLOUD_SHOTS=<folder> keeps the pictures (light and dark). The servers are made up and a stand-in
 * ssh (COVE_E2E_SSH_BIN) answers for them: nothing here leaves this Mac.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CLOUD_SHOTS
test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE_SSH = `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
shift
host="$1"
case "$host" in
  *hetzner*) echo SA-OK; echo SA-TMUX; echo SA-AGENT; exit 0 ;;
  *staging*) echo SA-OK; echo SA-AGENT; exit 0 ;;
  *) echo "ssh: connect to host $host port 22: Connection refused" >&2; exit 255 ;;
esac
`

function quietEntry(): string {
  const out = join(__dirname, '..', 'out')
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test('real data: Settings → Cloud, light and dark', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-cloud-fake-'))
  writeFileSync(join(fake, 'ssh'), FAKE_SSH)
  chmodSync(join(fake, 'ssh'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-cloud-real-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_SSH_BIN: join(fake, 'ssh'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(1500)
    const theme = async (dark: boolean): Promise<void> => {
      await app.evaluate(({ nativeTheme }, d) => {
        nativeTheme.themeSource = d ? 'dark' : 'light'
      }, dark)
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
      await page.waitForTimeout(400)
    }
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      for (const d of [false, true]) {
        await theme(d)
        await page.screenshot({ path: join(OUT, `${name}-${d ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }

    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Cloud")')
    await expect(page.getByTestId('cloudenv-empty')).toBeVisible()
    await shoot('cloud-empty')

    // Bad input is refused in words, in place.
    await page.getByTestId('cloudenv-add').click()
    await page.getByTestId('cloudenv-form').locator('input').nth(1).fill('-oProxyCommand=x')
    await page.getByTestId('cloudenv-save').click()
    await expect(page.getByTestId('cloudenv-error')).toContainText('not a host name')

    // Add through the form, then two more through the same store the form uses.
    await page.getByTestId('cloudenv-form').locator('input').nth(0).fill('Hetzner box')
    await page.getByTestId('cloudenv-form').locator('input').nth(1).fill('root@hetzner-prod.example.net')
    await page.getByTestId('cloudenv-form').locator('input').nth(3).fill('/srv/projects/superagent')
    await shoot('cloud-form')
    await page.getByTestId('cloudenv-save').click()
    await expect(page.getByTestId('cloudenv-status').first()).toContainText('Connected. tmux and claude are ready.')
    await page.evaluate(async () => {
      await window.cove.cloudEnvAdd({ name: 'Staging', host: 'deploy@staging.example.net', port: 2222, cwd: '/home/deploy/app' })
      await window.cove.cloudEnvAdd({ name: 'Old VPS', host: 'old-vps', cwd: '/root' })
    })
    await expect(page.getByTestId('cloudenv-row')).toHaveCount(3)
    for (const b of await page.getByRole('button', { name: 'Test connection' }).all()) await b.click()
    await expect(page.getByTestId('cloudenv-status')).toHaveCount(3)
    await expect(page.getByTestId('cloudenv-status').nth(1)).toContainText('still needs tmux')
    await expect(page.getByTestId('cloudenv-status').nth(2)).toContainText('Could not reach old-vps')
    await page.getByTestId('cloudenv-default').first().click()
    await expect(page.locator('.cloudenv-chip')).toHaveText('New chats run here')
    await shoot('cloud-list')

    // Nothing secret is stored: the table holds only host names.
    const stored = await page.evaluate(() => window.cove.cloudEnvList())
    expect(JSON.stringify(stored)).not.toMatch(/password|passphrase|BEGIN .*PRIVATE/i)

    // Narrow window: no horizontal overflow.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
    await page.waitForTimeout(500)
    const over = await page.evaluate(() => {
      const el = document.querySelector('.cloudenv') as HTMLElement
      return el.scrollWidth - el.clientWidth
    })
    expect(over).toBeLessThanOrEqual(1)
    await shoot('cloud-narrow')
  } finally {
    await app.close()
  }
})
