import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * The Builds tab (shared/builds.ts) on a clone of the real stores (COVE_PERF_DATA): Superagent's own three
 * repositories as GitHub answers now (BUILDS_REPOS=<folder with them>, read only, copied), and made-up ones for what
 * cannot be waited for: a running and a failed release, many repositories, long titles, offline, a project that
 * ships nothing. Every agent CLI is a stand-in. Pictures, light and dark, in BUILDS_SHOTS.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.BUILDS_SHOTS
const REPOS = process.env.BUILDS_REPOS
test.skip(!DATA || !OUT || !REPOS, 'set COVE_PERF_DATA, BUILDS_REPOS and BUILDS_SHOTS')

const NOW = Date.now()
const HOUR = 3_600_000
const iso = (ms: number): string => new Date(ms).toISOString()
const git = (cwd: string, at: number, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: iso(at), GIT_COMMITTER_DATE: iso(at) }
  }).trim()

const REAL_GH = DATA
  ? execFileSync('/bin/sh', ['-c', 'command -v gh || echo "$HOME/.local/bin/gh"'], {
      encoding: 'utf8'
    }).trim()
  : ''
/** `gh`: the made-up repositories from their files, the real ones from the real one; nothing while offline. */
const GH = (fixtures: string): string => `#!${process.execPath}
const fs = require('fs'), { spawnSync } = require('child_process')
const F = ${JSON.stringify(fixtures)}, args = process.argv.slice(2), all = args.join(' ')
fs.appendFileSync(F + '/calls.txt', all.replace(/\\s+/g, ' ').slice(-160) + '\\n')
if (fs.existsSync(F + '/offline')) { console.error('error connecting to api.github.com'); process.exit(1) }
const name = (all.match(/repos\\/studio\\/([\\w-]+)/) || (all.includes('owner=studio') && all.match(/name=([\\w-]+)/)) || [])[1]
if (!name) {
  const r = spawnSync(${JSON.stringify(REAL_GH)}, args, { env: { ...process.env, HOME: ${JSON.stringify(process.env.HOME)} } })
  fs.writeSync(1, r.stdout || ''); process.exit(r.status ?? 1)
}
// Repositories GitHub only half answers about: their releases, not their runs or Xcode Cloud's results.
if (name.startsWith('half-') && /\\/runs\\?|checkSuites/.test(all)) process.exit(1)
const f = JSON.parse(fs.readFileSync(F + '/' + name + '.json', 'utf8'))
const say = (o) => console.log(JSON.stringify(o))
if (all.includes('/jobs')) say({ jobs: f.jobs || [] })
else if (all.includes('/runs?')) say({ workflow_runs: f.runs || [] })
else if (all.includes('checkSuites')) say({ data: { repository: { object: { history: { pageInfo: { hasNextPage: false }, nodes: f.archives || [] } } } } })
else say({ data: { repository: { viewerPermission: 'ADMIN', ref: { target: { oid: f.tip } }, releases: { nodes: f.releases || [] } } } })
`

