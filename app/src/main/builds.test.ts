import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
const kv = new Map<string, string>()
const paths = new Map<string, string>()
vi.mock('./store', () => ({
  kvGet: (k: string) => kv.get(k),
  kvSet: (k: string, v: string) => void kv.set(k, v),
  getWorkspacePath: (id: string) => paths.get(id)
}))
vi.mock('./dot-projects', () => ({
  allProjects: () =>
    [...paths.keys()].map((id) => ({ id, name: id, kind: 'app', path: paths.get(id) }))
}))
const told: string[] = []
vi.mock('./util', () => ({
  broadcastToWindows: (_c: string, p: { workspaceId: string }) => told.push(p.workspaceId)
}))

import { appleKeyChanged, buildsNow, buildsOf, lookAtBuilds, projectsWithBuilds, readProject, setAppleKeySource, withApple } from './builds'
import { buildsRpc } from './companion/builds-rpc'
import { resetTestflightBuilds } from './testflight-builds'
import { generateKeyPairSync } from 'crypto'
import { appleWord, buildsShown, buildsText, leftWord, repoBuilds, rowStatus, waitingWord } from '../shared/builds'

const NOW = Date.UTC(2026, 11, 28, 12)
const dirs: string[] = []
let clock = 0
beforeEach(() => {
  clock = NOW / 1000 - 5 * 86_400
  kv.clear()
  told.length = 0
})
afterEach(() => {
  resetTestflightBuilds()
  for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function g(d: string, ...a: string[]): string {
  const env = { GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` }
  return execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
    encoding: 'utf8',
    env: { ...process.env, ...env }
  }).trim()
}
function repo(name: string, files: Record<string, string> = {}, remote = true): string {
  const parent = mkdtempSync(join(tmpdir(), 'builds-'))
  dirs.push(parent)
  const d = join(parent, name)
  mkdirSync(d)
  g(d, 'init', '-q', '-b', 'main')
  g(d, 'config', 'user.email', 't@t')
  if (remote) g(d, 'remote', 'add', 'origin', `https://github.com/someone/${name}.git`)
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(d, f, '..'), { recursive: true })
    writeFileSync(join(d, f), text)
  }
  g(d, 'add', '-A')
  g(d, 'commit', '-q', '--allow-empty', '-m', 'Start')
  return d
}
function commit(d: string, msg: string): string {
  clock += 3600
  g(d, 'commit', '-q', '--allow-empty', '-m', msg)
  return g(d, 'rev-parse', 'HEAD')
}

const iso = (ms: number): string => new Date(ms).toISOString()
interface Hub {
  permission?: string
  tip?: string
  releases?: {
    tag: string
    sha: string
    at?: number
    pre?: boolean
    assets?: string[]
    url?: string
  }[]
  runs?: {
    id: number
    sha: string
    status?: string
    conclusion?: string | null
    title?: string
    start?: number
    min?: number
  }[]
  jobs?: unknown[]
  /** What GitHub does not answer: part of a call's words. */
  silent?: string
  history?: { oid: string; title: string; parent: string }[]
  archives?: Record<string, { status: string; conclusion: string | null }>
}
/** GitHub as `gh` gives it; `hub` null: offline. */
function github(d: string, hub: Hub | null): { calls: string[] } {
  const seen = { calls: [] as string[] }
  resetTestflightBuilds(async (args) => {
    const all = args.join(' ')
    seen.calls.push(all)
    if (!hub || (hub.silent && all.includes(hub.silent))) return null
    if (all.includes('/jobs')) return JSON.stringify({ jobs: hub.jobs ?? [] })
    if (all.includes('/runs?'))
      return JSON.stringify({
        workflow_runs: (hub.runs ?? []).map((r) => {
          const start = r.start ?? NOW - 86_400_000
          return {
            id: r.id,
            status: r.status ?? 'completed',
            conclusion: r.conclusion === undefined ? 'success' : r.conclusion,
            head_sha: r.sha,
            display_title: r.title ?? '',
            event: 'push',
            run_started_at: iso(start),
            updated_at: iso(start + (r.min ?? 20) * 60_000),
            html_url: `https://github.com/run/${r.id}`
          }
        })
      })
    if (all.includes('checkSuites'))
      return JSON.stringify({
        data: {
          repository: {
            object: {
              history: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: Object.entries(hub.archives ?? {}).map(([oid, a]) => ({
                  oid,
                  checkSuites: {
                    nodes: [
                      {
                        app: { slug: 'xcode-cloud' },
                        checkRuns: {
                          nodes: [
                            {
                              name: 'App | Default | Archive - iOS',
                              ...a,
                              startedAt: iso(NOW - 3_600_000),
                              completedAt: a.conclusion ? iso(NOW - 3_300_000) : null,
                              detailsUrl: 'https://appstoreconnect.apple.com/x'
                            }
                          ]
                        }
                      }
                    ]
                  }
                }))
              }
            }
          }
        }
      })
    if (all.includes('messageHeadline'))
      return JSON.stringify({
        data: {
          repository: {
            object: {
              history: {
                nodes: (hub.history ?? []).map((c) => ({
                  oid: c.oid,
                  committedDate: iso(NOW),
                  messageHeadline: c.title,
                  parents: { nodes: [{ oid: c.parent }] }
                }))
              }
            }
          }
        }
      })
    return JSON.stringify({
      data: {
        repository: {
          viewerPermission: hub.permission ?? 'ADMIN',
          ref: { target: { oid: hub.tip ?? g(d, 'rev-parse', 'main') } },
          releases: {
            nodes: (hub.releases ?? []).map((r) => ({
              tagName: r.tag,
              isPrerelease: !!r.pre,
              isDraft: false,
              publishedAt: iso(r.at ?? NOW - 3_600_000),
              url: r.url ?? `https://github.com/rel/${r.tag}`,
              tagCommit: { oid: r.sha },
              releaseAssets: { nodes: (r.assets ?? []).map((name) => ({ name })) }
            }))
          }
        }
      }
    })
  })
  return seen
}
const WORKFLOW = { '.github/workflows/release.yml': 'name: Release\n' }

