import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Finished reviewers close by themselves (2026-12-25, "it all says problem found"): a clone of the real
 * stores (COVE_PERF_DATA) with supercut's open reviewers, each in a made-up copy on its author's commits,
 * which a made-up main has squashed and moved past (what the real folders look like). They all go without a
 * word from anybody. OWN=279,281 gives those reviewers a commit of their own, EDITS=278 an unsaved edit:
 * they stay. AUTHOR_OPEN=275,268 opens those authors again, their work not landed: a failed review of theirs
 * stays red unless a re-review took its place. TAP=1 then asks "Close the old reviews #278 and #279?"
 * in Main's own words, clicks Close anyway and calls the app's own close tool: nothing goes, because the
 * question did not say what they hold. The question the tool hands over is posted and clicked: both go.
 * EXPECT_OPEN is how many are left (the build before the fix: all of them). Pictures of the
 * list, the narrow list and the chat's refusal line, light and dark, in CLOSE_SHOTS. Every agent CLI is a
 * stand-in and every folder a scratch one.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CLOSE_SHOTS
const TAG = process.env.CLOSE_TAG ?? 'after'
const PROJECT = process.env.REVIEW_PROJECT ?? 'supercut'
const list = (v?: string): number[] => (v ?? '').split(',').filter(Boolean).map(Number)
const OWN = list(process.env.OWN)
const EDITS = list(process.env.EDITS)
const AUTHOR_OPEN = list(process.env.AUTHOR_OPEN)

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CLOSE_SHOTS')

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' })

