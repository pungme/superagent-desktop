import { test, expect, _electron as electron } from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The sidebar's Conductor section with several projects: one with an agent that needs you, one
 * with an agent working, one selected. Opt-in (SIDEBAR_SHOTS=<folder>): it only takes pictures.
 */
const OUT = process.env.SIDEBAR_SHOTS

/** A stand-in `claude` that takes a message and never finishes it: the agent stays "working". */
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!OUT, 'set SIDEBAR_SHOTS=<folder> to take the sidebar pictures')

test('sidebar: Conductor section with several projects', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-sb-data-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-sb-fake-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-sb-home-'))
  const projs = ['superagent', 'wepush', 'portal', 'relay'].map((n) => {
    const d = mkdtempSync(join(tmpdir(), `cove-sb-${n}-`))
    writeFileSync(join(d, 'README.md'), `# ${n}\n`)
    return d
  })
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: projs[0],
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    // Resize the real window (not an emulated viewport) so the screen's own 2x pixels stay.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')
    const call = async (ws: string, chat: string, name: string, args: object): Promise<void> => {
      const res = await fetch(`${mcp}?ws=${ws}&chat=${chat}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
      await res.text()
    }
    const made = await page.evaluate(
      async ([paths]) => {
        const tree = await window.cove.storeTree()
        const group = tree[0].id
        const first = tree.flatMap((g) => g.workspaces)[0]
        await window.cove.updateWorkspace(first.id, { name: 'superagent' })
        const ids: { ws: string; chats: string[]; main: string }[] = []
        const names = ['superagent', 'wepush', 'portal', 'relay']
        const counts = [2, 16, 3, 0]
        for (let i = 0; i < 4; i++) {
          const ws =
            i === 0
              ? first.id
              : (await window.cove.createWorkspace(group, names[i], paths[i])).workspaceId
          const chats: string[] = []
          for (let k = 0; k < counts[i]; k++) {
            const c = await window.cove.chatCreate(ws)
            await window.cove.chatUpdate(c, {
              title: i === 1 ? `WD-${231 + k * 7} Agent ${k + 1}` : `Task ${k + 1}`
            })
            chats.push(c)
          }
          const st = await window.cove.conductorEnable(ws, chats)
          ids.push({ ws, chats, main: st!.chatId })
        }
        return ids
      },
      [projs]
    )
    // superagent: one agent starts working. wepush: one asks for permission.
    await call(made[0].ws, made[0].main, 'conductor_spawn_session', {
      task: 'Restyle the sidebar.',
      title: 'Restyle the sidebar'
    })
    void call(made[1].ws, made[1].chats[2], 'permission_prompt', {
      tool_name: 'Bash',
      input: { command: 'npm run build' }
    }).catch(() => undefined)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows).toHaveCount(4, { timeout: 20_000 })
    await expect(page.getByTestId('sidebar-conductor')).toContainText('needs you', {
      timeout: 20_000
    })
    await expect(page.getByTestId('sidebar-conductor')).toContainText('working', {
      timeout: 20_000
    })
    // wepush selected.
    await rows.nth(1).locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-panel')).toBeVisible({ timeout: 15_000 })
    await page.mouse.move(700, 600)
    await page.waitForTimeout(800)
    mkdirSync(OUT!, { recursive: true })
    const solid = (dark: boolean): string =>
      `.sidebar{background:${dark ? '#26272e' : '#f1f1f4'}!important}`
    const take = async (name: string, dark: boolean): Promise<void> => {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      const style = await page.addStyleTag({ content: solid(dark) })
      await page.waitForTimeout(300)
      await page.locator('.sidebar').screenshot({ path: join(OUT!, name) })
      await style.evaluate((el) => el.remove())
    }
    await take('sidebar-light.png', false)
    await take('sidebar-dark.png', true)
    // States: the working project selected, in light.
    await rows.nth(0).locator('.sidebar-conductor-name').click()
    await page.mouse.move(700, 600)
    await page.waitForTimeout(600)
    await take('sidebar-states.png', false)
  } finally {
    await app.close()
    for (const d of [data, fake, home, ...projs]) rmSync(d, { recursive: true, force: true })
  }
})