describe('which projects have a Builds page', () => {
  it('nothing local says it ships: no page, and GitHub is never asked', async () => {
    const d = repo('notes', { '.github/workflows/tests.yml': 'name: Tests\n' })
    const seen = github(d, {})
    const page = await readProject(d, null, NOW)
    expect(buildsShown(page)).toBe(false)
    expect(seen.calls).toEqual([])
  })
  it('a release workflow that never ran is no page', async () => {
    const d = repo('app', WORKFLOW)
    github(d, {})
    expect(buildsShown(await readProject(d, null, NOW))).toBe(false)
  })
  it("someone else's repository, cloned to read, is no page", async () => {
    const d = repo('library')
    g(d, 'tag', 'v1.0.0')
    github(d, { permission: 'READ', releases: [{ tag: 'v1.0.0', sha: g(d, 'rev-parse', 'main') }] })
    expect(buildsShown(await readProject(d, null, NOW))).toBe(false)
  })
  it('an Apple project without a build is no page', async () => {
    const d = repo('ios', { 'project.yml': 'name: App\n' })
    github(d, { archives: {} })
    expect(buildsShown(await readProject(d, null, NOW))).toBe(false)
  })
})

describe('a repository that releases', () => {
  it('stable and beta apart, and what is in neither', async () => {
    const d = repo('desk', WORKFLOW)
    const beta = commit(d, 'Release 2.0.0-beta.1')
    const stable = commit(d, 'Release 2.0.0')
    commit(d, 'Faster start [ci skip]')
    commit(d, '2.0.1-beta.1')
    github(d, {
      releases: [
        { tag: 'windows-beta', sha: stable, at: NOW },
        { tag: 'v2.0.0', sha: stable, assets: ['App.dmg', 'App.exe'] },
        { tag: 'v2.0.0-beta.1', sha: beta, pre: true, at: NOW - 86_400_000 }
      ]
    })
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.label).toBe('Mac and Windows app')
    expect(r.out.map((b) => [b.channel, b.title])).toEqual([
      ['stable', '2.0.0'],
      ['beta', '2.0.0-beta.1']
    ])
    expect(r.waiting.map((c) => c.title)).toEqual(['Faster start'])
  })

  it('a release made elsewhere counts though its commits were never fetched', async () => {
    const d = repo('desk', WORKFLOW)
    const base = commit(d, 'A change that is out')
    github(d, {
      tip: 'c'.repeat(40),
      history: [
        { oid: 'c'.repeat(40), title: 'Later work', parent: 'b'.repeat(40) },
        { oid: 'b'.repeat(40), title: 'Release 1.0.0', parent: base }
      ],
      releases: [{ tag: 'v1.0.0', sha: 'b'.repeat(40) }]
    })
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.waiting.map((c) => c.title)).toEqual(['Later work'])
  })

  it('a running release: its steps, what is in it, and time left from the last ones', async () => {
    const d = repo('desk', WORKFLOW)
    const shas = [1, 2, 3].map((n) => commit(d, `Release 1.0.${n}`))
    commit(d, 'New button')
    const now = commit(d, 'Release 1.0.4')
    commit(d, 'Not in it')
    const step = (name: string, status: string, conclusion: string | null = null): unknown => ({
      name,
      status,
      conclusion
    })
    github(d, {
      releases: shas.map((sha, i) => ({
        tag: `v1.0.${i + 1}`,
        sha,
        at: NOW - (3 - i) * 86_400_000
      })),
      runs: [
        {
          id: 9,
          sha: now,
          status: 'in_progress',
          conclusion: null,
          title: 'Release 1.0.4',
          start: NOW - 10 * 60_000
        },
        // A run that found nothing to release is quick, and says nothing of how long one takes.
        { id: 8, sha: 'f'.repeat(40), min: 2 },
        ...shas.map((sha, i) => ({ id: i, sha, min: 20 + i, start: NOW - (3 - i) * 86_400_000 }))
      ],
      jobs: [
        {
          name: 'release',
          status: 'in_progress',
          conclusion: null,
          steps: [
            step('Set up job', 'completed', 'success'),
            step('Run actions/checkout@v4', 'completed', 'success'),
            step('Run npm ci', 'completed', 'success'),
            step('Run npm test', 'completed', 'success'),
            step('Build, sign, notarize, publish', 'in_progress'),
            step('Post Run actions/checkout@v4', 'pending')
          ]
        },
        { name: 'windows', status: 'queued', conclusion: null, steps: [] }
      ]
    })
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.running).toMatchObject({ title: '1.0.4', changes: 1, usualMs: 21 * 60_000 })
    expect(leftWord(r.running!, NOW)).toBe('about 11 min left')
    expect(r.running!.steps).toEqual([
      { name: 'Get ready', state: 'done' },
      { name: 'Run the tests', state: 'done' },
      { name: 'Build, sign, notarize, publish', state: 'now' },
      { name: 'Windows', state: 'next' }
    ])
    expect(r.waiting.map((c) => c.title)).toEqual(['Not in it'])
  })

  it('no time left is said before three releases worked', async () => {
    const d = repo('desk', WORKFLOW)
    const one = commit(d, 'Release 1.0.1')
    const two = commit(d, 'Release 1.0.2')
    github(d, {
      releases: [{ tag: 'v1.0.1', sha: one }],
      runs: [
        { id: 2, sha: two, status: 'in_progress', conclusion: null, start: NOW - 180_000 },
        { id: 1, sha: one }
      ]
    })
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.running!.usualMs).toBeUndefined()
    expect(leftWord(r.running!, NOW)).toBe('running for 3 min')
  })

  it('a failed release says where, with its page, and its changes still wait', async () => {
    const d = repo('desk', WORKFLOW)
    const one = commit(d, 'Release 1.0.1')
    commit(d, 'New button')
    const two = commit(d, 'Release 1.0.2')
    const hub: Hub = {
      releases: [{ tag: 'v1.0.1', sha: one, at: NOW - 3 * 86_400_000 }],
      runs: [{ id: 2, sha: two, conclusion: 'failure', title: 'Release 1.0.2' }],
      jobs: [
        {
          name: 'release',
          status: 'completed',
          conclusion: 'failure',
          steps: [{ name: 'Run npm test', status: 'completed', conclusion: 'failure' }]
        }
      ]
    }
    github(d, hub)
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.failed).toMatchObject({
      title: '1.0.2',
      step: 'Run the tests',
      url: 'https://github.com/run/2'
    })
    expect(r.waiting.map((c) => c.title)).toEqual(['New button'])
    // Tried again and out: the failure is history.
    github(d, {
      ...hub,
      releases: [
        ...hub.releases!,
        { tag: 'v1.0.2', sha: g(d, 'commit-tree', 'main^{tree}', '-p', two, '-m', 'x'), at: NOW }
      ]
    })
    const [again] = (await readProject(d, null, NOW)).repos
    expect(again.failed).toBeUndefined()
    expect(again.past.map((b) => b.state)).toEqual(['out', 'failed', 'out'])
  })
})

