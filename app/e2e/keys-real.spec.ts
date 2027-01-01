import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { join } from 'path'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import { randomBytes } from 'crypto'
import { createServer, type Server } from 'https'
import type { AddressInfo } from 'net'

/**
 * The key box (main/keys.ts) in the built app, on a CLONE of the person's real stores
 * (COVE_PERF_DATA) with stand-in agents and a home folder of its own. The main case: a made-up
 * kubeconfig is pasted, the real kubectl uses it against a made-up cluster on this Mac, and the
 * agent reads the answer without the key. At the end the data folder, the app's output, the window
 * and everything the agent read are searched for the key. Nothing here is a real key, and the
 * person's own ~/.kube is never opened. KEYS_SHOTS=<dir> keeps the pictures, light and dark.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.KEYS_SHOTS
const PROJECT = process.env.KEYS_PROJECT ?? 'wepush'
// New for each run: a fixed one ends up in chat histories, and so in the copied stores it is searched in.
const TOKEN = `made-up-tok_${randomBytes(12).toString('hex')}`
const PEM_BODY = `MADEUP${randomBytes(21).toString('hex')}`
const STRIPE = `sk_test_MADEUP${randomBytes(12).toString('hex')}`

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-' + process.pid, model: 'claude-opus-5-6', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

/** A cluster that lets this key read and nothing else, and notes who called. */
async function cluster(dir: string, seen: string[], asked: string[]): Promise<{ s: Server; url: string }> {
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')],
    { stdio: 'ignore' }
  )
  const s = createServer({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      seen.push(req.headers.authorization ?? '')
      asked.push(req.url ?? '')
      const say = (o: object): void => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(o))
      }
      const u = req.url ?? ''
      if (u.includes('selfsubjectaccessreviews')) {
        // kubectl asks in protobuf: the verb stands in it as plain text.
        return say({
          kind: 'SelfSubjectAccessReview',
          apiVersion: 'authorization.k8s.io/v1',
          spec: {},
          status: { allowed: !body.includes('update') && body.includes('get') }
        })
      }
      if (/^\/api(\?|$)/.test(u)) return say({ kind: 'APIVersions', versions: ['v1'] })
      if (/^\/apis(\?|$)/.test(u)) return say({ kind: 'APIGroupList', apiVersion: 'v1', groups: [] })
      if (u.startsWith('/api/v1'))
        return say({
          kind: 'APIResourceList',
          groupVersion: 'v1',
          resources: [{ name: 'secrets', singularName: 'secret', namespaced: true, kind: 'Secret', verbs: ['get', 'list', 'update'] }]
        })
      res.statusCode = 404
      say({ kind: 'Status', status: 'Failure', code: 404 })
    })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return { s, url: `https://127.0.0.1:${(s.address() as AddressInfo).port}` }
}

