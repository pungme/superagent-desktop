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
const TOKEN = 'made-up-tok_7Hq2Zx9LmN4pR8sT'
const PEM_BODY = 'TUFERS1VUC1QUklWQVRFLUtFWS1CT0RZLTEyMzQ1Njc4OTA'
const STRIPE = 'sk_test_MADEUP51HqLx82KeyForTests'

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
async function cluster(dir: string, seen: string[]): Promise<{ s: Server; url: string }> {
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
  test.setTimeout(180_000)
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
  sql(`UPDATE chats SET conductorClosedAt = NULL WHERE id = '${worker}'`)
  sql(
    `UPDATE kv SET value = (SELECT COALESCE(spaceId, 'default') FROM workspaces WHERE id = '${ws}') WHERE key = 'space.active'`
  )
  // A made-up project with a .env that git tracks.
  const git = (...a: string[]): void =>
    void execFileSync('git', ['-C', shop, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a])
  git('init', '-q')
  writeFileSync(join(shop, '.env'), 'PORT=3000\nSTRIPE_KEY=old\n')
  git('add', '.env')
  git('commit', '-qm', 'x')

  const seen: string[] = []
  const { s: server, url } = await cluster(tmp, seen)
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
    setOverlay(o: null): void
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
  const tool = async (chat: string, name: string, args: object = {}): Promise<string> => {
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
    return m.error
      ? `ERROR: ${m.error.message}`
      : m.result.content.map((c: { text?: string }) => c.text ?? '').join('\n')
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
    await expect.poll(() => show(plain), { timeout: 20_000 }).toBe(true)
    const asked = tool(plain, 'ask_for_key', {
      reason: 'To check, read-only, whether this key may change the prod secrets.',
      keys: [{ name: 'ingenia-prod' }]
    })
    await expect(card()).toBeVisible({ timeout: 20_000 })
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
      keys: [{ key: 'ingenia-prod' }],
      commands: [
        ['kubectl', '--kubeconfig={key}', 'auth', 'can-i', 'get', 'secrets'],
        ['kubectl', '--kubeconfig={key}', 'auth', 'can-i', 'update', 'secrets'],
        ['kubectl', '--kubeconfig={key}', 'config', 'view', '--raw']
      ]
    })
    await expect(page.locator('[data-testid="key-use"]:visible')).toBeVisible({ timeout: 20_000 })
    await shoot('3-use')
    await page.locator('[data-testid="key-use-once"]:visible').click()
    const said = await check
    console.log('AGENT READS\n' + said)
    expect(said).toMatch(/get secrets\nyes/)
    expect(said).toMatch(/update secrets\nno/)
    expect(said).toContain('token: [hidden by Superagent]')
    expect(seen).toContain(`Bearer ${TOKEN}`)

    // 3. Two keys for files: a new one in the home folder, a line in a .env that git tracks.
    const files = tool(plain, 'ask_for_key', {
      reason: 'The shop’s dev server reads both from these files when it starts.',
      keys: [
        { name: 'ingenia-prod file', save_to: '~/.kube/ingenia-prod.yaml' },
        { name: 'Stripe test key', save_to: join(shop, '.env'), variable: 'STRIPE_KEY' }
      ]
    })
    await expect(card()).toBeVisible({ timeout: 20_000 })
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
    await page.evaluate(() =>
      (window as unknown as { __store: { getState(): State } }).__store.getState().setOverlay(null)
    )

    // 5. A Conductor's agent, and Main itself. The strip offers Open; the box is in the agent's chat.
    void tool(worker, 'ask_for_key', {
      reason: 'To read the build logs of the last deploy.',
      keys: [{ name: 'CI token' }]
    }).catch(() => {})
    await expect.poll(() => show(main), { timeout: 20_000 }).toBe(true)
    const open = page.locator('[data-testid="approval-strip-open"]:visible')
    await expect(open).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="approval-strip-approve"]:visible')).toHaveCount(0)
    await shoot('6-conductor')
    await open.click()
    await expect(card()).toBeVisible({ timeout: 20_000 })
    await shoot('7-agent')
    void tool(main, 'ask_for_key', {
      reason: 'To see which releases are live.',
      keys: [{ name: 'Release token' }]
    }).catch(() => {})
    await expect(card().filter({ hasText: 'Release token' })).toHaveCount(1, { timeout: 20_000 })

    // 6. Closed with both open: after a restart they are open again.
    await app.close()
    ;({ app, page } = await launch())
    await expect.poll(() => show(main), { timeout: 20_000 }).toBe(true)
    await expect(card().filter({ hasText: 'Release token' })).toBeVisible({ timeout: 30_000 })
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