describe('an iPhone app built by Xcode Cloud', () => {
  it('built, never "released"; what came after waits; a failed one is named', async () => {
    const d = repo('ios', { 'project.yml': 'name: App\n' })
    const a = commit(d, 'Fix the keyboard')
    const b = commit(d, 'Bigger buttons')
    github(d, {
      archives: {
        [b]: { status: 'COMPLETED', conclusion: 'FAILURE' },
        [a]: { status: 'COMPLETED', conclusion: 'SUCCESS' }
      }
    })
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.label).toBe('iPhone app')
    expect(r.out).toMatchObject([
      { channel: 'testflight', note: 'Fix the keyboard', state: 'built', sha: a }
    ])
    expect(r.failed).toMatchObject({ sha: b, url: 'https://appstoreconnect.apple.com/x' })
    expect(r.waiting.map((c) => c.title)).toEqual(['Bigger buttons'])
  })
})

describe('without GitHub', () => {
  it('version tags of a repository the person works in are enough; not checked is said', async () => {
    const d = repo('desk')
    g(d, 'tag', 'v1.0.0')
    commit(d, 'New button')
    github(d, null)
    const page = await readProject(d, null, NOW)
    expect(page.checked).toBe(false)
    expect(page.repos[0].out[0].title).toBe('1.0.0')
    expect(page.repos[0].waitingTotal).toBe(1)
  })
  it('an hour offline keeps the page and the tab', async () => {
    const d = repo('desk', WORKFLOW)
    github(d, { releases: [{ tag: 'v1.0.0', sha: g(d, 'rev-parse', 'main') }] })
    const had = await readProject(d, null, NOW)
    github(d, null)
    const page = await readProject(d, had, NOW + 3_600_000)
    expect(page.repos).toEqual(had.repos)
    expect(page).toMatchObject({ checked: false, checkedAt: NOW })
  })
})