interface Made {
  releases?: { v: string; pre?: boolean; hoursAgo: number; files?: string[] }[]
  after?: string[]
  running?: { v: string; minAgo: number }
  failed?: string
  ios?: 'failed' | 'running'
}
function make(root: string, fixtures: string, name: string, m: Made): void {
  const d = join(root, name)
  mkdirSync(join(d, '.github/workflows'), { recursive: true })
  git(d, NOW, 'init', '-q', '-b', 'main')
  git(d, NOW, 'remote', 'add', 'origin', `https://github.com/studio/${name}.git`)
  if (m.ios) writeFileSync(join(d, 'project.yml'), 'name: App\n')
  else writeFileSync(join(d, '.github/workflows/release.yml'), 'name: Release\n')
  git(d, NOW - 900 * HOUR, 'add', '-A')
  const commit = (title: string, hoursAgo: number): string => {
    git(d, NOW - hoursAgo * HOUR, 'commit', '-q', '--allow-empty', '-m', title)
    return git(d, NOW, 'rev-parse', 'HEAD')
  }
  commit('Start', 900)
  const releases = (m.releases ?? []).map((r) => {
    const sha = commit(`Release ${r.v}`, r.hoursAgo)
    return { ...r, sha }
  })
  const run = (
    id: number,
    sha: string,
    title: string,
    start: number,
    min: number,
    conclusion: string | null
  ): object => ({
    id,
    status: conclusion ? 'completed' : 'in_progress',
    conclusion,
    head_sha: sha,
    display_title: title,
    event: 'push',
    run_started_at: iso(start),
    updated_at: iso(start + min * 60_000),
    html_url: `https://github.com/studio/${name}/actions/runs/${id}`
  })
  const runs = releases
    .map((r, i) => run(i + 1, r.sha, `Release ${r.v}`, NOW - r.hoursAgo * HOUR, 22 + i, 'success'))
    .reverse()
  const step = (n: string, status: string, conclusion: string | null = null): object => ({
    name: n,
    status,
    conclusion
  })
  const ok = (n: string): object => step(n, 'completed', 'success')
  let jobs: object[] = []
  if (m.failed || m.running) (m.after ?? []).slice(0, 3).forEach((t, i) => commit(t, 3 - i * 0.2))
  if (m.failed) {
    runs.unshift(
      run(90, commit(`Release ${m.failed}`, 2), `Release ${m.failed}`, NOW - 2 * HOUR, 6, 'failure')
    )
    jobs = [
      {
        name: 'release',
        status: 'completed',
        conclusion: 'failure',
        steps: [ok('Set up job'), ok('Run npm ci'), step('Run npm test', 'completed', 'failure')]
      }
    ]
  }
  if (m.running) {
    runs.unshift(
      run(
        91,
        commit(`Release ${m.running.v}`, 0.3),
        `Release ${m.running.v}`,
        NOW - m.running.minAgo * 60_000,
        0,
        null
      )
    )
    jobs = [
      {
        name: 'release',
        status: 'in_progress',
        conclusion: null,
        steps: [
          ok('Set up job'),
          ok('Run npm ci'),
          ok('Run npm run typecheck'),
          ok('Run npm test'),
          step('Build, sign, notarize, publish', 'in_progress')
        ]
      },
      { name: 'windows', status: 'queued', conclusion: null, steps: [] }
    ]
  }
  let archives: object[] = []
  if (m.ios) {
    const arch = (
      oid: string,
      status: string,
      conclusion: string | null,
      start: number
    ): object => ({
      oid,
      checkSuites: {
        nodes: [
          {
            app: { slug: 'xcode-cloud' },
            checkRuns: {
              nodes: [
                {
                  name: 'App | Default | Archive - iOS',
                  status,
                  conclusion,
                  startedAt: iso(start),
                  completedAt: conclusion ? iso(start + 6 * 60_000) : null,
                  detailsUrl: 'https://appstoreconnect.apple.com/'
                }
              ]
            }
          }
        ]
      }
    })
    const good = [
      'Release the new onboarding for TestFlight',
      'Bigger buttons on small phones',
      'Release faster sync for TestFlight'
    ].map((t, i) =>
      arch(commit(t, 60 - i * 20), 'COMPLETED', 'SUCCESS', NOW - (60 - i * 20) * HOUR)
    )
    const last = commit((m.after ?? ['Work'])[0], 1)
    archives = [
      arch(
        last,
        ...((m.ios === 'failed' ? ['COMPLETED', 'FAILURE'] : ['IN_PROGRESS', null]) as [
          string,
          string | null
        ]),
        NOW - (m.ios === 'failed' ? HOUR : 3 * 60_000)
      ),
      ...good.reverse()
    ]
  } else
    (m.after ?? [])
      .slice(m.failed || m.running ? 3 : 0)
      .forEach((t, i) => commit(t, 0.2 - i * 0.001))
  writeFileSync(
    join(fixtures, `${name}.json`),
    JSON.stringify({
      tip: git(d, NOW, 'rev-parse', 'HEAD'),
      runs,
      jobs,
      archives,
      releases: releases
        .map((r) => ({
          tagName: `v${r.v}`,
          isPrerelease: !!r.pre,
          isDraft: false,
          publishedAt: iso(NOW - r.hoursAgo * HOUR),
          url: `https://github.com/studio/${name}/releases/tag/v${r.v}`,
          tagCommit: { oid: r.sha },
          releaseAssets: { nodes: (r.files ?? []).map((n) => ({ name: n })) }
        }))
        .reverse()
    })
  )
}

const LONG =
  'Keep the whole conversation in place when a very long answer arrives while somebody is reading further up, on every window size and also in split view with four conversations'
const WORK = [
  LONG,
  'Search finds words with accents',
  'Drag a picture into the message box',
  'The sidebar remembers its width',
  'Fewer wake-ups on battery',
  'Export as PDF',
  'Undo after deleting a card',
  'Right-click opens the menu where you clicked'
]