/** Says nothing to anybody, except the one question TAP asks for in Main. */
const ASK = {
  question: 'Close the old reviews #278 and #279?',
  multiple: false,
  options: [{ label: 'Keep them open' }, { label: 'Close anyway', hint: 'Their folders and branches stay for now' }]
}
const CLAUDE = `#!${process.execPath}
if (process.argv[2] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (!process.argv.includes('stream-json')) process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.type !== 'user') continue
    const text = JSON.stringify(m.message.content)
    if (!/old reviews next|What do they hold|Close anyway/.test(text)) process.exit(0)
    out({ type: 'system', subtype: 'init', session_id: 's-main', model: 'claude-opus-5-5', tools: [] })
    const say = text.includes('Close anyway') ? 'On it.' : text.includes('What do they hold') ? require('fs').readFileSync(process.env.HOME + '/ask.txt', 'utf8') : ${JSON.stringify('Two reviews are left over.\n\n```ask\n' + JSON.stringify(ASK) + '\n```')}
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: say }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

test('finished reviewers close by themselves', async () => {
  test.setTimeout(480_000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cove-revclose-')))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude'), join(home, '.local', 'bin')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['claude', 'codex', 'agy']) {
    const p = join(home, '.local', 'bin', f)
    writeFileSync(p, f === 'claude' ? CLAUDE : '#!/bin/sh\nexit 0\n')
    chmodSync(p, 0o755)
  }
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' })
  const rows = sql(
    `select c.id || '|' || c.ticketNumber from chats c join workspaces w on w.id = c.workspaceId
      where w.name = '${PROJECT}' and c.conductorClosedAt is null and c.conductorReviewOf is not null and c.conductorState = 'done'`
  )
    .trim()
    .split('\n')
    .map((l) => l.split('|'))
  expect(rows.length).toBeGreaterThan(0)

  git(proj, 'init', '-q', '-b', 'main')
  const put = (cwd: string, text: string, msg: string): void => {
    writeFileSync(join(cwd, 'a.txt'), text)
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', msg)
  }
  writeFileSync(join(proj, '.gitignore'), '.worktrees/\n.superagent/\n')
  put(proj, 'a\n', 'init')
  git(proj, 'checkout', '-q', '-b', 'author')
  put(proj, 'the work\n', 'the author made this')
  git(proj, 'checkout', '-q', 'main')
  put(proj, 'the work, squashed, and main moved on\n', 'The work (squashed)')
  sql(
    `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     delete from conductor_watches; delete from routines; delete from queued_sends;`
  )
  for (const t of AUTHOR_OPEN)
    sql(`update chats set conductorClosedAt = null where ticketNumber = ${t} and workspaceId = (select id from workspaces where name = '${PROJECT}')`)
  for (const [id, t] of rows) {
    const wt = join(proj, '.worktrees', `wt-${t}`)
    git(proj, 'worktree', 'add', '-q', '-b', `review-${t}`, wt, 'author')
    if (OWN.includes(Number(t))) put(wt, 'the reviewer made this\n', 'its own')
    if (EDITS.includes(Number(t))) writeFileSync(join(wt, 'a.txt'), 'an edit nobody saved\n')
    sql(`update chats set cwd='${wt}' where id='${id}'`)
  }

  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(home, '.local', 'bin', 'claude'),
      COVE_E2E_AGY_BIN: join(home, '.local', 'bin', 'agy'),
      HOME: home,
      PATH: `${join(home, '.local', 'bin')}:/usr/bin:/bin`,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y), [w, h])
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    mkdirSync(OUT!, { recursive: true })
    const ws = await page.evaluate(async (name) => {
      const find = async (): Promise<string | undefined> =>
        (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === name)?.id
      let id = await find()
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        if (id) break
        await window.cove.spacesSwitch(sp.id)
        id = await find()
      }
      return id!
    }, PROJECT)
    const ids = rows.map((r) => r[0])
    const open = (): Promise<{ t: number | null; why?: string }[]> =>
      page.evaluate(
        async ([w, want]) =>
          (await window.cove.conductorGet(w as string))!.sessions
            .filter((s) => s.status !== 'closed' && (want as string[]).includes(s.chatId))
            .map((s) => ({ t: s.ticket, why: s.stateWhy })),
        [ws, ids] as const
      )
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    const left = Number(process.env.EXPECT_OPEN ?? OWN.length + EDITS.length)
    // Two sweeps (20 s after the start, then every 30 s): long enough for "nothing closed" to mean it.
    if (left === rows.length) await page.waitForTimeout(65_000)
    else await expect.poll(async () => (await open()).length, { timeout: 300_000 }).toBe(left)
    console.log('OPEN', TAG, rows.length, '->', JSON.stringify(await open()))
    expect((await open()).length).toBe(left)

    const compact = page.locator('[data-testid=conductor-compact]:visible').first()
    if (await compact.isVisible()) await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const refusal = page.locator('[data-testid=receipt-refusals], [data-testid=receipt-failed]')
    const shots = async (name: string): Promise<void> => {
      for (const t of ['light', 'dark']) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${t}.png`) })
      }
    }
    // The chat at the turn whose closes were refused.
    const box = page.locator('.easy-scroll:visible').first()
    for (let i = 0; i < 30 && !(await refusal.count()); i++) {
      await box.hover()
      await page.mouse.wheel(0, -500)
      await page.waitForTimeout(150)
    }
    console.log('REFUSALS', TAG, JSON.stringify(await refusal.allInnerTexts()))
    await page.waitForTimeout(5000)
    console.log('SIDEBAR', TAG, (await page.getByTestId('sidebar-conductor-row').filter({ hasText: PROJECT }).first().innerText()).replace(/\s+/g, ' '))
    // Scrolled by hand, or the chat goes back to its newest message.
    await box.hover()
    await page.mouse.wheel(0, 20_000)
    await page.waitForTimeout(400)
    await shots('list')
    for (let i = 0; i < 40; i++) {
      const y = (await refusal.last().boundingBox().catch(() => null))?.y ?? -1
      if ((await refusal.count()) && y > 250) break
      await page.mouse.wheel(0, -120)
      await page.waitForTimeout(80)
    }
    await shots('refusals')
    await size(900, 800)
    await page.waitForTimeout(600)
    await shots('narrow')

    if (process.env.TAP) {
      await size(1440, 900)
      const main = (await page.evaluate((w) => window.cove.conductorGet(w), ws))!.chatId
      const tool = async (n: number): Promise<string> => {
        const res = await fetch(`${readFileSync(join(tmp, 'mcp-url.txt'), 'utf8').trim()}?ws=${ws}&chat=${main}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'conductor_close_session',
              arguments: { ticket: n, how: 'keep', unsaved_ok: true, person_quote: 'Close anyway' }
            }
          })
        })
        const t = await res.text()
        const line = t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6)
        return JSON.parse(line).result.content[0].text
      }
      const input = page.locator('textarea.easy-input:visible').first()
      const sendAndClick = async (message: string, question: string, tag: string): Promise<void> => {
        await input.fill(message)
        await input.press('Enter')
        await expect(page.getByText(question).last()).toBeVisible({ timeout: 60_000 })
        await page.waitForTimeout(1_500)
        await shots(`${tag}-question`)
        await page.getByRole('button', { name: /Close anyway/ }).last().click()
        await page.waitForTimeout(4_000)
      }
      await sendAndClick('What about the old reviews next?', ASK.question, 'own')
      const first = { 278: await tool(278), 279: await tool(279), 281: await tool(281) }
      console.log('TOOL first', JSON.stringify(first, null, 1))
      expect(first[278]).toMatch(/^Not closed: Not finished: unsaved work/)
      expect(first[279]).toMatch(/^Not closed: Not finished: unmerged work/)
      expect(first[281]).toMatch(/^Not closed: .*found problems/)
      await page.waitForTimeout(2_000)
      await shots('own-tapped')
      const spec = JSON.parse(/\{.*\}/.exec(first[279])![0]) as { question: string }
      expect(spec.question).toMatch(/#278 \(unsaved work.*#279 \(unmerged work/)
      writeFileSync(join(home, 'ask.txt'), '```ask\n' + JSON.stringify(spec) + '\n```')
      await sendAndClick('What do they hold?', spec.question.split('?')[0], 'told')
      const second = { 278: await tool(278), 279: await tool(279) }
      console.log('TOOL second', JSON.stringify(second))
      for (const t of Object.values(second)) expect(t).toMatch(/^Closed/)
      expect(git(join(proj, '.worktrees', 'wt-278'), 'status', '--porcelain')).toContain('a.txt')
      expect(git(proj, 'log', '-1', '--format=%s', 'review-279').trim()).toBe('its own')
      await page.waitForTimeout(3_000)
      await shots('told-tapped')
    }
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', tmp])
  }
})