describe('what is kept', () => {
  it('answers at once, tells the window once, and is there after a restart', async () => {
    const d = repo('desk', WORKFLOW)
    paths.set('w1', d)
    const seen = github(d, { releases: [{ tag: 'v1.0.0', sha: g(d, 'rev-parse', 'main') }] })
    expect(buildsOf('w1')).toBeNull()
    const page = await lookAtBuilds('w1')
    expect(buildsShown(page)).toBe(true)
    expect(told).toEqual(['w1'])
    const n = seen.calls.length
    expect(buildsOf('w1')).toEqual(page)
    expect(await buildsNow('w1')).toEqual(page)
    expect(seen.calls.length).toBe(n)
    expect(JSON.parse(kv.get('builds.w1')!)).toEqual(page)
  })
  it('the phone is offered the page for the projects that ship, and no other', async () => {
    const [ships, not] = [repo('desk', WORKFLOW), repo('notes')]
    paths.clear()
    paths.set('p1', ships)
    paths.set('p2', not)
    github(ships, { releases: [{ tag: 'v1.0.0', sha: g(ships, 'rev-parse', 'main') }] })
    expect(projectsWithBuilds()).toEqual({ ids: [], looking: true })
    await vi.waitFor(() => expect(projectsWithBuilds()).toEqual({ ids: ['p1'], looking: false }))
    expect(await buildsRpc('builds.get', { workspaceId: 'p1' })).toMatchObject({
      ok: true,
      result: { page: { repos: [{ repo: 'desk' }] } }
    })
    expect(await buildsRpc('builds.get', {})).toMatchObject({ ok: false })
  })
})

