import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * Real data, real model: Apple's models in a chat's model menu (shared/apple-chat.ts,
 * main/apple/session.ts). COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite
 * (cloned per run with `cp -c`); APPLE_SHOTS=<dir> keeps the pictures; APPLE_PROJECT names the
 * project the new chat goes in (default: the first one). The agent CLI is a stand-in, so nothing of
 * the copy wakes a real agent; Apple's model is the real one through native/fm (COVE_E2E_APPLE=1).
 * Checks: both rows listed with this Mac's real state (PCC greyed with why, on this build), the pick
 * runs the chat on Apple's model, its answer streams in, the pill names it; light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.APPLE_SHOTS
const PROJECT = process.env.APPLE_PROJECT
// APPLE_PCC_HELPER=<SuperagentFM.app> (native/install-pcc-helper.py's output): put into the copy's userData,
// so the PCC row is live and the chat is answered by Apple's servers; agents.log must say model=pcc.
const PCC_HELPER = process.env.APPLE_PCC_HELPER

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-a', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const to = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

test('real data: Apple Intelligence and Private Cloud Compute in the model menu', async () => {
  test.setTimeout(300_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-apple-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-apple-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  if (PCC_HELPER) {
    mkdirSync(join(data, 'pcc'), { recursive: true })
    execFileSync('ditto', [PCC_HELPER, join(data, 'pcc', 'SuperagentFM.app')])
  }
  const tag = PCC_HELPER ? 'pcc-' : ''
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_E2E_APPLE: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const report: string[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.whatsNewSeen', JSON.stringify(Array.from({ length: 50 }, (_, i) => String(i))))
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const rows = await page.evaluate(() => window.cove.appleModels(true))
    report.push(`rows: ${JSON.stringify(rows)}`)
    test.skip(!rows[0]?.available, 'No Apple Intelligence (or no native/fm) on this Mac')

    // A new chat in a real project, opened the way Superagent Control opens one.
    const target = await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const all = tree.flatMap((g) => g.workspaces).filter((w) => !w.id.startsWith('__'))
      const w = (name && all.find((x) => x.name === name)) || all[0]
      const chatId = await window.cove.chatCreate(w.id)
      return { workspaceId: w.id, chatId, name: w.name }
    }, PROJECT)
    report.push(`project: ${target.name}`)
    await app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', t), target)
    await page.waitForFunction(
      () => {
        const box = [...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')].find(
          (e) => e.offsetParent !== null && !e.closest('[data-conductor-main], [data-testid="agent-docked-chat"]')
        )
        box?.closest('.easy-chat, [data-chat-id]')?.setAttribute('data-e2e', 'apple-chat')
        box?.setAttribute('data-e2e', 'apple-box')
        return !!box
      },
      null,
      { timeout: 30_000 }
    )
    const box = page.locator('textarea[data-e2e="apple-box"]')
    const pill = page.locator('.easy-control-btn[title="Model"]').filter({ visible: true }).first()
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
    const shoot = async (name: string): Promise<void> => {
      if (OUT) await page.screenshot({ path: join(OUT, `${name}.png`) })
    }

    for (const dark of [false, true]) {
      await theme(dark)
      await pill.click()
      const onDevice = page.getByTestId('model-apple:on-device')
      const pcc = page.getByTestId('model-apple:pcc')
      await expect(onDevice).toBeVisible()
      await expect(pcc).toBeVisible()
      await expect(onDevice).toHaveAttribute('aria-disabled', 'false')
      // This build is not signed with Apple's entitlement: the row says so instead of pretending.
      const pccHint = (await pcc.locator('.easy-control-item-hint').innerText()).trim()
      report.push(`pcc row (${dark ? 'dark' : 'light'}): disabled=${await pcc.getAttribute('aria-disabled')} "${pccHint}"`)
      if (rows[1].available) await expect(pcc).toHaveAttribute('aria-disabled', 'false')
      else await expect(pcc).toHaveAttribute('aria-disabled', 'true')
      await page.waitForTimeout(250)
      await shoot(`${tag}1-menu-${dark ? 'dark' : 'light'}`)
      // A click on the greyed row picks nothing.
      if (!rows[1].available) {
        await pcc.click({ force: true })
        await expect(pill.locator('.easy-control-val')).not.toHaveText('Apple Private Cloud')
      }
      await page.keyboard.press('Escape')
      if (await onDevice.isVisible()) await pill.click()
    }

    await theme(false)
    await pill.click()
    await page.getByTestId('model-apple:on-device').click()
    await expect(pill.locator('.easy-control-val')).toHaveText('Apple Intelligence', { timeout: 15_000 })
    await box.click()
    await box.fill('In two sentences, what is a git worktree?')
    const t0 = Date.now()
    await box.press('Enter')
    const answer = page.locator('.easy-msg-assistant, .easy-assistant, [data-role="assistant"]').filter({ visible: true }).last()
    await expect(answer).toContainText(/worktree/i, { timeout: 60_000 })
    const firstMs = Date.now() - t0
    await expect
      .poll(async () => (await page.locator('button.easy-stop').filter({ visible: true }).count()) === 0, { timeout: 60_000 })
      .toBe(true)
    report.push(`answer visible after ${firstMs} ms: ${(await answer.innerText()).slice(0, 300).replace(/\s+/g, ' ')}`)
    await page.waitForTimeout(400)
    await shoot(`${tag}2-answer-light`)
    await theme(true)
    await page.waitForTimeout(300)
    await shoot(`${tag}2-answer-dark`)

    // It remembers the conversation.
    await box.fill('Say that again in five words.')
    await box.press('Enter')
    await expect
      .poll(async () => page.locator('.easy-msg-assistant, .easy-assistant, [data-role="assistant"]').filter({ visible: true }).count(), { timeout: 60_000 })
      .toBeGreaterThan(1)
    await expect
      .poll(async () => (await page.locator('button.easy-stop').filter({ visible: true }).count()) === 0, { timeout: 60_000 })
      .toBe(true)
    report.push(`follow-up: ${(await page.locator('.easy-msg-assistant, .easy-assistant, [data-role="assistant"]').filter({ visible: true }).last().innerText()).slice(0, 200).replace(/\s+/g, ' ')}`)
    await shoot(`${tag}3-follow-up-dark`)

    if (PCC_HELPER) {
      expect(rows[1].available, 'PCC row live with the signed helper').toBe(true)
      await theme(false)
      await pill.click()
      await page.getByTestId('model-apple:pcc').click()
      await expect(pill.locator('.easy-control-val')).toHaveText('Apple Private Cloud', { timeout: 15_000 })
      const before = await page.locator('.easy-assistant').filter({ visible: true }).count()
      await box.fill('Name three uses of a git worktree, one line each.')
      const t1 = Date.now()
      await box.press('Enter')
      await expect
        .poll(async () => page.locator('.easy-assistant').filter({ visible: true }).count(), { timeout: 90_000 })
        .toBeGreaterThan(before)
      const pccMs = Date.now() - t1
      await expect
        .poll(async () => (await page.locator('button.easy-stop').filter({ visible: true }).count()) === 0, { timeout: 90_000 })
        .toBe(true)
      const log = readFileSync(join(data, 'agents.log'), 'utf8')
      const lines = log.split('\n').filter((l) => l.includes('apple-answer'))
      report.push(`apple-answer lines:\n${lines.join('\n')}`)
      expect(lines.at(-1)).toMatch(/asked=pcc model=pcc/)
      report.push(`pcc answer visible after ${pccMs} ms: ${(await page.locator('.easy-assistant').filter({ visible: true }).last().innerText()).slice(0, 300).replace(/\s+/g, ' ')}`)
      await page.waitForTimeout(400)
      await shoot('pcc-4-answer-light')
      await theme(true)
      await page.waitForTimeout(300)
      await shoot('pcc-4-answer-dark')
    }
  } finally {
    if (OUT) writeFileSync(join(OUT, 'report.txt'), report.join('\n') + '\n')
    console.log(report.join('\n'))
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
  }
})
