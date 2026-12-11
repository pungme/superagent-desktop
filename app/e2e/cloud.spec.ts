import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Settings → Connections → cloud command-line tools, against fake aws / gcloud /
 * az scripts on PATH: no real cloud credential is touched. POSIX only (shims are
 * shell scripts). SHOTS=<dir> saves the screenshots.
 */
test.skip(process.platform === 'win32', 'shims are shell scripts')

let app: ElectronApplication
let page: Page
let dir: string
let signedIn: string
let mixed: string

function shim(d: string, name: string, body: string): void {
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(d, name), 0o755)
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cloud-e2e-'))
  signedIn = join(dir, 'in')
  mixed = join(dir, 'mixed')
  const aws = `case "$1" in --version) echo "aws-cli/2.15.30 Python/3.11";; sts) echo '{"UserId":"AIDASECRET","Account":"123456789012","Arn":"arn:aws:iam::123456789012:user/pung"}';; configure) printf 'default\\nwork\\n';; esac`
  const gc = `case "$1" in --version) echo "Google Cloud SDK 467.0.0";; config) echo '{"core":{"account":"pung@example.com","project":"songpush-dev"}}';; projects) printf 'songpush-dev\\nsongpush-prod\\n';; esac`
  const az = `case "$1" in version) echo '{"azure-cli":"2.58.0"}';; account) echo '{"id":"sub-1","name":"Visual Studio Enterprise","user":{"name":"pung@example.com"}}';; esac`
  shim(signedIn, 'aws', aws)
  shim(signedIn, 'gcloud', gc)
  shim(signedIn, 'az', az)
  shim(mixed, 'aws', aws)
  shim(
    mixed,
    'gcloud',
    `case "$1" in --version) echo "Google Cloud SDK 467.0.0";; config) echo '{}';; esac`
  )
  app = await electron.launch({
    args: [join(__dirname, '..', 'out/main/index.js')],
    env: { ...process.env, COVE_USER_DATA: join(dir, 'data'), NODE_ENV: 'production' }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await page.reload()
})
test.afterAll(async () => {
  await app?.close()
  rmSync(dir, { recursive: true, force: true })
})

async function setPath(p: string): Promise<void> {
  await app.evaluate((_e, v) => void (process.env.PATH = v), `${p}:/usr/bin:/bin`)
}
async function shot(name: string): Promise<void> {
  if (!process.env.SHOTS) return
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.screenshot({ path: join(process.env.SHOTS, `cloud-${name}-${theme}.png`) })
  }
}

test('missing, signed out and signed in, with switch and install', async () => {
  await setPath(mixed)
  await expect(page.locator('.sidebar')).toBeVisible({ timeout: 15000 })
  await page.locator('.sidebar-settings[title="Settings"]').click()
  await page.getByRole('button', { name: 'Connections', exact: false }).click()
  await expect(page.getByTestId('cloud-status-aws')).toContainText(
    'Signed in as pung · 123456789012',
    { timeout: 20000 }
  )
  await expect(page.getByTestId('cloud-status-gcloud')).toContainText('Installed · signed out')
  await expect(page.getByTestId('cloud-status-azure')).toContainText('Not installed')
  await expect(
    page.locator('.cloud-row[data-provider=gcloud]').getByRole('button', { name: 'Sign in' })
  ).toBeVisible()
  await page
    .locator('.cloud-row[data-provider=azure]')
    .getByRole('button', { name: 'Install' })
    .click()
  await expect(page.getByRole('group', { name: 'Install Azure' })).toContainText(
    'official install page'
  )
  await shot('mixed-install')
  await page
    .getByRole('group', { name: 'Install Azure' })
    .getByRole('button', { name: 'Cancel' })
    .click()
  // aws: switch profile
  await page
    .locator('.cloud-row[data-provider=aws]')
    .getByRole('button', { name: 'Switch' })
    .click()
  await page.locator('.cloud-select').selectOption('work')
  await expect(page.locator('.cloud-row[data-provider=aws] .cloud-scope')).toContainText('work', {
    timeout: 20000
  })
  await setPath(signedIn)
  await page.getByRole('button', { name: 'Check again' }).click()
  await expect(page.getByTestId('cloud-status-azure')).toContainText(
    'Signed in as pung@example.com',
    { timeout: 20000 }
  )
  await expect(page.getByTestId('cloud-status-gcloud')).toContainText(
    'songpush-dev'.length ? 'Signed in as pung@example.com' : ''
  )
  await shot('signed-in')
})
