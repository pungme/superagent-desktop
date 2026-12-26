import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * An agent changes a stale "problems found" card by checking the findings (2026-12-26, "then the agent should be
 * able to change it no?"): supercut's real reviews #281 and #284 on a clone of the real stores (COVE_PERF_DATA),
 * their real findings, fixed in a made-up repository. The app's own tools are called as the agents would.
 * REAL_CLAUDE=<the claude binary>: #283 is that real agent, asked in plain words through the Conductor's own send
 * tool, without the name of any tool; the card has to follow what it recorded. Everybody else is a stand-in.
 * Pictures before, half checked and checked, light and dark, in CHECK_SHOTS. Every agent CLI is a stand-in.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.CHECK_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and CHECK_SHOTS')

const REAL = process.env.REAL_CLAUDE

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim()

/** The two findings of #281 in small: the queued edit is installed after the player was stopped; any build counts as an edit. */
const swift = (finish: string, coming: string): string => `import AVFoundation

final class EditorModel {
    var playhead = CMTime.zero
    var requestedRate: Float = 0
    var buildPending = false
    /// Set when the build was started by an edit (not by a window renewal, the meters or a returning file).
    var buildIsEdit = false
    /// An edit that arrived while a handoff was committed; it is installed when the handoff ends.
    var afterHandoff: Edit?
    let player = AVPlayer()

    /// A seek must not stop playback while an edit is about to replace the item.
    var editComing: Bool { ${coming} }

    func finishHandoff() {
${finish}
    }

    func seek(to time: CMTime) {
        if !editComing { stopForSeek() }
        player.seek(to: time)
    }

    private func stopForSeek() {
        requestedRate = 0
        player.pause()
    }

    private func install(_ item: AVPlayerItem) {
        player.replaceCurrentItem(with: item)
        buildPending = false
        player.rate = requestedRate
    }
}
`
const SWIFT_BUG = swift(
  '        seek(to: playhead)\n        if let next = afterHandoff {\n            afterHandoff = nil\n            install(next.built)\n        }',
  'buildPending && requestedRate != 0'
)
const SWIFT_FIXED = swift(
  '        // A waiting edit goes in while the player still runs: the seek would stop it first.\n        let waiting = afterHandoff\n        afterHandoff = nil\n        if let waiting { install(waiting.built) }\n        if waiting == nil { seek(to: playhead) }',
  'buildPending && buildIsEdit && requestedRate != 0'
)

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
  // The real one, for the one folder of #283 only, on its owner's own sign-in.
  if (REAL)
    writeFileSync(
      join(home, '.local', 'bin', 'claude'),
      `#!/bin/sh
case "$PWD" in */wt-283) unset CLAUDE_CONFIG_DIR CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY; export HOME='${process.env.HOME}' PATH='${process.env.PATH}'; exec '${REAL}' "$@";; esac
[ "$1" = --version ] && echo "2.1.314 (Claude Code)"
exit 0
`
    )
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
  put({ '.gitignore': '.worktrees/\n.superagent/\n', [model]: "import AVFoundation\n", [windowFile]: 'var closedForSide = saved\n' }, 'init')
  git(proj, 'checkout', '-q', '-b', 'work')
  put({ [model]: SWIFT_BUG }, 'Hand playback over to the new player')
  const cwd: Record<number, string> = {}
  for (const n of [275, 278, 279, 281, 283, 284]) {
    cwd[n] = join(proj, '.worktrees', `wt-${n}`)
    git(proj, 'worktree', 'add', '-q', '-b', `agent-${n}`, cwd[n], 'work')
  }
  const fixed = put(
    {
      [model]: SWIFT_FIXED,
      [windowFile]: 'var closedForSide = openWindows.flatMap(\\.closedForSide)\n'
    },
    'Fix the review findings'
  )
  git(proj, 'checkout', '-q', 'main')
  sql(
    `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     update chats set claudeSessionId=null;
     delete from conductor_watches; delete from routines; delete from queued_sends;`
  )
  for (const [n, d] of Object.entries(cwd)) sql(`update chats set cwd='${d}', conductorClosedAt=null where id='${idOf(Number(n))}'`)
  // Every other open agent is closed in this copy: their questions would push the cards out of the pictures.
  sql(`update chats set conductorClosedAt=1 where conductorClosedAt is null and ticketNumber is not null and id not in (${Object.keys(cwd).map((n) => `'${idOf(Number(n))}'`).join(',')})
       and workspaceId=(select id from workspaces where name='supercut') and id <> (select conductorChatId from workspaces where name='supercut')`)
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
    // The main process now and then collects the promise of an evaluate ("Resulting promise was garbage collected"): ask again.
    const size = async (w: number, h: number): Promise<void> => {
      for (let i = 0; ; i++) {
        try {
          return await app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y), [w, h])
        } catch (e) {
          if (i >= 4 || !/garbage collected/.test(String(e))) throw e
        }
      }
    }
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
    // The agents exactly as the phone and the iPad get them (the iOS harness's CONDUCTOR_STATES).
    const dump = async (name: string): Promise<void> =>
      writeFileSync(join(OUT!, `states-${name}.json`), JSON.stringify({ 'w-site': await page.evaluate(async (w) => (await window.cove.conductorGet(w))!.sessions, ws) }))
    const mainChat = (await page.evaluate((w) => window.cove.conductorGet(w), ws))!.chatId
    console.log('BEFORE', JSON.stringify(await cards()))
    expect((await cards())[281].why).toBe('review found problems')
    expect((await cards())[284].why).toBe('review found problems')
    await dump('before')
    await shots('before')

    if (REAL) {
      await call(mainChat, 'conductor_send_to_session', {
        ticket: 283,
        text: 'The person says: "so many session has problem found? can u check and make everything is done?" Review #281 found problems in the playhead work of #275. They may be fixed since on the branch `work` of this repository (it is not on main yet). Look at every finding in the code there, and get the card of #281 right. Change no code.'
      })
      await expect.poll(async () => (await cards())[281]?.check ?? '', { timeout: 300_000, intervals: [3_000] }).toMatch(/checked by #283/)
      await expect.poll(async () => (await cards())[283]?.status, { timeout: 120_000, intervals: [3_000] }).not.toBe('working')
      const now = (await cards())[281]
      console.log('REAL AGENT', JSON.stringify(now))
      console.log('RECORD', sql(`select value from kv where key = 'conductor.reviewChecks:${ids[281]}'`))
      console.log('SAID', sql(`select data from chat_events where chatId = '${ids[283]}' order by seq desc limit 24`))
      expect(now.why).toBe('review problems resolved')
      await shots('real-agent')
      return
    }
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
        { n: 2, result: 'fixed', fixed_in: fixed, file: model, quote: 'buildPending && buildIsEdit && requestedRate != 0', evidence: saw }
      ]
    })
    expect((await cards())[281]).toMatchObject({ why: 'review found problems', check: expect.stringMatching(/^1 of 2 still open/) })
    await dump('half')
    await shots('half')

    await call(ids[283], 'agent_check_review', {
      review: 281,
      ...at,
      findings: [{ n: 1, result: 'fixed', fixed_in: fixed, file: model, quote: 'if waiting == nil { seek(to: playhead) }', evidence: saw }]
    })
    await call(mainChat, 'conductor_check_review', { review: 284, checked_by: 278, ...at, findings: [windowFix] })
    const after = await cards()
    console.log('AFTER', JSON.stringify(after))
    expect(after[281]).toMatchObject({ why: 'review problems resolved', check: `2 of 2 fixed in ${fixed.slice(0, 8)}, not on main yet · checked by #283` })
    // Two minor points nobody settled: said in the label, never plainly resolved.
    expect(after[284].why).toBe('review has 2 minor points open')
    expect(sql(`select conductorStateWhy from chats where ticketNumber in (281, 284) and conductorReviewOf in ('${ids[275]}','${ids[283]}')`)).toBe('verdict: fail\nverdict: fail')
    // The fix is on `work` only: #275's own branch does not have it, so its card still owes it.
    expect(after[275]).toMatchObject({ review: 'needs-fixes' })
    expect(after[275].resolved).toBeUndefined()
    await shots('after')
    git(cwd[275], 'merge', '-q', '--ff-only', 'work')
    // On a branch only: two sweeps pass and both cards are still there, saying so.
    await page.waitForTimeout(65_000)
    await expect.poll(async () => (await cards())[275], { timeout: 90_000, intervals: [3_000] }).toMatchObject({ review: 'verified', resolved: true })
    await shots('author-has-it')
    expect([(await cards())[281].status, (await cards())[284].status]).toEqual(['idle', 'idle'])

    // Main goes on and #275 takes it in: that is nobody's unchecked work, its card stays clear.
    writeFileSync(join(proj, 'NOTES.md'), 'from somebody else\n')
    git(proj, 'add', '-A')
    git(proj, 'commit', '-q', '-m', 'Other work on main')
    git(cwd[275], 'merge', '-q', '--no-edit', 'main')
    await page.waitForTimeout(65_000)
    await cards()
    await page.waitForTimeout(5_000)
    expect((await cards())[275]).toMatchObject({ review: 'verified', resolved: true })
    await shots('author-took-main')

    await dump('after')
    // The fix lands: #281 has nothing open and closes by itself; #284 keeps its two open points in sight.
    git(proj, 'merge', '-q', '--no-edit', 'work')
    await expect.poll(async () => { const c = await cards(); return c[281]?.status ?? 'closed' }, { timeout: 240_000, intervals: [3_000] }).toBe('closed')
    await page.waitForTimeout(35_000)
    expect((await cards())[284]).toMatchObject({ status: 'idle', why: 'review has 2 minor points open', check: `1 of 3 fixed in ${fixed.slice(0, 8)} · checked by #278` })
    const done = (await cards())[275]
    if (done) expect(done).toMatchObject({ review: 'verified', resolved: true })
    await shots('landed')
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', tmp])
  }
})