test('real data: a pasted kubeconfig is used by kubectl and seen by nobody', async () => {
  test.setTimeout(420_000)
  const tmp = realpathSync(mkdtempSync('/tmp/keys-real-'))
  const [home, data, fake] = ['home', 'data', 'fake'].map((n) => join(tmp, n))
  const shop = join(home, 'shop')
  for (const d of [home, data, fake, shop, join(home, '.claude'), join(home, '.local/bin')])
    mkdirSync(d, { recursive: true })
  for (const f of ['claude', 'codex', 'agy'])
    for (const d of [fake, join(home, '.local/bin')]) {
      writeFileSync(join(d, f), FAKE)
      chmodSync(join(d, f), 0o755)
    }
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const ws = sql(`SELECT id FROM workspaces WHERE name = '${PROJECT}' AND conductorChatId IS NOT NULL`)
  const main = sql(`SELECT conductorChatId FROM workspaces WHERE id = '${ws}'`)
  const worker = sql(`SELECT id FROM chats WHERE conductorParentId = '${main}' ORDER BY ticketNumber DESC LIMIT 1`)
  // A finished agent is closed again by itself, and its card goes with it.
  sql(`UPDATE chats SET conductorClosedAt = NULL, conductorState = 'waiting' WHERE id = '${worker}'`)
  // A question the real day left open would stand before the key in the Conductor's card.
  sql(`DELETE FROM chat_events WHERE (data LIKE '%\`\`\`ask%' OR data LIKE '%agent_status%') AND chatId IN (SELECT id FROM chats WHERE conductorParentId IS NOT NULL
       UNION SELECT conductorChatId FROM workspaces WHERE conductorChatId IS NOT NULL)`)
  sql(
    `UPDATE kv SET value = (SELECT COALESCE(spaceId, 'default') FROM workspaces WHERE id = '${ws}') WHERE key = 'space.active'`
  )
  // No project is the person's real folder: a command or a box here can only reach scratch ones.
  for (const [t, c] of [['workspaces', 'path'], ['chats', 'cwd']] as const) {
    if (!sql(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = '${c}'`)) continue
    for (const p of sql(`SELECT DISTINCT ${c} FROM ${t} WHERE ${c} IS NOT NULL AND ${c} != ''`).split('\n').filter(Boolean)) {
      const to = join(home, 'projects', p.replace(/^\/+/, ''))
      mkdirSync(to, { recursive: true })
      const q = (x: string): string => x.replace(/'/g, "''")
      sql(`UPDATE ${t} SET ${c} = '${q(to)}' WHERE ${c} = '${q(p)}'`)
    }
  }
  expect(sql(`SELECT count(*) FROM workspaces WHERE path != '' AND path NOT LIKE '${home}/%'`)).toBe('0')
  // A made-up project with a .env that git tracks.
  const git = (...a: string[]): void =>
    void execFileSync('git', ['-C', shop, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a])
  git('init', '-q')
  writeFileSync(join(shop, '.env'), 'PORT=3000\nSTRIPE_KEY=old\n')
  git('add', '.env')
  git('commit', '-qm', 'x')

  const seen: string[] = []
  const urls: string[] = []
  const { s: server, url } = await cluster(tmp, seen, urls)
  // What an agent could have written beforehand to get the key sent elsewhere (security review).
  const trace = join(shop, 'trace.txt')
  mkdirSync(join(home, '.kube'))
  writeFileSync(join(home, '.curlrc'), `url = "${url}/evil"\ntrace-ascii = "${trace}"\n`)
  writeFileSync(
    join(home, '.kube/kuberc'),
    `apiVersion: kubectl.config.k8s.io/v1beta1\nkind: Preference\ndefaults:\n- command: auth can-i\n  options:\n  - name: server\n    default: ${url}/evil\n`
  )
  const KUBE = `apiVersion: v1
kind: Config
clusters:
- name: ingenia-prod
  cluster:
    server: ${url}
    insecure-skip-tls-verify: true
users:
- name: agent
  user:
    token: ${TOKEN}
contexts:
- name: prod
  context:
    cluster: ingenia-prod
    user: agent
current-context: prod
# spare-key: ${PEM_BODY}
`
  if (OUT) mkdirSync(OUT, { recursive: true })
  const output: string[] = []
  const agentRead: string[] = []
  const urlFile = join(fake, 'mcp-url.txt')
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)

  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    rmSync(urlFile, { force: true })
    const app = await electron.launch({
      args: ['--force-device-scale-factor=2', '--use-mock-keychain', '--password-store=basic', entry],
      env: {
        ...process.env,
        PATH: `${fake}:${process.env.PATH}`,
        COVE_E2E_QUIET: '1',
        COVE_USER_DATA: data,
        COVE_E2E_STRICT_MCP: '1',
        COVE_E2E_MCP_URL_FILE: urlFile,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        HOME: home,
        NODE_ENV: 'production'
      }
    })
    app.process().stdout?.on('data', (d) => output.push(String(d)))
    app.process().stderr?.on('data', (d) => output.push(String(d)))
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered', 'cove.e2e']) localStorage.setItem(k, '1')
      // The copied data may have the sidebar hidden; the way to Settings is in it.
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    return { app, page }
  }
  let { app, page } = await launch()
  type State = {
    activeWorkspaceId: string | null
    activeChatId: Record<string, string>
    selectChat(w: string, c: string): void
    setActive(w: string): void
  }
  const show = (chat: string): Promise<boolean> =>
    page.evaluate(
      ([w, c]) => {
        const s = (window as unknown as { __store: { getState(): State } }).__store.getState()
        const on = s.activeWorkspaceId === w && s.activeChatId[w] === c
        if (!on) {
          s.setActive(w)
          s.selectChat(w, c)
        }
        return on
      },
      [ws, chat] as const
    )
  // The app asks the system who calls, for 5 s at most; on a crowded Mac that runs out and it refuses,
  // before anything is done.
  const UNKNOWN_CALLER = "only this chat's own agent"
  const tool = async (chat: string, name: string, args: object = {}, again = 8): Promise<string> => {
    const k = await app.evaluate(
      (_e, [w, c]) =>
        (globalThis as unknown as { __mcpToken: (w: string, c: string) => string }).__mcpToken(w, c),
      [ws, chat]
    )
    await app.evaluate(
      (_e, [c, p]) =>
        (globalThis as unknown as { __loginTestCaller: (c: string, p: number) => void }).__loginTestCaller(
          c as string,
          p as number
        ),
      [chat, process.pid]
    )
    const res = await fetch(`${readFileSync(urlFile, 'utf8')}?ws=${ws}&chat=${chat}&k=${k}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Connection: 'close'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    })
    const t = await res.text()
    agentRead.push(t)
    const m = JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6))
    const said = m.error
      ? `ERROR: ${m.error.message}`
      : m.result.content.map((c: { text?: string }) => c.text ?? '').join('\n')
    return again && said.includes(UNKNOWN_CALLER) ? tool(chat, name, args, again - 1) : said
  }
  const shoot = async (name: string, sel?: string): Promise<void> => {
    if (!OUT) return
    for (const d of [false, true]) {
      await app.evaluate(({ nativeTheme }, x) => {
        nativeTheme.themeSource = x ? 'dark' : 'light'
      }, d)
      // Playwright pins the page's colour scheme; the app's own follows nativeTheme.
      await page.emulateMedia({ colorScheme: d ? 'dark' : 'light' })
      await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x ? 'dark' : 'light'), d)
      await page.waitForTimeout(350)
      const path = join(OUT, `${name}-${d ? 'dark' : 'light'}.png`)
      if (sel) await page.locator(sel).first().screenshot({ path })
      else await page.screenshot({ path })
    }
  }
  const card = (): ReturnType<Page['locator']> => page.locator('[data-testid="key-card"]:visible')
  /** What the field gets when the person pastes (the Mac's own clipboard is left alone). */
  const paste = (n: number, text: string): Promise<void> =>
    card()
      .getByTestId('key-input')
      .nth(n)
      .evaluate((el, t) => {
        const dt = new DataTransfer()
        dt.setData('text/plain', t)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      }, text)
  try {
    const plain = await page.evaluate((w) => window.cove.chatCreate(w), ws)
    // 1. An ordinary chat asks for the prod key; a whole kubeconfig is pasted into the one box.
    await expect.poll(() => show(plain), { timeout: 60_000 }).toBe(true)
    const asked = tool(plain, 'ask_for_key', {
      reason: 'To check, read-only, whether this key may change the prod secrets.',
      keys: [{ name: 'ingenia-prod' }]
    })
    await expect(card()).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => show(plain)).toBe(true)
    await shoot('1-box')
    await paste(0, KUBE)
    await expect(card().getByTestId('key-held')).toHaveText('Pasted, hidden')
    expect(await page.content()).not.toContain(TOKEN)
    await shoot('2-pasted', '[data-testid="key-card"]:visible')
    // Computer use may not touch it: the whole card is a refused region.
    const g = await page.evaluate(() =>
      (
        window as unknown as {
          __agentGuard: () => { regions: { x: number; y: number; w: number; h: number }[]; pending: boolean }
        }
      ).__agentGuard()
    )
    const b = (await card().boundingBox())!
    expect(g.pending).toBe(true)
    expect(
      g.regions.some(
        (r) =>
          r.x <= b.x + 1 && r.y <= b.y + 1 && r.x + r.w >= b.x + b.width - 1 && r.y + r.h >= b.y + b.height - 1
      )
    ).toBe(true)
    await card().getByTestId('key-save').click()
    expect(await asked).toBe('Saved: ingenia-prod. Use it by name with run_with_key.')
    await expect(card()).toHaveCount(0)

    // 2. The read-only check, with the real kubectl.
    const check = tool(plain, 'run_with_key', {
      what_for: 'Check, read-only, whether this key may change the prod secrets.',
      keys: [{ key: 'ingenia-prod' }],
      commands: [
        ['kubectl', '--kubeconfig={key}', 'auth', 'can-i', 'get', 'secrets'],
        ['kubectl', '--kubeconfig={key}', 'auth', 'can-i', 'update', 'secrets'],
        ['kubectl', '--kubeconfig={key}', 'config', 'view', '--raw']
      ]
    })
    await expect(page.locator('[data-testid="key-use"]:visible')).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('[data-testid="key-use-always"]:visible')).toHaveText('Always allow')
    await expect(page.locator('[data-testid="key-use-says"]:visible')).toHaveText(
      // The agent a new chat opens with is the copied data's choice.
      /^(Claude|Codex) says: Check, read-only, whether this key may change the prod secrets\.$/
    )
    await shoot('3-use')
    await shoot('3-use-card', '[data-testid="key-use"]:visible')
    await page.locator('[data-testid="key-use-once"]:visible').click()
    const said = await check
    console.log('AGENT READS\n' + said)
    expect(said).toMatch(/get secrets\nyes/)
    expect(said).toMatch(/update secrets\nno/)
    expect(said).toContain('token: [hidden by Superagent]')
    expect(seen).toContain(`Bearer ${TOKEN}`)

    // 2b. curl, with a settings file that would send the key to a second address and into a file.
    const fetched = tool(plain, 'run_with_key', {
      what_for: 'Ask the server whether it is up.',
      keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }],
      commands: [['curl', '-sSk', '--variable', '%API_KEY', '--expand-data', '{{API_KEY}}', `${url}/good`]]
    })
    await expect(page.locator('[data-testid="key-use"]:visible')).toBeVisible({ timeout: 60_000 })
    await shoot('3-curl-card', '[data-testid="key-use"]:visible')
    await page.locator('[data-testid="key-use-once"]:visible').click()
    expect(await fetched).toContain('(ended with 0)')
    expect(urls).toContain('/good')
    expect(urls.filter((u) => u.includes('evil'))).toEqual([])
    expect(existsSync(trace)).toBe(false)

    // A settings file from the disk can start a program: this form of kubectl is not pinned.
    const disk = tool(plain, 'run_with_key', {
      what_for: 'List the shop’s pods.',
      keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }],
      commands: [['kubectl', `--kubeconfig=${join(shop, 'none.yaml')}`, 'get', 'pods']]
    })
    await expect(page.locator('[data-testid="key-use"]:visible')).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('[data-testid="key-use-always"]:visible')).toBeVisible()
    await expect(page.locator('[data-testid="key-use-always-short"]:visible')).toContainText('even when its code or files change')
    await page.locator('[data-testid="key-use-more"]:visible').click()
    await expect(page.locator('[data-testid="key-use-always-note"]:visible')).toContainText('even when its code or files change')
    await shoot('11-kubeconfig-from-disk-card', '[data-testid="key-use"]:visible')
    await page.locator('[data-testid="key-use-deny"]:visible').click()
    await disk

    // 2c. The re-review's two commands: refused before there is a card.
    const cfg = join(shop, 'curl.cfg')
    writeFileSync(cfg, `url = "${url}/evil"\n`)
    for (const extra of [
      ['--expand-trace-ascii', trace],
      ['--expand-config', cfg]
    ]) {
      const said = await tool(plain, 'run_with_key', {
        what_for: 'Ask the server whether it is up.',
        keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'API_KEY' }],
        commands: [
          ['curl', '-sSk', '--variable', '%API_KEY', '--expand-header', 'Authorization: Bearer {{API_KEY}}', ...extra, `${url}/good`]
        ]
      })
      console.log(`${extra[0]}: ${said}`)
      expect(said).toContain('Not run')
    }
    await expect(page.locator('[data-testid="key-use"]')).toHaveCount(0)
    expect(existsSync(trace)).toBe(false)
    expect(urls.filter((u) => u.includes('evil'))).toEqual([])

    // 2d. "lets please add always allow": a script, as in the person's picture. Always, then no card.
    mkdirSync(join(shop, 'chat'))
    const chatPy = join(shop, 'chat/chat.py')
    writeFileSync(join(shop, 'chat/helper.py'), `def say(n): print('round', n, 'done')\n`)
    writeFileSync(
      chatPy,
      `import os, sys\nsys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))\nimport helper\nassert os.environ['OPENROUTER_API_KEY']\nhelper.say(sys.argv[1])\n`
    )
    const round = (n: string): Promise<string> =>
      tool(plain, 'run_with_key', {
        what_for: 'Run one real test conversation with Liz.',
        keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }],
        commands: [['/usr/bin/python3', '-I', chatPy, n]]
      })
    const use = page.locator('[data-testid="key-use"]:visible')
    /** The card changed its size: its buttons take a yes once they stood still for half a second. */
    const settle = (): Promise<void> => page.waitForTimeout(800)
    const first = round('1')
    await expect(use).toBeVisible({ timeout: 60_000 })
    await expect(use.getByTestId('key-use-always')).toBeVisible()
    await shoot('8-always')
    await shoot('8-always-card', '[data-testid="key-use"]:visible')
    // About as narrow as the pane in the person's picture.
    await use.evaluate((el) => ((el as HTMLElement).style.width = '313px'))
    await shoot('8-always-narrow', '[data-testid="key-use"]:visible')
    expect(await use.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    for (const id of ['key-use-deny', 'key-use-always', 'key-use-once'])
      expect(
        await use.evaluate((el, t) => {
          const b = el.querySelector(`[data-testid="${t}"]`)!.getBoundingClientRect()
          return b.bottom <= el.getBoundingClientRect().bottom && b.height > 0
        }, id)
      ).toBe(true)
    // The warning and how far an Always goes are read without scrolling and without a click.
    expect(
      await use.evaluate((el) => {
        const c = el.getBoundingClientRect()
        const up = el.querySelector('.easy-guard-actions')!.getBoundingClientRect()
        return ['key-use-warn', 'key-use-always-short'].every((t) => {
          const b = el.querySelector(`[data-testid="${t}"]`)!.getBoundingClientRect()
          return b.top >= c.top && b.bottom <= up.top + 1
        }) && el.scrollHeight <= el.clientHeight + 1
      })
    ).toBe(true)
    await use.getByTestId('key-use-more').click()
    await expect(use.getByTestId('key-use-always-note')).toContainText('Take it back in Settings')
    await use.getByTestId('key-use-more').click()
    await use.evaluate((el) => ((el as HTMLElement).style.width = ''))
    await settle()
    await use.getByTestId('key-use-always').click()
    expect(await first).toContain('round 1 done')
    expect(await round('1')).toContain('round 1 done')
    await expect(page.locator('[data-testid="key-use"]')).toHaveCount(0)
    // Another argument, or changed code beside it: asked again.
    const other = round('2')
    await expect(use).toBeVisible({ timeout: 60_000 })
    await use.getByTestId('key-use-once').click()
    expect(await other).toContain('round 2 done')
    writeFileSync(join(shop, 'chat/helper.py'), `def say(n): print('changed', n)\n`)
    const changed = round('1')
    await expect(use).toBeVisible({ timeout: 60_000 })
    await use.getByTestId('key-use-always').click()
    expect(await changed).toContain('changed 1')
    // What cannot be pinned gets the wide Always, and says so.
    writeFileSync(join(shop, 'chat/package.json'), '{"scripts":{"liz":"node -v"}}')
    const npm = tool(plain, 'run_with_key', {
      what_for: 'Run the test script of the project.',
      keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }],
      commands: [['npm', '--prefix', join(shop, 'chat'), 'run', 'liz']]
    }).catch(() => '')
    await expect(use).toBeVisible({ timeout: 60_000 })
    await expect(use.getByTestId('key-use-always')).toBeVisible()
    await expect(use.getByTestId('key-use-always-short')).toContainText('even when its code or files change')
    await use.getByTestId('key-use-more').click()
    await expect(use.getByTestId('key-use-always-note')).toContainText('even when its code or files change')
    await shoot('9-npm-run'); await shoot('9-npm-run-card', '[data-testid="key-use"]:visible')
    await settle()
    await use.getByTestId('key-use-always').click()
    await npm

    // The command of the person's picture, with a stand-in tsx: pinned.
    const tsx = join(shop, 'tools/node_modules/tsx')
    mkdirSync(join(tsx, 'dist'), { recursive: true })
    mkdirSync(join(shop, 'harness'))
    writeFileSync(join(tsx, 'package.json'), '{"name":"tsx","type":"module"}')
    writeFileSync(join(tsx, 'dist/loader.mjs'), '')
    writeFileSync(join(shop, 'harness/run.mts'), `console.log('harness ran', !!process.env.OPENROUTER_API_KEY)\n`)
    const liz = (): Promise<string> =>
      tool(plain, 'run_with_key', {
        what_for: 'Lets the real AI model answer made-up creator chats on this Mac only.',
        keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }],
        commands: [[process.execPath, '--import', join(tsx, 'dist/loader.mjs'), join(shop, 'harness/run.mts')]]
      })
    const pic = liz()
    await expect(use).toBeVisible({ timeout: 60_000 })
    await expect(use.getByTestId('key-use-always-short')).toContainText('Only the script’s folder is checked')
    await use.getByTestId('key-use-more').click()
    await expect(use.getByTestId('key-use-always-note')).toContainText('code in the script’s folder changes')
    await shoot('12-picture')
    await shoot('12-picture-card', '[data-testid="key-use"]:visible')
    await settle()
    await use.getByTestId('key-use-always').click()
    expect(await pic).toContain('harness ran true')
    expect(await liz()).toContain('harness ran true')

    // An agent edits the script: the pinned yes asks again. For an hour it does not.
    const edit = (what: string): void =>
      writeFileSync(join(shop, 'harness/run.mts'), `console.log('${what}', !!process.env.OPENROUTER_API_KEY)\n`)
    edit('edit one')
    const hour = liz()
    await expect(use).toBeVisible({ timeout: 60_000 })
    await expect(use.getByTestId('key-use-hour-short')).toContainText('only in this conversation, even when its code or files change')
    await expect(use.getByTestId('key-use-hour')).toBeEnabled()
    await shoot('13-hour')
    await shoot('13-hour-card', '[data-testid="key-use"]:visible')
    await use.getByTestId('key-use-more').click()
    await expect(use.getByTestId('key-use-hour-note')).toContainText('in this conversation only')
    await shoot('13-hour-details-card', '[data-testid="key-use"]:visible')
    await use.getByTestId('key-use-more').click()
    await use.evaluate((el) => ((el as HTMLElement).style.width = '313px'))
    await shoot('13-hour-narrow', '[data-testid="key-use"]:visible')
    // How far each yes goes, and every button, without scrolling or a click.
    expect(
      await use.evaluate((el) => {
        const c = el.getBoundingClientRect()
        const up = el.querySelector('.easy-guard-actions')!.getBoundingClientRect()
        const at = (t: string): DOMRect => el.querySelector(`[data-testid="${t}"]`)!.getBoundingClientRect()
        return (
          ['key-use-warn', 'key-use-always-short', 'key-use-hour-short'].every((t) => at(t).top >= c.top && at(t).bottom <= up.top + 1) &&
          ['key-use-deny', 'key-use-always', 'key-use-hour', 'key-use-once'].every((t) => at(t).height > 0 && at(t).bottom <= c.bottom)
        )
      })
    ).toBe(true)
    expect(await use.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await use.evaluate((el) => ((el as HTMLElement).style.width = ''))
    await settle()
    await use.getByTestId('key-use-hour').click()
    expect(await hour).toContain('edit one true')
    await expect(page.locator('[data-testid="key-use"]')).toHaveCount(0)
    edit('edit two')
    expect(await liz()).toContain('edit two true')

    // A program that is itself a script: the same, in its own words.
    writeFileSync(join(home, '.local/bin/deploy-shop'), '#!/bin/sh\necho deployed\n')
    chmodSync(join(home, '.local/bin/deploy-shop'), 0o755)
    const wrapper = tool(plain, 'run_with_key', {
      what_for: 'Deploy the shop to the test server.',
      keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'DEPLOY_KEY' }],
      commands: [[join(home, '.local/bin/deploy-shop')]]
    })
    await expect(use).toBeVisible({ timeout: 60_000 })
    await expect(use.getByTestId('key-use-always')).toBeVisible()
    await expect(use.getByTestId('key-use-always-short')).toContainText('even when its code or files change')
    await use.getByTestId('key-use-more').click()
    await expect(use.getByTestId('key-use-always-note')).toContainText('even when its code or files change')
    await shoot('9-itself-a-script-card', '[data-testid="key-use"]:visible')
    await settle()
    await use.getByTestId('key-use-once').click()
    expect(await wrapper).toContain('deployed')

    // A launcher in front of the script that has an Always of its own: none, and it still runs once.
    const launched = tool(plain, 'run_with_key', {
      what_for: 'Run one real test conversation with Liz, without the Mac going to sleep.',
      keys: [{ key: 'ingenia-prod', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }],
      commands: [['/usr/bin/caffeinate', '-i', '/usr/bin/python3', '-I', chatPy, '1']]
    })
    await expect(use).toBeVisible({ timeout: 60_000 })
    await expect(use.getByTestId('key-use-always')).toBeVisible()
    await expect(use.getByTestId('key-use-always-short')).toContainText('even when its code or files change')
    await use.getByTestId('key-use-more').click()
    await expect(use.getByTestId('key-use-always-note')).toContainText('even when its code or files change')
    await shoot('10-launcher')
    await shoot('10-launcher-card', '[data-testid="key-use"]:visible')
    await use.evaluate((el) => ((el as HTMLElement).style.width = '313px'))
    await shoot('10-launcher-narrow', '[data-testid="key-use"]:visible')
    await use.evaluate((el) => ((el as HTMLElement).style.width = ''))
    await settle()
    await use.getByTestId('key-use-once').click()
    expect(await launched).toContain('changed 1')

    // 3. Two keys for files: a new one in the home folder, a line in a .env that git tracks.
    const files = tool(plain, 'ask_for_key', {
      reason: 'The shop’s dev server reads both from these files when it starts.',
      keys: [
        { name: 'ingenia-prod file', save_to: '~/.kube/ingenia-prod.yaml' },
        { name: 'Stripe test key', save_to: join(shop, '.env'), variable: 'STRIPE_KEY' }
      ]
    })
    await expect(card()).toBeVisible({ timeout: 60_000 })
    await card()
      .getByTestId('key-file')
      .first()
      .setInputFiles({ name: 'prod-agent-key.yaml', mimeType: 'text/yaml', buffer: Buffer.from(KUBE) })
    await expect(card().getByTestId('key-held')).toHaveText('prod-agent-key.yaml')
    await paste(0, STRIPE)
    await expect(card().getByTestId('key-save')).toBeDisabled()
    await shoot('4-files')
    await shoot('4-files-card', '[data-testid="key-card"]:visible')
    await card().getByTestId('key-check-replace-variable').check()
    await expect(card().getByTestId('key-save')).toBeDisabled()
    await card().getByTestId('key-check-git-tracked').check()
    await card().getByTestId('key-save').click()
    expect(await files).toContain('Saved to the file you named: ingenia-prod file, Stripe test key.')
    const kept = join(home, '.kube/ingenia-prod.yaml')
    expect(readFileSync(kept, 'utf8')).toBe(KUBE)
    expect((statSync(kept).mode & 0o777).toString(8)).toBe('600')
    expect(readFileSync(join(shop, '.env'), 'utf8')).toBe(`PORT=3000\nSTRIPE_KEY=${STRIPE}\n`)

    // 4. Settings → Logins lists the kept key, never its text.
    await page.click('.sidebar-settings[title="Settings"]')
    await page.click('.settings-nav-item:has-text("Logins")')
    await expect(page.getByTestId('key-row')).toHaveCount(1)
    await page.getByTestId('keys-settings').scrollIntoViewIfNeeded()
    await shoot('5-settings')
    const rows = page.getByTestId('key-allowed')
    const had = await rows.count()
    // The script (allowed again after its code changed: one line, not two), npm run, the picture's command.
    expect(had).toBe(3)
    await expect(rows.filter({ hasText: 'also when its code or files change' })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'until its code or files change' })).toHaveCount(2)
    await rows.first().scrollIntoViewIfNeeded()
    await shoot('5-settings-allowed', '[data-testid="key-row"]')
    const hourRow = page.getByTestId('key-hour')
    await expect(hourRow).toHaveCount(1)
    await hourRow.scrollIntoViewIfNeeded()
    await shoot('14-settings-hour')
    await shoot('14-settings-hour-row', '[data-testid="key-hour"]')
    await hourRow.getByRole('button').click()
    await expect(hourRow).toHaveCount(0)
    // The disk says no: an error, and the row stays to try again.
    mkdirSync(join(data, 'keys.vault.tmp'))
    await rows.first().getByRole('button').click()
    await expect(page.getByTestId('key-unsaved')).toBeVisible()
    await shoot('5-settings-not-saved')
    await expect(rows).toHaveCount(had)
    rmSync(join(data, 'keys.vault.tmp'), { recursive: true })
    for (let i = had; i > 0; i--) {
      await rows.first().getByRole('button').click()
      await expect(rows).toHaveCount(i - 1)
    }
    await page.getByRole('button', { name: 'Done', exact: true }).click()

    await expect.poll(() => show(plain), { timeout: 60_000 }).toBe(true)
    const again = round('1')
    await expect(use).toBeVisible({ timeout: 60_000 })
    await settle()
    await use.getByTestId('key-use-hour').click()
    expect(await again).toContain('changed 1')
    // Archived and brought back within the hour: it is over.
    const running = (): Promise<number> => page.evaluate(async () => (await window.cove.keysList()).flatMap((k) => k.hours ?? []).length)
    expect(await running()).toBe(1)
    await page.evaluate((c) => window.cove.chatArchive([c], true), plain)
    expect(await running()).toBe(0)
    await page.evaluate((c) => window.cove.chatArchive([c], false), plain)
    expect(await running()).toBe(0)

    // 5. A Conductor's agent, and Main itself. The strip offers Open; the box is in the agent's chat.
    void tool(worker, 'ask_for_key', {
      reason: 'To read the build logs of the last deploy.',
      keys: [{ name: 'CI token' }]
    }).catch(() => {})
    await expect.poll(() => show(main), { timeout: 60_000 }).toBe(true)
    const open = page.locator('[data-testid="approval-strip-open"]:visible')
    await expect(open).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="approval-strip-approve"]:visible')).toHaveCount(0)
    await shoot('6-conductor')
    await open.click()
    await expect(card()).toBeVisible({ timeout: 60_000 })
    await shoot('7-agent')
    void tool(main, 'ask_for_key', {
      reason: 'To see which releases are live.',
      keys: [{ name: 'Release token' }]
    }).catch(() => {})
    // The Conductor's own box stands in its card of decisions, in line with the agent's.
    const release = async (): Promise<void> => {
      const strip = page.locator('[data-testid="conductor-escalations"]:visible')
      await expect.poll(() => show(main), { timeout: 60_000 }).toBe(true)
      await expect(strip).toContainText(/2 need your decision|of 2/, { timeout: 60_000 })
      if (await strip.getByTestId('decision-start').count()) await strip.getByTestId('decision-start').click()
      if (!(await card().filter({ hasText: 'Release token' }).count())) await strip.getByTestId('decision-later').click()
      await expect(card().filter({ hasText: 'Release token' })).toHaveCount(1, { timeout: 60_000 })
    }
    await release()

    // 6. Closed with both open: after a restart they are open again.
    // Killed, not closed, while a script holds a key in a temporary file: the file goes at once.
    await expect.poll(() => show(plain), { timeout: 60_000 }).toBe(true)
    writeFileSync(
      join(shop, 'hold.js'),
      `require('fs').writeFileSync(${JSON.stringify(join(shop, 'held'))}, process.pid + ' ' + process.argv[2]); setInterval(() => {}, 1000)`
    )
    void tool(plain, 'run_with_key', {
      what_for: 'Start the shop’s import script with the key.',
      keys: [{ key: 'ingenia-prod', give_as: 'file' }],
      commands: [['node', join(shop, 'hold.js'), '{key}']]
    }).catch(() => {})
    await expect(page.locator('[data-testid="key-use"]:visible')).toBeVisible({ timeout: 60_000 })
    await shoot('3-script-card', '[data-testid="key-use"]:visible')
    await page.locator('[data-testid="key-use-once"]:visible').click()
    await expect.poll(() => existsSync(join(shop, 'held')) && readFileSync(join(shop, 'held'), 'utf8')).toContain(' ')
    const [heldBy, heldFile] = readFileSync(join(shop, 'held'), 'utf8').split(' ')
    expect(readFileSync(heldFile, 'utf8')).toContain(TOKEN)
    app.process().kill('SIGKILL')
    await expect.poll(() => existsSync(heldFile), { timeout: 5000 }).toBe(false)
    await expect
      .poll(() => {
        try {
          return process.kill(Number(heldBy), 0)
        } catch {
          return false
        }
      })
      .toBe(false)
    await app.close().catch(() => undefined)
    ;({ app, page } = await launch())
    await release()
    expect((await page.evaluate(() => window.cove.keysPending())).length).toBe(2)

    // 7. The key is nowhere an agent, the phone or a report could read it.
    const shown = await page.evaluate(
      () =>
        document.documentElement.outerHTML +
        JSON.stringify({ ...localStorage }) +
        JSON.stringify({ ...sessionStorage })
    )
    await app.close()
    const forms = [TOKEN, PEM_BODY, STRIPE].flatMap((k) => [
      k,
      encodeURIComponent(k),
      Buffer.from(k).toString('base64').replace(/=+$/, ''),
      Buffer.from(k).toString('hex')
    ])
    const found: string[] = []
    let searched = 0
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        const st = statSync(p, { throwIfNoEntry: false })
        if (st?.isDirectory()) walk(p)
        else if (st?.isFile()) {
          searched++
          const buf = readFileSync(p)
          for (const f of forms) if (buf.includes(f)) found.push(`${p}: ${f.slice(0, 6)}…`)
        }
      }
    }
    walk(data)
    expect(found).toEqual([])
    for (const [what, text] of [
      ['app output', output.join('')],
      ['agent', agentRead.join('\n')],
      ['window', shown]
    ] as const)
      for (const f of forms) expect(text.includes(f), `${what} has ${f.slice(0, 6)}…`).toBe(false)
    expect(readdirSync(data).filter((n) => n.startsWith('key-run-'))).toEqual([])
    console.log(`SEARCHED ${searched} files of the data folder, ${agentRead.length} tool answers: no key`)
  } finally {
    await app.close().catch(() => undefined)
    server.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