test('the Builds tab: real repositories, made-up ones, and none where nothing ships', async () => {
  test.setTimeout(150_000)
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cove-builds-')))
  const [data, home, fix, sa, studio, many, half, handbook, empty] = [
    'data',
    'home',
    'fix',
    'superagent',
    'studio',
    'many',
    'half',
    'handbook',
    'empty'
  ].map((d) => join(tmp, d))
  const bin = join(home, '.local', 'bin')
  for (const d of [data, bin, fix, sa, studio, many, half, handbook, empty])
    mkdirSync(d, { recursive: true })
  for (const f of ['claude', 'codex', 'agy', 'gh']) {
    writeFileSync(join(bin, f), f === 'gh' ? GH(fix) : '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, f), 0o755)
  }
  for (const r of ['superagent-desktop', 'superagent-ios', 'superagent-relay']) {
    const from = realpathSync(join(REPOS!, r))
    const src = git(from, NOW, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', src, join(sa, r)])
    git(
      join(sa, r),
      NOW,
      'fetch',
      '-q',
      src,
      '+refs/remotes/origin/main:refs/remotes/origin/main',
      '+refs/tags/*:refs/tags/*'
    )
    git(join(sa, r), NOW, 'remote', 'set-url', 'origin', `https://github.com/pungme/${r}.git`)
  }
  const mac = ['Studio.dmg']
  const betas = [1, 2, 3, 4].map((n) => ({
    v: `3.2.0-beta.${n}`,
    pre: true,
    hoursAgo: 120 - n * 20,
    files: mac
  }))
  make(studio, fix, 'studio-mac', {
    releases: [{ v: '3.1.0', hoursAgo: 300, files: mac }, ...betas],
    after: WORK,
    running: { v: '3.2.0-beta.5', minAgo: 9 }
  })
  make(studio, fix, 'studio-windows', {
    releases: [
      { v: '3.0.9', hoursAgo: 400, files: ['Studio-Setup.exe'] },
      { v: '3.1.0', hoursAgo: 280, files: ['Studio-Setup.exe'] }
    ],
    after: WORK.slice(1, 6),
    failed: '3.1.1'
  })
  make(studio, fix, 'studio-ios', { ios: 'failed', after: ['Dark icons on the home screen'] })
  make(half, fix, 'half-mac', { releases: [{ v: '3.1.0', hoursAgo: 30, files: mac }] })
  make(half, fix, 'half-ios', { ios: 'failed', after: ['Dark icons on the home screen'] })
  for (let i = 1; i <= 14; i++)
    if (i % 2)
      make(many, fix, `a-rather-long-service-name-${i}`, {
        releases: [{ v: `1.${i}.0`, hoursAgo: 24 * i }],
        after: WORK.slice(0, i % 4)
      })
    else {
      const d = join(many, `library-${i}`)
      mkdirSync(d)
      git(d, NOW, 'init', '-q', '-b', 'main')
      git(d, NOW, 'remote', 'add', 'origin', `https://github.com/studio/library-${i}.git`)
      git(d, NOW, 'commit', '-q', '--allow-empty', '-m', 'Start')
    }
  git(handbook, NOW, 'init', '-q', '-b', 'main')
  git(handbook, NOW, 'remote', 'add', 'origin', 'https://github.com/studio/handbook.git')
  git(handbook, NOW, 'commit', '-q', '--allow-empty', '-m', 'First chapter')

  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const ws = sql(
    "select id from workspaces where name = 'superagent' order by conductorChatId is null limit 1"
  )
  sql(`update chats set provider='claude', claudeSessionId=null, cwd=null;
    update chats set conductorClosedAt=1 where conductorParentId is not null and conductorClosedAt is null;
    update workspaces set path='${empty}'; update workspaces set path='${sa}' where id='${ws}';
    delete from conductor_watches; delete from routines; delete from queued_sends; delete from kv where key like 'builds.%';`)
  for (const [id, path] of [
    ['Studio', studio],
    ['Many repos', many],
    ['Half answered', half],
    ['Handbook', handbook]
  ])
    sql(
      `insert into workspaces (id, groupId, name, path, position, kind, spaceId) select 'e2e-${id}', groupId, '${id}', '${path}', -1, 'app', spaceId from workspaces where id='${ws}'`
    )

  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_MCP_URL_FILE: join(tmp, 'mcp-url.txt'),
      COVE_E2E_CLAUDE_BIN: join(bin, 'claude'),
      COVE_E2E_AGY_BIN: join(bin, 'agy'),
      HOME: home,
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      NODE_ENV: 'production'
    }
  })
  try {
    const page: Page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered']) localStorage.setItem(k, '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setSize(a, b), [
        w,
        h
      ] as const)
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.evaluate(async (id) => {
      const st = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of st.spaces) {
        if ((await window.cove.storeTree()).flatMap((g) => g.workspaces).some((x) => x.id === id))
          return
        await window.cove.spacesSwitch(sp.id)
      }
    }, ws)
    const url = readFileSync(join(tmp, 'mcp-url.txt'), 'utf8').trim()
    const call = async (name: string, args: object): Promise<string> => {
      const res = await fetch(`${url}?ws=${ws}`, {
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
      const t = await res.text()
      return JSON.parse(
        t.startsWith('{')
          ? t
          : t
              .split('\n')
              .find((l) => l.startsWith('data: '))!
              .slice(6)
      ).result.content[0].text
    }
    mkdirSync(OUT!, { recursive: true })
    const shots = async (name: string): Promise<void> => {
      for (const t of ['light', 'dark']) {
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), t)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT!, `mac-${name}-${t}.png`) })
      }
    }
    const tab = (): Locator => page.locator('.desk-tabs:visible [data-board-view=builds]')
    const panel = (): Locator => page.locator('[data-testid=builds-panel]:visible')

    // The real one, asked as an agent would first: the page is then known, and shown by name.
    const text = await call('app_builds', { project: 'superagent' })
    console.log(text)
    expect(text).toContain('superagent-ios')
    expect(text).not.toContain('superagent-relay')
    await call('app_open_view', { view: 'builds', project: 'superagent' })
    await expect(panel()).toContainText('iPhone app', { timeout: 30_000 })
    await shots('superagent')

    await call('app_open_view', { view: 'builds', project: 'Studio' })
    await expect(panel().getByTestId('builds-running')).toContainText('min left', {
      timeout: 30_000
    })
    await expect(panel().getByTestId('builds-failed')).toHaveCount(2)
    await shots('studio')
    await size(860, 700)
    await panel()
      .getByRole('button', { name: /^Show \d+ more/ })
      .first()
      .click()
      .catch(() => undefined)
    await panel().getByRole('button', { name: 'Earlier builds' }).first().click()
    await shots('studio-narrow')
    const wide = await panel().evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(wide).toBeLessThanOrEqual(0)
    await size(1440, 900)

    // GitHub gone: the icon and the page stay, and it says so.
    writeFileSync(join(fix, 'offline'), '')
    // Something runs there, so it is looked at again after half a minute; the tool asks for that look.
    await expect(async () => {
      await call('app_builds', { project: 'Studio' })
      await expect(panel()).toContainText("GitHub couldn't be fully checked. Last checked", {
        timeout: 2_000
      })
    }).toPass({ timeout: 45_000 })
    await expect(tab()).toHaveCount(1)
    await shots('offline')
    rmSync(join(fix, 'offline'))

    await call('app_open_view', { view: 'builds', project: 'Many repos' })
    await expect(panel().locator('.bx-repo')).toHaveCount(7, { timeout: 30_000 })
    await shots('many')

    // Half an answer and nothing known from before: never the all-clear, on the page or to an agent.
    const unsure = await call('app_builds', { project: 'Half answered' })
    expect(unsure).toContain('Not known whether changes are waiting')
    expect(unsure).not.toContain('Everything is in the last build')
    await call('app_open_view', { view: 'builds', project: 'Half answered' })
    await expect(panel()).toContainText('newer builds may be missing', { timeout: 30_000 })
    await expect(panel()).toContainText('Not known whether changes are waiting')
    await expect(panel()).not.toContainText('Everything is in the last build')
    await shots('unchecked')

    // Ships nothing: the tool says so and stays where it is; its strip has no such icon, and GitHub never heard of it.
    const none = await call('app_open_view', { view: 'builds', project: 'Handbook' })
    expect(none).toContain('Handbook has no builds')
    await expect(panel()).toContainText('newer builds may be missing')
    await call('app_open_view', { view: 'board', project: 'Handbook' })
    await expect(page.locator('.board-add-input:visible')).toHaveCount(1, { timeout: 15_000 })
    await page.waitForTimeout(1500)
    await expect(tab()).toHaveCount(0)
    await expect(panel()).toHaveCount(0)
    await shots('ships-nothing')
    const calls = readFileSync(join(fix, 'calls.txt'), 'utf8')
    expect(calls).not.toContain('handbook')
    expect(calls).not.toContain('library-')
  } finally {
    await app.close()
  }
})
