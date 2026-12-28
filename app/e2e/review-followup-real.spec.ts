import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

/**
 * "so many agent said needs fixes can u check it all please" / "i have to say this all the time can we not"
 * (2026-12-28): the real open "needs fixes" cards on a clone of the real stores (COVE_PERF_DATA), with their real
 * commits and reflogs in clones of the two repositories (nothing is written to the originals). Counts how many can
 * be checked at all, what the Conductor is told and how often, then records real checks (FOLLOW_CHECKS, a JSON
 * list of conductor_check_review calls). Pictures and counts go to FOLLOW_SHOTS, named by FOLLOW_LABEL;
 * COVE_APP_OUT is the build. Every agent CLI is a stand-in and HOME is empty.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.FOLLOW_SHOTS
const LABEL = process.env.FOLLOW_LABEL ?? 'after'
const REPOS: Record<string, string> = JSON.parse(process.env.FOLLOW_REPOS ?? '{}')
const CHECKS = process.env.FOLLOW_CHECKS
/** One project's cards, and what their labels say by themselves: with real work added later in FOLLOW_EDIT, FOLLOW_NEW and FOLLOW_COMMIT (tickets). */
const LABELS_OF = process.env.FOLLOW_LABELS_OF
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA, FOLLOW_SHOTS and FOLLOW_REPOS')

const run = promisify(execFile)
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (['mcp', 'update'].includes(args[0]) || args.includes('text')) process.exit(0)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's' + process.pid, model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const t = typeof msg.message.content === 'string' ? msg.message.content : msg.message.content.map((p) => p.text || '').join('')
    fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(t) + '\\n')
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: /You are an independent REVIEWER/.test(t) && fs.existsSync(process.env.FAKE_VERDICT) ? fs.readFileSync(process.env.FAKE_VERDICT, 'utf8') : '[quiet]' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

type Row = { id: string; ws: string; path: string; ticket: number; review: number; cwd: string | null; at: number }

