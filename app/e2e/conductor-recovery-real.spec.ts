import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.RECOVERY_SHOTS
const PROJECT = 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'test@example.com', subscriptionType: 'max' })); process.exit(0) }
if (!args.includes('stream-json')) process.exit(0)
const sid = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'stand-in'
const log = (x) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(x) + '\\n')
const out = (x) => console.log(JSON.stringify({ session_id: sid, parent_tool_use_id: null, ...x }))
const status = s => out({ type: 'system', subtype: 'status', status: s })
const reply = text => out({ type: 'assistant', message: { id: 'm-' + Date.now(), role: 'assistant', content: [{ type: 'text', text }] } })
let recovered = false
let n = 0
let ids = []
const read = m => { log({ read: m.message.content, uuid: m.uuid }); ids.push(m.uuid); out(m) }
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buffer = ''
process.stdin.on('data', chunk => {
 buffer += chunk
 let nl
 while ((nl = buffer.indexOf('\\n')) >= 0) {
  const m = JSON.parse(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1)
  if (m.type !== 'user') continue
  const text = m.message.content.filter(p => p.type === 'text').map(p => p.text).join('')
  log({ sent: text, uuid: m.uuid, images: m.message.content.filter(p => p.type === 'image').length })
  if (text.includes('RECOVERY begin')) {
   read(m); status('requesting'); reply('The first action completed once. Waiting for the next response.'); log({ action: 'once' }); continue
  }
  if (text.includes('Continue the pending user request')) { recovered = true; read(m); status('requesting'); continue }
  if (/RECOVERY follow-up [0-3]/.test(text)) {
   if (!recovered) {
    if (text.includes('RECOVERY follow-up 3')) {
     out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 2, retry_delay_ms: 1000 })
     setTimeout(() => {
      if (process.env.FAKE_RETRY_ONLY) {
       out({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 2, retry_delay_ms: 2000 })
       setTimeout(() => { log({ terminal: true }); out({ type: 'result', is_error: true, result: 'ECONNRESET' }) }, 2000)
      } else { log({ terminal: true }); out({ type: 'result', is_error: true, result: 'ECONNRESET' }) }
     }, 5000)
    }
   } else {
    read(m); n++
    if (n === 4) {
     reply('Recovered all four follow-ups in order, including the picture. The first action was not repeated.')
     out({ type: 'result', subtype: 'success', is_error: false, result: 'Recovered', user_message_uuids: ids })
    }
   }
  }
 }
})
`
async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
  }
}

type Ctx = { log: string; page: Page; app: ElectronApplication; say: (text: string, key?: string) => Promise<void>; sent: () => string[]; phoneLog: () => string[] }
async function conductor(env: Record<string, string>, run: (c: Ctx) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-ans-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
    execFileSync('/usr/bin/sqlite3', [
      join(data, 'cove.db'),
      `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
       update workspaces set path='${proj}';
       update kv set value=coalesce((select nullif(spaceId,'') from workspaces where name='${PROJECT}'),'default') where key='space.active';`
    ])
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      ...(DATA ? {} : { COVE_E2E_PROJECT: proj }),
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      FAKE_LOG: join(tmp, 'log'),
      HOME: home,
      ...env,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(async (seed) => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
      if (seed) await window.cove.conductorEnable((await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id, [])
    }, !DATA)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const row = page.getByTestId('sidebar-conductor-row')
    await (DATA ? row.filter({ hasText: PROJECT }) : row).first().locator('.sidebar-conductor-name').click()
    const input = page.locator('textarea.easy-input:visible').first()
    const say = async (text: string, key = 'Enter'): Promise<void> => {
      await input.fill(text)
      await input.press(key)
    }
    await run({ log: join(tmp, 'log'), page, app, say, sent: () => (existsSync(join(tmp, 'log')) ? readFileSync(join(tmp, 'log'), 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string),
      // What every phone reads of this chat, in order.
      phoneLog: () => execFileSync('/usr/bin/sqlite3', ['-readonly', join(data, 'cove.db'), "select json_extract(data,'$.text') from chat_events where kind in ('user','assistant','notice') order by seq"], { encoding: 'utf8', maxBuffer: 1 << 30 }).split('\n').filter(Boolean)
    })
  } finally {
    await app.close()
  }
}


for (const mode of ['terminal', 'retry']) test(`real Conductor retains four queued messages and a picture: ${mode}`,  async () => {
  test.setTimeout(120000)
  await conductor({ COVE_E2E_OFFLINE_FILE: '/nonexistent-recovery-offline-flag', ...(mode === 'retry' ? { FAKE_RETRY_ONLY: '1' } : {}) }, async ({ page, say, log }) => {
    const rows = () => readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    await say('RECOVERY begin')
    await expect(page.getByText('The first action completed once.', { exact: false }).last()).toBeVisible({ timeout: 30000 })
    // Use the ordinary attachment control for the same shape as the reported picture.
    const input = page.locator('textarea.easy-input:visible').first()
    const png = process.env.RECOVERY_PICTURE ? readFileSync(process.env.RECOVERY_PICTURE) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'recovery-picture.png', mimeType: 'image/png', buffer: png })
    await say('RECOVERY follow-up 0')
    for (let i = 1; i < 4; i++) { await page.waitForTimeout(150); await say(`RECOVERY follow-up ${i}`) }
    await expect(page.locator('[data-testid="sent-line"]:visible')).toContainText('No connection to the model', { timeout: 10000 })
    await shoot(page, `${mode}-connection-retry`)
    await expect(page.getByText('Recovered all four follow-ups in order', { exact: false }).last()).toBeVisible({ timeout: 30000 })
    await shoot(page, `${mode}-recovered`)
    expect(rows().findIndex(r => r.terminal)).toBeLessThan(rows().findIndex(r => r.sent?.includes('Continue the pending user request')))
    const read = rows().filter(r => r.read).map(r => ({ text: r.read.filter(p => p.type === 'text').map(p => p.text).join(''), pictures: r.read.filter(p => p.type === 'image').length }))
    const followups = read.filter(r => /RECOVERY follow-up [0-3]/.test(r.text))
    expect(followups.map(r => r.text.match(/RECOVERY follow-up [0-3]/)?.[0])).toEqual([0,1,2,3].map(i => `RECOVERY follow-up ${i}`))
    expect(followups[0].pictures).toBe(1)
    expect(rows().filter(r => r.action)).toHaveLength(1)
    expect(await input.isVisible()).toBe(true)
    if (SHOTS) writeFileSync(join(SHOTS, `${mode}-acceptance.json`), JSON.stringify({ followups: followups.length, picture: followups[0].pictures, completedActionExecutions: rows().filter(r => r.action).length, deliveries: read.length }))
  })
})
