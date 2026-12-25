import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A quiet Superagent for the app specs. Its agent is a stand-in that writes the page the message
 * names: "… page:notes" copies pages/notes.html to index.html in its working folder.
 */
const FAKE = `#!${process.execPath}
const fs = require('fs'), path = require('path')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.325 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (args[0] === 'mcp' || args[0] === 'update' || !args.includes('stream-json')) process.exit(0)
const r = args.indexOf('--resume')
const sid = r >= 0 ? args[r + 1] : 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify({ session_id: sid, ...o }) + '\\n')
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ start: true, cwd: process.cwd(), args }) + '\\n')
out({ type: 'system', subtype: 'init', model: 'claude-opus-5-6', tools: [] })
let buf = '', ms = 0
process.on('SIGINT', () => process.exit(0))
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    const text = [].concat(m.message.content).map((p) => p.text || p).join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ text, cwd: process.cwd() }) + '\\n')
    const page = (/page:([a-z0-9]+)/.exec(text) || [])[1]
    setTimeout(() => {
      if (page && path.basename(process.cwd()) === 'files') fs.copyFileSync(path.join(process.env.FAKE_PAGES, page + '.html'), 'index.html')
      out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: process.env.FAKE_SAYS || 'It is ready, beside this chat.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_api_ms: (ms += 900) })
    }, Number(process.env.FAKE_MS || 600))
  }
})
`

export interface Rig {
  tmp: string
  data: string
  pages: string
  log: string
  launch: (env?: Record<string, string>) => Promise<{ app: ElectronApplication; page: Page }>
}

export function rig(): Rig {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-apps-'))
  const [data, home, pages, proj] = ['data', 'home', 'pages', 'proj'].map((d) => join(tmp, d))
  for (const d of [data, pages, proj, join(home, '.claude'), join(home, '.Trash')])
    mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const log = join(tmp, 'log')
  writeFileSync(log, '')
  return {
    tmp,
    data,
    pages,
    log,
    launch: async (env = {}) => {
      const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
      copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
      const app = await electron.launch({
        args: ['--use-mock-keychain', '--password-store=basic', entry],
        env: {
          ...(process.env as Record<string, string>),
          COVE_E2E_QUIET: '1',
          COVE_NO_GIT_FETCH: '1',
          COVE_USER_DATA: data,
          COVE_E2E_PROJECT: proj,
          COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
          COVE_E2E_AGY_BIN: '/usr/bin/false',
          FAKE_LOG: log,
          FAKE_PAGES: pages,
          HOME: home,
          NODE_ENV: 'production',
          ...env
        }
      })
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.sidebarCollapsed', '0')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      return { app, page }
    }
  }
}

/** Runs a script in an app's own page (its main world, as its own code would run). */
export const inApp = (app: ElectronApplication, id: string, code: string): Promise<unknown> =>
  app.evaluate(
    async ({ webContents }, { id, code }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`sa-app://${id}/`))
      if (!wc) return '(not open)'
      return wc.executeJavaScript(code, true).catch((e: Error) => `threw: ${e.message}`)
    },
    { id, code }
  )