test('the real cards that say "needs fixes" are followed up', async () => {
  test.setTimeout(300_000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cove-follow-')))
  const [data, home, bin] = ['data', 'home', join('home', '.local', 'bin')].map((d) => join(tmp, d))
  for (const d of [data, join(home, '.claude'), bin, join(tmp, 'empty'), OUT!]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  for (const f of ['claude', 'codex', 'agy']) {
    writeFileSync(join(bin, f), FAKE)
    chmodSync(join(bin, f), 0o755)
  }
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string => execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim()
  const rows = JSON.parse(
    execFileSync('/usr/bin/sqlite3', ['-json', join(data, 'cove.db'),
      `select c.id, w.name ws, w.path path, c.ticketNumber ticket, json_extract(c.conductorReview,'$.reviewerTicket') review, c.cwd cwd, json_extract(c.conductorReview,'$.at') at
       from chats c join workspaces w on w.id = c.workspaceId where c.conductorClosedAt is null and c.archivedAt is null and json_extract(c.conductorReview,'$.state') = 'needs-fixes' order by 2, 4`], { encoding: 'utf8' }) || '[]'
  ).filter((r: Row) => !LABELS_OF || r.ws === LABELS_OF) as Row[]

  // The real commits by reference, a small checkout of each author's branch, and that branch's own reflog.
  const git = async (cwd: string, ...a: string[]): Promise<string> => (await run('git', ['-C', cwd, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 })).stdout.trim()
  sql("update chats set cwd = null, claudeSessionId = null; delete from conductor_watches; delete from routines; delete from queued_sends;")
  sql(`update workspaces set path = '${join(tmp, 'empty')}'`)
  if (process.env.FOLLOW_AGAIN) sql("delete from kv where key like 'conductor.followBatch:%' or key like 'conductor.extra%'; update kv set value = 'claude' where key = 'cove.provider'") // the stand-in speaks Claude's protocol only
  for (const name of [...new Set(rows.map((r) => r.ws))]) {
    const real = REPOS[name]
    if (!real) throw new Error(`FOLLOW_REPOS has no path for ${name}`)
    const proj = join(tmp, name)
    await run('git', ['clone', '-q', '-s', '--no-checkout', real, proj])
    const small = async (dir: string, ref: string[]): Promise<void> => {
      await git(dir, 'sparse-checkout', 'set', '--no-cone', '/README.md')
      await git(dir, 'checkout', '-q', ...ref)
    }
    const main = await git(real, 'rev-parse', 'origin/main')
    await git(proj, 'remote', 'set-url', 'origin', join(tmp, 'nowhere'))
    await git(proj, 'update-ref', 'refs/remotes/origin/main', main)
    await small(proj, ['-B', 'main', main])
    appendFileSync(join(proj, '.git', 'info', 'exclude'), '.worktrees/\n.superagent/\n')
    sql(`update workspaces set path = '${proj}' where name = '${name}'`)
    for (const r of rows.filter((x) => x.ws === name && x.cwd && existsSync(x.cwd))) {
      const [head, log] = await Promise.all([git(r.cwd!, 'rev-parse', 'HEAD'), git(r.cwd!, 'rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD')])
      const dir = join(proj, '.worktrees', basename(r.cwd!))
      await git(proj, 'worktree', 'add', '-q', '--no-checkout', '-b', `agent-${r.ticket}`, dir, head)
      await small(dir, [])
      copyFileSync(log, await git(dir, 'rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD'))
      // What git ignores in the real folder, by name only: every file here is a stand-in.
      const ignored = (await git(r.cwd!, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory')).split('\0').filter((f) => f && !/node_modules|\.next|\/build\/|\.gradle/.test(f))
      for (const f of ignored) {
        const at = join(dir, f.endsWith('/') ? join(f, 'only-here.json') : f)
        mkdirSync(join(at, '..'), { recursive: true })
        writeFileSync(at, 'a stand-in')
        // A folder of which only some kinds are ignored (pictures): this stand-in is not one of them.
        if (!(await git(dir, 'check-ignore', at).catch(() => ''))) rmSync(at)
      }
      expect(await git(dir, 'status', '--porcelain'), `#${r.ticket}`).toBe('')
      // Really uncommitted work there: the same here, in a file this small checkout has.
      if (await git(r.cwd!, '--no-optional-locks', 'status', '--porcelain')) appendFileSync(join(dir, 'README.md'), 'its own edit\n')
      sql(`update chats set cwd = '${dir}' where id = '${r.id}'`)
    }
  }

  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const log = join(tmp, 'said.log')
  const load = join(tmp, 'load.txt')
  writeFileSync(load, '1 8') // a calm Mac, whatever this one does
  writeFileSync(log, '')
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_LOAD: load, COVE_E2E_QUIET: '1', COVE_NO_GIT_FETCH: '1', COVE_USER_DATA: data, COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'), COVE_E2E_AGY_BIN: join(bin, 'agy'), FAKE_LOG: log, FAKE_VERDICT: process.env.FOLLOW_VERDICT ?? '',
      HOME: home, PATH: `${bin}:/usr/bin:/bin`, NODE_ENV: 'production'
    }
  })
  try {
    expect(home).not.toBe(homedir())
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const [k, v] of [['onboarded', '1'], ['connectionsOffered', '1'], ['sidebarCollapsed', '0']]) localStorage.setItem(`cove.${k}`, v)
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const wsIds = JSON.parse(execFileSync('/usr/bin/sqlite3', ['-json', join(data, 'cove.db'), 'select name, id, conductorChatId main, spaceId space from workspaces where conductorChatId is not null'], { encoding: 'utf8' })) as { name: string; id: string; main: string; space: string | null }[]
    const wsOf = (name: string): (typeof wsIds)[number] => wsIds.find((w) => w.name === name)!
    const call = async (name: string, tool: string, args: object): Promise<string> => {
      const w = wsOf(name)
      const res = await fetch(`${readFileSync(join(tmp, 'mcp-url.txt'), 'utf8').trim()}?ws=${w.id}&chat=${w.main}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } })
      })
      const t = await res.text()
      return JSON.parse(t.startsWith('{') ? t : t.split('\n').find((l) => l.startsWith('data: '))!.slice(6)).result.content[0].text as string
    }
    type Rv = { state: string; phase?: string; resolved?: boolean; minorOpen?: number } | undefined
    const word = (v: Rv): string =>
      !v ? 'none' : v.resolved ? (v.minorOpen ? 'minor open' : 'fixes checked') : v.phase === 'checking' ? 'checking fixes' : v.phase === 'fixing' ? 'being fixed' : v.state
    const chips = async (): Promise<Record<string, string>> => {
      const all: Record<string, string> = {}
      for (const name of new Set(rows.map((r) => r.ws))) {
        const got = await page.evaluate(async (id) => (await window.cove.conductorGet(id))!.sessions.map((s) => [s.ticket, s.status, s.review] as const), wsOf(name).id)
        for (const [t, status, rv] of got) if (rows.some((r) => r.ws === name && r.ticket === t)) all[`${name}#${t}`] = status === 'closed' ? 'closed' : word(rv as Rv)
      }
      return all
    }
    const tally = (o: Record<string, string>): Record<string, number> => Object.values(o).reduce<Record<string, number>>((n, v) => ((n[v] = (n[v] ?? 0) + 1), n), {})
    const told = (): string[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string).filter((t) => t.includes('Review findings to settle'))
    const report: Record<string, unknown> = { label: LABEL, cards: rows.length }

    const start = await chips()
    report.chipsAtStart = tally(start)
    const can: Record<string, string> = {}
    for (const r of rows) {
      const t = await call(r.ws, 'conductor_check_review', { review: r.review })
      can[`${r.ws}#${r.ticket}`] = /^#\d+ found \d+ problems? in [0-9a-f]{8}:/.test(t) ? 'checkable' : /^#\d+ found \d+ problems?:/.test(t) ? 'listed, reviewed version unknown' : t.split('\n')[0].slice(0, 130)
    }
    report.checkable = tally(can)
    report.perCard = can
    const show = async (name: string): Promise<void> => {
      const w = wsOf(name)
      if (w.space) await page.evaluate((s) => window.cove.spacesSwitch(s), w.space)
      await page.getByTestId('sidebar-conductor-row').filter({ hasText: name }).first().locator('.sidebar-conductor-name').click()
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, { timeout: 30_000 })
    }
    const shots = async (name: string): Promise<void> => {
      for (const t of ['light', 'dark']) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(400)
        await page.screenshot({ path: join(OUT!, `${LABEL}-${name}-${t}.png`) })
      }
    }
    await show(LABELS_OF ?? 'opencrew')
    await page.waitForTimeout(2_000)
    if (LABELS_OF) {
      report.labelsAtStart = start
      await page.waitForTimeout(8_000)
      report.labelsAfter = await chips()
      const cleared = page.locator('[data-testid=review-chip]:visible', { hasText: 'fixes checked' })
      if (await cleared.count()) await cleared.nth(2).evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await shots('labels')
      if (CHECKS) {
        const answers: string[] = []
        for (const c of JSON.parse(readFileSync(CHECKS, 'utf8')) as { ws: string; args: object }[]) answers.push(await call(c.ws, 'conductor_check_review', c.args))
        report.answers = answers
        await page.waitForTimeout(3_000)
        report.labelsAfterChecks = await chips()
        await shots('checked')
      }
      // A card whose review named no finding (FOLLOW_AGAIN): its new review starts by itself; FOLLOW_VERDICT is what that says.
      const AGAIN = process.env.FOLLOW_AGAIN
      if (AGAIN) {
        const one = async (): Promise<{ chip: string; review?: { state: string; rounds: number; reviewerTicket?: number } }> =>
          await page.evaluate(async ([id, t]) => {
            const s = (await window.cove.conductorGet(id))!.sessions.find((x) => x.ticket === Number(t))!
            const { state, rounds, reviewerTicket, newer, unverified } = s.review as never
            return { status: s.status, review: { state, rounds, reviewerTicket, newer, unverified } } as never
          }, [wsOf(LABELS_OF).id, AGAIN])
        report.againBefore = await one()
        const row = page.locator('.cr-card, .cr-row, [data-testid=conductor-session]').filter({ hasText: `#${AGAIN}` }).first()
        const look = async (name: string): Promise<void> => {
          await row.scrollIntoViewIfNeeded()
          await row.hover()
          await page.waitForTimeout(900)
          await shots(name)
        }
        await look('again-before')
        const was = (report.againBefore as { review: { reviewerTicket: number } }).review.reviewerTicket
        await expect.poll(async () => (await one()).review?.reviewerTicket, { timeout: 100_000, intervals: [2_000] }).not.toBe(was)
        await expect.poll(async () => (await one()).review?.state, { timeout: 60_000, intervals: [2_000] }).not.toBe('reviewing')
        report.againAfter = await one()
        await look('again-after')
        await page.mouse.move(700, 60)
        await page.waitForTimeout(700)
        await shots('again-card')
        const got = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string)
        const briefs = got.filter((t) => /You are an independent REVIEWER/.test(t))
        report.reviewsStarted = briefs.length
        writeFileSync(join(OUT!, `${LABEL}-brief.txt`), briefs.join('\n\n=====\n\n'))
        writeFileSync(join(OUT!, `${LABEL}.json`), JSON.stringify(report, null, 2))
        console.log(JSON.stringify(report, null, 2))
        return
      }
      const dirOf = (t: string): string => join(tmp, LABELS_OF, '.worktrees', basename(rows.find((r) => r.ticket === Number(t))!.cwd!))
      const [edit, fresh, own] = [process.env.FOLLOW_EDIT, process.env.FOLLOW_NEW, process.env.FOLLOW_COMMIT]
      if (edit) appendFileSync(join(dirOf(edit), 'README.md'), 'an edit nobody looked at\n')
      if (fresh) writeFileSync(join(dirOf(fresh), 'new.ts'), 'a file nobody looked at\n')
      if (own) {
        appendFileSync(join(dirOf(own), 'README.md'), 'a commit nobody looked at\n')
        await git(dirOf(own), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'nobody looked at this')
      }
      // Looked at once a minute, and shown with the look after it.
      await page.waitForTimeout(62_000)
      await chips()
      await page.waitForTimeout(8_000)
      report.labelsWithNewWork = await chips()
      const said: Record<string, string> = {}
      for (const t of [edit, fresh, own].filter(Boolean)) said[`#${t}`] = (await call(LABELS_OF, 'conductor_check_review', { review: rows.find((r) => r.ticket === Number(t))!.review })).split('\n').at(-1)!
      report.said = said
      await shots('new-work')
      writeFileSync(join(OUT!, `${LABEL}.json`), JSON.stringify(report, null, 2))
      console.log(JSON.stringify(report, null, 2))
      return
    }
    // Two sweeps, so that a second message would show.
    await page.waitForTimeout(Number(process.env.FOLLOW_WAIT_MS) || 65_000)
    report.messagesToConductors = told().length
    report.cardsNamed = told().map((t) => /settle: (\d+)/.exec(t)?.[1])
    report.chipsAfterSweeps = tally(await chips())
    // Without the state block the app puts in front of every message to a Conductor.
    writeFileSync(join(OUT!, `${LABEL}-messages.txt`), told().map((t) => t.slice(t.indexOf('[Superagent] Review findings'))).join('\n\n=====\n\n'))
    // A card with no news yet: its agent was resumed and spoke a moment ago (two minutes of rest first).
    report.leftOut = Object.entries(await chips()).filter(([, v]) => v === 'needs-fixes').map(([k]) => {
      const id = rows.find((r) => `${r.ws}#${r.ticket}` === k)!.id
      return `${k}: last words ${Math.round(Date.now() / 1000 - Number(sql(`select max(ts) from chat_events where chatId = '${id}' and kind = 'assistant'`)) / 1000)} s ago`
    })
    await page.locator('[data-testid=review-chip]:visible').first().scrollIntoViewIfNeeded()
    await shots('list')

    if (CHECKS) {
      const answers: string[] = []
      for (const c of JSON.parse(readFileSync(CHECKS, 'utf8')) as { ws: string; args: object }[]) answers.push(await call(c.ws, 'conductor_check_review', c.args))
      report.recorded = answers.map((a) => a.split('\n')[0])
      await page.waitForTimeout(3_000)
      const end = await chips()
      report.chipsAfterChecks = tally(end)
      report.perCardAfterChecks = end
      const chip = page.locator('[data-testid=review-chip]:visible', { hasText: 'fixes checked' }).first()
      if (await chip.count()) await chip.scrollIntoViewIfNeeded()
      await shots('checked')
      report.messagesAfterChecks = told().length
      // One review past the cap, only where the findings cannot be checked off one by one, and only one at a time.
      const again = async (ticket: number, review: number): Promise<string> =>
        (await call('opencrew', 'conductor_review', { ticket, rereview_of: review, asked: 'Own photo in sign-up', criteria: 'Each point of the last review holds' })).slice(0, 130)
      // On a busy Mac first: two at once, the first is held and the second waits for it.
      writeFileSync(load, '1000 8')
      const heard = readFileSync(log, 'utf8').length
      report.busyReviews = await Promise.all([again(488, 507), again(511, 516)])
      await page.waitForTimeout(3_000)
      report.briefsSentWhileBusy = readFileSync(log, 'utf8').length - heard
      writeFileSync(load, '1 8')
      report.oneMoreReview = [await again(517, 548), await again(343, 376)]
    }
    writeFileSync(join(OUT!, `${LABEL}.json`), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
  } finally {
    await app.close().catch(() => undefined)
    execFileSync('rm', ['-rf', tmp])
  }
})