describe('what GitHub did not say is not claimed (review of 28 Dec)', () => {
  const ALL_CLEAR = 'Everything is in the last build'

  it('a failed build is no release while Xcode Cloud cannot be asked, and the good page stays', async () => {
    const d = repo('ios', { 'project.yml': 'name: App\n' })
    const a = commit(d, 'Release one for TestFlight')
    const b = commit(d, 'Release two for TestFlight')
    const hub: Hub = {
      archives: {
        [b]: { status: 'COMPLETED', conclusion: 'FAILURE' },
        [a]: { status: 'COMPLETED', conclusion: 'SUCCESS' }
      }
    }
    github(d, hub)
    const good = await readProject(d, null, NOW)
    expect(good.repos[0].failed?.sha).toBe(b)
    // As after a restart: nothing remembered, and only the archives go unanswered.
    github(d, { ...hub, silent: 'checkSuites' })
    const first = await readProject(d, null, NOW)
    expect(first.checked).toBe(false)
    expect(buildsText(first, 'x', NOW)).not.toContain(ALL_CLEAR)
    const kept = await readProject(d, good, NOW)
    expect(kept.repos).toEqual(good.repos)
    expect(kept.checked).toBe(false)
  })

  it("commits of GitHub's main that could not be read are not left out silently", async () => {
    const d = repo('desk', WORKFLOW)
    const sha = commit(d, 'Release 1.0.0')
    github(d, {
      tip: 'c'.repeat(40),
      releases: [{ tag: 'v1.0.0', sha }],
      silent: 'messageHeadline'
    })
    const page = await readProject(d, null, NOW)
    expect(page.checked).toBe(false)
    expect(buildsText(page, 'x', NOW)).not.toContain(ALL_CLEAR)
  })

  it('more new commits than were read: the same', async () => {
    const d = repo('desk', WORKFLOW)
    const sha = commit(d, 'Release 1.0.0')
    github(d, {
      tip: 'c'.repeat(40),
      releases: [{ tag: 'v1.0.0', sha }],
      history: [{ oid: 'c'.repeat(40), title: 'Later work', parent: 'b'.repeat(40) }]
    })
    expect((await readProject(d, null, NOW)).checked).toBe(false)
  })

  it('offline, no all-clear under the warning', async () => {
    const d = repo('desk')
    g(d, 'tag', 'v1.0.0')
    github(d, null)
    const page = await readProject(d, null, NOW)
    expect(waitingWord(page.repos[0], page.checked)).not.toBe(ALL_CLEAR)
    expect(buildsText(page, 'x', NOW)).not.toContain(ALL_CLEAR)
    expect(waitingWord(page.repos[0], true)).toBe(ALL_CLEAR)
  })

  it("offline, someone else's clone stays without the page it did not have online", async () => {
    const d = repo('library')
    g(d, 'tag', 'v1.0.0')
    github(d, { permission: 'READ' })
    const had = await readProject(d, null, NOW)
    expect(buildsShown(had)).toBe(false)
    github(d, null)
    expect(buildsShown(await readProject(d, had, NOW + 3_600_000))).toBe(false)
  })
})

