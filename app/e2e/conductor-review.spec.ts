import { test, expect, _electron as electron, type Page } from '@playwright/test'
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
import { execFileSync } from 'node:child_process'

/**
 * Conductor keeps worker sessions going, in the real app with a stand-in `claude`: a session that
 * stops on "want me to continue?" is sent "continue" by itself and finishes; one that needs an API
 * key is left alone and Main is told; the card shows a "nudged 1×" chip; the per-session
 * switch turns it off.
 */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
let buf = ''
let n = 0
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const text = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    n++
    const say = (t) => out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: t }] } })
    out({ type: 'assistant', message: { id: 'u' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + n + Math.random(), name: 'Read', input: { file_path: '/tmp/x' + n } }] } })
    if (text.includes('independent REVIEWER')) say(text.includes('FAILME') ? 'I built it and opened it. The header is unstyled.\\nVERDICT: fail\\nSUMMARY: Unstyled in dark mode.\\nFINDINGS: [blocker] header has no styles - shot.png - restore the css' : 'Built it, looked at light and dark.\\nVERDICT: pass\\nSUMMARY: Looks right in both.\\nNOT VERIFIED: none\\nFINDINGS: none')
    else say('Fixed the header. Done, and the tests pass.')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

let mcpUrl = ''
let wsId = ''
let mainId = ''
async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(mainId)}`,
    {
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
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { content: { text?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  return msg.result!.content.map((c) => c.text ?? '').join('\n')
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=e@x.io', '-c', 'user.name=e2e', ...args], {
    encoding: 'utf8'
  })

test('conductor verifies: a reviewer in its own worktree, pass and fail routed, caps, chips', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-review-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-review-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-review-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-review-home-'))
  const log = join(fake, 'messages.log')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  git(proj, 'init', '-q', '-b', 'main')
  git(proj, 'add', '.')
  git(proj, 'commit', '-q', '-m', 'init')
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    mcpUrl = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      return { wsId: ws.id, state: await window.cove.conductorEnable(ws.id, []) }
    })
    wsId = made.wsId
    mainId = made.state!.chatId
    type S = {
      ticket: number | null
      status: string
      review?: { state: string; verdict?: string; rounds: number; summary?: string }
    }
    const sessions = (): Promise<S[]> =>
      page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions as never, wsId)
    const sess = async (t: number): Promise<S | undefined> =>
      (await sessions()).find((s) => s.ticket === t)

    // The author: a UI change with a commit on its own branch.
    await tool('conductor_spawn_session', { task: 'Fix the header.', title: 'Fix header' })
    await expect
      .poll(async () => ((await sess(101)) as { summary?: string })?.summary, { timeout: 30_000 })
      .toContain('Fixed the header')
    // A tool-started session has no branch yet (the window cuts it on a first message): cut it now.
    const chatId = ((await sess(101)) as unknown as { chatId: string }).chatId
    const author = (await page.evaluate(
      ([c, p]) => window.cove.chatEnsureBranch(c, p, 'fix header'),
      [chatId, proj]
    ))!
    mkdirSync(join(author, 'src'), { recursive: true })
    writeFileSync(join(author, 'src', 'Header.tsx'), 'export const H = 1\n')
    git(author, 'add', '.')
    git(author, 'commit', '-q', '-m', 'header')
    // Finished, non-trivial work: Main is told to have it reviewed first, not to propose landing.
    await tool('conductor_send_to_session', { ticket: 101, text: 'Touch it up.' })
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 30_000 })
      .toContain('call conductor_review now with ticket 101')
    expect(readFileSync(log, 'utf8')).not.toContain('ready to land')

    // Review 1 fails: the chip says so, Main is told to send the findings to the author.
    const started = await tool('conductor_review', {
      ticket: 101,
      asked: 'FAILME make the header look right',
      claims: 'Fixed.',
      criteria: 'Header is styled in light and dark'
    })
    expect(started).toContain('Review 1 of Fix header started')
    expect(await tool('conductor_recall', { kind: 'promise' })).toContain('Review of Fix header')
    await expect
      .poll(async () => (await sess(101))?.review?.state, { timeout: 30_000 })
      .toBe('needs-fixes')
    expect((await sess(101))?.review?.verdict).toBe('fail')
    await expect
      .poll(() => readFileSync(log, 'utf8'), { timeout: 30_000 })
      .toContain('The reviewer\'s verdict on "Fix header" (#101): FAIL')
    expect(readFileSync(log, 'utf8')).toContain('Do not propose landing')
    // The reviewer got the brief with the person's words, in a worktree of its own.
    expect(readFileSync(log, 'utf8')).toContain('FAILME make the header look right')
    expect(git(proj, 'worktree', 'list')).toMatch(/review-/)
    // Same work, still failed: no second review until it is fixed.
    expect(await tool('conductor_review', { ticket: 101, rereview_of: 102, asked: 'x', criteria: 'y' })).toContain(
      'waiting for the fixes'
    )
    // A reviewer is never reviewed.
    expect(await tool('conductor_review', { ticket: 102, asked: 'x', criteria: 'y' })).toContain(
      'never reviewed'
    )

    // The chip shows on the agent's row.
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-main-here')).toBeVisible({ timeout: 10_000 })
    const row = page.locator('[data-testid="conductor-session"]', { hasText: 'Fix header' })
    await expect(row.getByTestId('review-chip')).toHaveText('needs fixes')

    // Fixed: ONE re-review, which passes; then the cap holds for what nobody asked for by number.
    writeFileSync(join(author, 'src', 'Header.tsx'), 'export const H = 2\n')
    git(author, 'commit', '-q', '-am', 'fix header')
    expect(
      await tool('conductor_review', {
        ticket: 101,
        rereview_of: 102,
        asked: 'make the header look right',
        criteria: 'Header is styled in light and dark'
      })
    ).toContain('Review 2 of Fix header started')
    await expect
      .poll(async () => (await sess(101))?.review?.state, { timeout: 30_000 })
      .toBe('verified')
    expect((await sess(101))?.review?.rounds).toBe(2)
    await expect(row.getByTestId('review-chip')).toHaveText('verified')
    writeFileSync(join(author, 'src', 'Header.tsx'), 'export const H = 3\n')
    git(author, 'commit', '-q', '-am', 'more')
    expect(await tool('conductor_review', { ticket: 101, rereview_of: 0, asked: 'x', criteria: 'y' })).toContain(
      'cap'
    )
    // Asked for by the review's number it still starts: no card is stuck for good (2026-12-28).
    expect(await tool('conductor_review', { ticket: 101, rereview_of: 102, asked: 'x', criteria: 'y' })).toContain(
      'Review 3 of Fix header started'
    )
    await expect.poll(async () => (await sess(101))?.review?.state, { timeout: 30_000 }).toBe('verified')

    // A check of the combined result on main: a pass.
    expect(
      await tool('conductor_review', {
        target: 'main',
        asked: 'everything works together',
        criteria: 'No regressions'
      })
    ).toContain('Review 1 of the combined result on main started')
    await expect
      .poll(async () => (await sessions()).filter((s) => s.review?.state === 'verified').length, {
        timeout: 30_000
      })
      .toBeGreaterThanOrEqual(2)
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
