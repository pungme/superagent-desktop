import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * An agent changes a stale "problems found" card by checking the findings (2026-12-26, "then the agent should be
 * able to change it no?"): supercut's real reviews #281 and #284 on a clone of the real stores (COVE_PERF_DATA),
 * their real findings, fixed in a made-up repository. The app's own tools are called as the agents would.
 * Pictures before, half checked and checked, light and dark, in CHECK_SHOTS. Every agent CLI is a stand-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CHECK_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CHECK_SHOTS')

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim()

test('an agent checks the findings and the card follows', async () => {
  test.setTimeout(480_000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cove-checkrev-')))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, join(proj, 'Sources', 'Supercut'), join(home, '.claude'), join(home, '.local', 'bin')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['claude', 'codex', 'agy']) {
    const p = join(home, '.local', 'bin', f)
    writeFileSync(p, '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.314 (Claude Code)"\nexit 0\n')
    chmodSync(p, 0o755)
  }
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const idOf = (n: number): string =>
    sql(`select c.id from chats c join workspaces w on w.id = c.workspaceId where w.name = 'supercut' and c.ticketNumber = ${n}`)

  const model = join('Sources', 'Supercut', 'EditorModel.swift')
  const windowFile = join('Sources', 'Supercut', 'EditorWindowController.swift')
  const put = (files: Record<string, string>, msg: string): string => {
    for (const [f, t] of Object.entries(files)) writeFileSync(join(proj, f), t)
    git(proj, 'add', '-A')
    git(proj, 'commit', '-q', '-m', msg)
    return git(proj, 'rev-parse', 'HEAD')
  }
  git(proj, 'init', '-q', '-b', 'main')
  put({ '.gitignore': '.worktrees/\n.superagent/\n', [model]: 'seek(to: playhead)\n', [windowFile]: 'var closedForSide = saved\n' }, 'init')
  git(proj, 'checkout', '-q', '-b', 'work')
  put({ [model]: 'seek(to: playhead)\ninstall(next.built)\n' }, 'the work')
  const cwd: Record<number, string> = {}
  for (const n of [275, 278, 279, 281, 283, 284]) {
    cwd[n] = join(proj, '.worktrees', `wt-${n}`)
    git(proj, 'worktree', 'add', '-q', '-b', `agent-${n}`, cwd[n], 'work')
  }
  const fixed = put(
    {
      [model]: 'if afterHandoff == nil { seek(to: playhead) }\neditComing = buildPending && buildIsEdit\ninstall(next.built)\n',
      [windowFile]: 'var closedForSide = openWindows.flatMap(\\.closedForSide)\n'
    },
    'Fix the review findings'
  )
  git(proj, 'checkout', '-q', 'main')
  sql(
    `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     delete from conductor_watches; delete from routines; delete from queued_sends;`
  )
  for (const [n, d] of Object.entries(cwd)) sql(`update chats set cwd='${d}', conductorClosedAt=null where id='${idOf(Number(n))}'`)
  // The re-review that took #284's place is left out: this is about a failed review nobody reviewed again.
  sql(`update chats set conductorReviewOf=null where id='${idOf(285)}'`)
  const ids = Object.fromEntries([275, 278, 279, 281, 283, 284].map((n) => [n, idOf(n)]))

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
    const ws = await page.evaluate(async () => {
      const find = async (): Promise<string | undefined> =>
        (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === 'supercut')?.id
      let id = await find()
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        if (id) break
        await window.cove.spacesSwitch(sp.id)
        id = await find()
      }
      return id!
    })
    const cards = (): Promise<Record<string, { status: string; why?: string; check?: string; review?: string; resolved?: boolean }>> =>
      page.evaluate(
        async (w) =>
          Object.fromEntries(
            (await window.cove.conductorGet(w))!.sessions.map((s) => [
              s.ticket,
              { status: s.status, why: s.stateWhy, check: s.reviewCheck, review: s.review?.state, resolved: s.review?.resolved }
            ])
          ),
        ws
      )
    const call = async (as: string, name: string, args: object): Promise<string> => {
      const res = await fetch(`${readFileSync(join(tmp, 'mcp-url.txt'), 'utf8').trim()}?ws=${ws}&chat=${as}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      })
      const t = await res.text()
      const text = JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6)).result.content[0].text as string
      console.log('TOOL', name, JSON.stringify(args).slice(0, 200), '=>\n' + text)
      return text
    }
    await page.getByTestId('sidebar-conductor-row').filter({ hasText: 'supercut' }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    const slim = page.locator('[data-testid=conductor-compact]:visible').first()
    if (await slim.isVisible()) await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const shots = async (name: string): Promise<void> => {
      await page.waitForTimeout(4_000)
      for (const [w, tag] of [[1440, ''], [900, '-narrow']] as const) {
        await size(w, 900)
        await page.waitForTimeout(500)
        for (const t of ['light', 'dark']) {
          await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
          await page.waitForTimeout(250)
          await page.screenshot({ path: join(OUT!, `desktop-${name}${tag}-${t}.png`) })
        }
      }
      await size(1440, 900)
    }
    const mainChat = (await page.evaluate((w) => window.cove.conductorGet(w), ws))!.chatId
    console.log('BEFORE', JSON.stringify(await cards()))
    expect((await cards())[281].why).toBe('review found problems')
    expect((await cards())[284].why).toBe('review found problems')
    await shots('before')

    // #283 wrote what #284 reviewed: refused. It may check #281, the review of #275's work.
    const at = { revision: fixed }
    const saw = 'Read the function at this commit and ran its two tests, both pass'
    const windowFix = { n: 1, result: 'fixed', fixed_in: fixed, file: windowFile, quote: 'openWindows.flatMap(\\.closedForSide)', evidence: saw }
    expect(await call(ids[283], 'agent_check_review', { review: 284, ...at, findings: [windowFix] })).toMatch(/cannot clear it/)
    expect(await call(ids[283], 'agent_check_review', { review: 281 })).toMatch(/1\. \[major\] Sources\/Supercut\/EditorModel\.swift:5344/)
    await call(ids[283], 'agent_check_review', {
      review: 281,
      ...at,
      findings: [
        { n: 1, result: 'open', evidence: 'Two quick Rolls still stop playback for a moment in the app' },
        { n: 2, result: 'fixed', fixed_in: fixed, file: model, quote: 'editComing = buildPending && buildIsEdit', evidence: saw }
      ]
    })
    expect((await cards())[281]).toMatchObject({ why: 'review found problems', check: expect.stringMatching(/^1 of 2 still open/) })
    await shots('half')

    await call(ids[283], 'agent_check_review', {
      review: 281,
      ...at,
      findings: [{ n: 1, result: 'fixed', fixed_in: fixed, file: model, quote: 'if afterHandoff == nil { seek(to: playhead) }', evidence: saw }]
    })
    await call(mainChat, 'conductor_check_review', { review: 284, checked_by: 278, ...at, findings: [windowFix] })
    const after = await cards()
    console.log('AFTER', JSON.stringify(after))
    expect(after[281]).toMatchObject({ why: 'review problems resolved', check: `2 of 2 fixed in ${fixed.slice(0, 8)}, not on main yet · checked by #283` })
    expect(after[284].why).toBe('review problems resolved')
    expect(after[284].check).toContain('2 minor still open')
    expect(sql(`select conductorStateWhy from chats where ticketNumber in (281, 284) and conductorReviewOf in ('${ids[275]}','${ids[283]}')`)).toBe('verdict: fail\nverdict: fail')
    await shots('after')
    // On a branch only: two sweeps pass and both cards are still there, saying so.
    await page.waitForTimeout(65_000)
    expect([(await cards())[281].status, (await cards())[284].status]).toEqual(['idle', 'idle'])

    // The fix lands: the checked reviews are finished business and close by themselves.
    git(proj, 'merge', '-q', '--ff-only', 'work')
    await expect.poll(async () => { const c = await cards(); return [c[281]?.status ?? 'closed', c[284]?.status ?? 'closed'] }, { timeout: 240_000, intervals: [3_000] }).toEqual(['closed', 'closed'])
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', tmp])
  }
})