describe('a run that has not started', () => {
  const run = (id: number, status: string, conclusion: string | null, daysAgo: number): object => ({
    id,
    status,
    conclusion,
    sha: `${id}`.repeat(40),
    title: `Release 1.0.${id}`,
    startedAt: NOW - daysAgo * 86_400_000,
    updatedAt: NOW - daysAgo * 86_400_000 + 1_200_000,
    url: 'https://github.com/x/y'
  })
  const page = (runs: object[]): ReturnType<typeof repoBuilds> =>
    repoBuilds({ repo: 'desk', commits: [], releases: [], runs: runs as never })

  it('waits to start; no time is made up for it', () => {
    const r = page([run(2, 'waiting', null, 20), run(1, 'completed', 'success', 30)])!
    expect(r.running?.queued).toBe(true)
    expect(leftWord(r.running!, NOW)).toBe('waiting to start')
  })
  it('one that newer runs went past is left out', () => {
    const r = page([run(3, 'completed', 'failure', 1), run(2, 'queued', null, 20)])!
    expect(r.running).toBeUndefined()
    expect(r.failed?.title).toBe('1.0.3')
  })
})

describe('links', () => {
  it('only GitHub and App Store Connect, over https', async () => {
    const d = repo('desk', WORKFLOW)
    const one = commit(d, 'Release 1.0.0')
    const two = commit(d, 'Release 1.0.1')
    github(d, {
      releases: [
        { tag: 'v1.0.0', sha: one, url: 'file:///Applications/Calculator.app' },
        { tag: 'v1.0.1', sha: two, url: 'https://github.com.evil.example/x', at: NOW }
      ]
    })
    const [r] = (await readProject(d, null, NOW)).repos
    expect(r.past.map((b) => b.url)).toEqual([undefined, undefined])
    const { buildLink } = await import('../shared/builds')
    expect(buildLink('https://github.com/a/b')).toBe('https://github.com/a/b')
    expect(buildLink('https://appstoreconnect.apple.com/x')).toBeTruthy()
    for (const bad of [
      'http://github.com/a',
      'https://user@evil.example/github.com',
      'javascript:1',
      ''
    ])
      expect(buildLink(bad)).toBeUndefined()
  })
})

describe('the phone hears of a change', () => {
  afterEach(() => vi.useRealTimers())
  it('a project that starts and one that stops shipping', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const [starts, stops] = [repo('starts'), repo('stops', WORKFLOW)]
    paths.clear()
    paths.set('q1', starts)
    paths.set('q2', stops)
    const out = (d: string): Hub => ({
      releases: [{ tag: 'v1.0.0', sha: g(d, 'rev-parse', 'main') }]
    })
    github(stops, out(stops))
    projectsWithBuilds()
    await vi.waitFor(() => expect(projectsWithBuilds()).toEqual({ ids: ['q2'], looking: false }))

    g(starts, 'tag', 'v1.0.0')
    vi.setSystemTime(NOW + 86_400_000)
    github(starts, out(starts))
    projectsWithBuilds()
    await vi.waitFor(() =>
      expect(projectsWithBuilds()).toEqual({ ids: ['q1', 'q2'], looking: false })
    )

    vi.setSystemTime(NOW + 2 * 86_400_000)
    github(starts, { permission: 'READ' })
    projectsWithBuilds()
    await vi.waitFor(() => expect(projectsWithBuilds()).toEqual({ ids: [], looking: false }))
  })
})

describe('where a build stands at Apple', () => {
  const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const key = { keyId: 'MADEUP1234', pem }
  let external = 'IN_BETA_TESTING'
  let status = 200
  let calls = 0
  /** App Store Connect with one app of this repository: build 231, made from `sha`. */
  const apple = (sha: string, name = 'ios'): void => {
    calls = 0
    vi.stubGlobal('fetch', async (u: URL) => {
      calls++
      const one = (type: string, attributes: object, relationships = {}): object => ({ type, id: 'x', attributes, relationships })
      const to = (type: string): object => ({ data: { type, id: 'x' } })
      const p = new URL(u).pathname
      const body = p.endsWith('/ciProducts')
        ? { data: [one('ciProducts', {}, { primaryRepositories: { data: [{ type: 'scmRepositories', id: 'x' }] } })], included: [one('scmRepositories', { ownerName: 'someone', repositoryName: name })] }
        : p.endsWith('/buildRuns')
          ? { data: [one('ciBuildRuns', { sourceCommit: { commitSha: sha }, executionProgress: 'COMPLETE' }, { builds: { data: [{ type: 'builds', id: 'x' }] } })] }
          : { data: [one('builds', { version: '231', processingState: 'VALID' }, { preReleaseVersion: to('preReleaseVersions'), buildBetaDetail: to('buildBetaDetails') })],
              included: [one('preReleaseVersions', { version: '1.0.7', platform: 'IOS' }), one('buildBetaDetails', { externalBuildState: external })] }
      return new Response(JSON.stringify(body), { status })
    })
  }
  afterEach(() => { vi.unstubAllGlobals(); external = 'IN_BETA_TESTING'; status = 200 })
  const two = async (): Promise<{ d: string; a: string; b: string; page: Awaited<ReturnType<typeof readProject>> }> => {
    const d = repo('ios', { 'project.yml': 'name: App\n' })
    const a = commit(d, 'Bigger buttons')
    const b = commit(d, 'Dark icons')
    const done = { status: 'COMPLETED', conclusion: 'SUCCESS' }
    github(d, { archives: { [a]: done, [b]: done } })
    return { d, a, b, page: await readProject(d, null, NOW) }
  }

  it('without a key: "Built" at most, Apple is never asked, and an agent hears who can connect one', async () => {
    const { d, page, b } = await two()
    apple(b)
    const p = await withApple(page, null, d, null, NOW)
    expect(calls).toBe(0)
    expect(p.repos[0].past.map((x) => rowStatus(x).word)).toEqual(['Built', 'Built'])
    expect(p.apple).toBeUndefined()
    expect(buildsText(p, 'P', NOW)).toContain('Only the person can connect one')
  })
  it('with a key: version, number and status on the newest and the earlier row; one it cannot match says so', async () => {
    const { d, page, a } = await two()
    apple(a)
    const p = await withApple(page, null, d, key, NOW)
    expect(p.repos[0].past.map((x) => [x.apple?.name, rowStatus(x).word])).toEqual([
      [undefined, 'Built, not found at Apple'],
      ['1.0.7 (231)', 'With external testers']
    ])
    expect(p.repos[0].past.map((x) => x.state)).toEqual(['built', 'built']) // what an older phone reads
    const text = buildsText(p, 'P', NOW)
    expect(text).toContain('Built, not found at Apple')
    expect(text).toContain('Earlier: 1.0.7 (231)')
    expect(JSON.stringify(p)).not.toContain('MADEUP')
  })
  it('Apple silent: the last status stays with its age; back again: the new one', async () => {
    const { d, page, b } = await two()
    apple(b)
    const first = await withApple(page, null, d, key, NOW)
    status = 503
    const later = NOW + 3_600_000
    const silent = await withApple(page, first, d, key, later)
    expect(rowStatus(silent.repos[0].out[0]).word).toBe('With external testers')
    expect(silent.apple).toEqual({ at: later, ok: false, problem: 'silent', checkedAt: NOW })
    expect(appleWord(silent, later)).toContain('Statuses are from today')
    status = 200
    external = 'BETA_REJECTED'
    const back = await withApple(page, silent, d, key, later + 1)
    expect(rowStatus(back.repos[0].out[0])).toMatchObject({ word: 'Refused for external testers', tone: 'bad' })
    expect(appleWord(back, later)).toBeNull()
  })
  it('is not asked again within two minutes, unless there is a build it has not heard of', async () => {
    const { d, a, page, b } = await two()
    apple(b)
    const first = await withApple(page, null, d, key, NOW)
    const n = calls
    await withApple(page, first, d, key, NOW + 60_000)
    expect(calls).toBe(n)
    const c = commit(d, 'Newer')
    const done = { status: 'COMPLETED', conclusion: 'SUCCESS' }
    github(d, { archives: { [a]: done, [b]: done, [c]: done } })
    await withApple(await readProject(d, null, NOW), first, d, key, NOW + 60_000)
    expect(calls).toBeGreaterThan(n)
  })
  it('the key gone: nothing of what it said is left. The Keychain gone: the last status, and why', async () => {
    const { d, page, b } = await two()
    apple(b)
    const first = await withApple(page, null, d, key, NOW)
    expect(JSON.stringify(await withApple(first, first, d, null, NOW))).not.toContain('"apple"')
    expect((await withApple(page, first, d, 'locked', NOW + 9e6)).apple).toMatchObject({ ok: false, problem: 'locked' })
    expect((await withApple(page, null, d, 'locked', NOW)).apple).toBeUndefined()
  })
  it('disconnected: the window is told at once, though nothing else changed', async () => {
    const { d, b } = await two()
    apple(b)
    paths.set('gone', d)
    setAppleKeySource(() => key)
    expect((await lookAtBuilds('gone'))?.apple?.ok).toBe(true)
    setAppleKeySource(() => null)
    told.length = 0
    appleKeyChanged('gone')
    expect(buildsOf('gone')?.apple).toBeUndefined()
    expect(told).toContain('gone')
    expect(kv.get('builds.gone')).not.toContain('1.0.7')
    paths.delete('gone')
  })
  /** Security review, 2026-12-31: a slow Apple held up the page, Connect and Disconnect. */
  it('a slow Apple: GitHub’s part is there at once, the key can change meanwhile, and what the old one said late is not written', async () => {
    const { d, b } = await two()
    apple(b)
    const quick = globalThis.fetch
    const late: (() => void)[] = []
    vi.stubGlobal('fetch', async (u: URL, i: RequestInit) => (await new Promise<void>((r) => late.push(r)), quick(u, i)))
    paths.set('slow', d)
    setAppleKeySource(() => key)
    const whole = lookAtBuilds('slow')
    await vi.waitFor(() => expect(late).toHaveLength(1))
    const now = buildsOf('slow')!
    expect(told).toContain('slow')
    expect([now.apple?.asking, rowStatus(now.repos[0].out[0]).word]).toEqual([true, 'Built'])
    expect(buildsText(now, 'P', NOW)).toContain('being asked')

    setAppleKeySource(() => null)
    appleKeyChanged('slow')
    expect(buildsOf('slow')?.apple).toBeUndefined()
    late.shift()!()
    const after = await whole // waits for the look that took its place
    expect(after?.apple).toBeUndefined()
    expect(kv.get('builds.slow')).not.toMatch(/"apple"|1\.0\.7/)
    expect(late).toHaveLength(0)

    // And the other way round: a key comes while a look without one goes on.
    vi.stubGlobal('fetch', quick)
    const old = lookAtBuilds('slow')
    setAppleKeySource(() => key)
    appleKeyChanged('slow')
    expect(buildsOf('slow')?.apple?.asking).toBe(true)
    expect(rowStatus((await old)!.repos[0].out[0]).word).toBe('With external testers')
    expect(buildsOf('slow')?.apple).toMatchObject({ ok: true })
    expect(buildsOf('slow')?.apple?.asking).toBeUndefined()
    setAppleKeySource(() => null)
    paths.delete('slow')
  })
  it('one who waits for the page gets GitHub’s part though Apple says nothing', async () => {
    const { d, b } = await two()
    apple(b)
    vi.stubGlobal('fetch', () => new Promise(() => undefined))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 200 })
    paths.set('waits', d)
    setAppleKeySource(() => key)
    const p = await buildsNow('waits')
    expect(rowStatus(p!.repos[0].out[0]).word).toBe('Built')
    expect(p!.apple?.asking).toBe(true)
    setAppleKeySource(() => null)
    appleKeyChanged('waits')
    vi.useRealTimers()
    paths.delete('waits')
  })
  it('an app Apple does not know: said once for the repository, its rows stay "Built"', async () => {
    const { d, page, b } = await two()
    apple(b, 'another')
    const p = await withApple(page, null, d, key, NOW)
    expect(p.repos[0].noApp).toBe(true)
    expect(rowStatus(p.repos[0].out[0]).word).toBe('Built')
    expect(buildsText(p, 'P', NOW)).toContain('can’t be matched')
  })
})
