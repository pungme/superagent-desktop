import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildOfCommit, releaseFacts } from './conductor-waits'
import { readRepoUnreleased } from './release-overview'
import { readShipFacts } from './ship-facts'
import { readTestflightBuilds, resetTestflightBuilds, setGh } from './testflight-builds'
import { archiveState, buildWord, isReleaseTitle, type CheckRun } from '../shared/testflight-build'
import { unreleasedLine } from '../shared/release-overview'

const dirs: string[] = []
beforeEach(() => resetTestflightBuilds(async () => null))
afterEach(() => {
  resetTestflightBuilds()
  for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

let clock = 0
function g(d: string, ...a: string[]): string {
  const date = `${clock} +0100`
  return execFileSync('git', ['-C', d, ...a], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
      GIT_COMMITTER_DATE: date
    }
  }).trim()
}
/** An iPhone repo on GitHub, its clock at noon on 22 Dec 2026. */
function repo(remote = 'https://github.com/pungme/superagent-ios.git'): string {
  const d = mkdtempSync(join(tmpdir(), 'tf-'))
  dirs.push(d)
  clock = Date.UTC(2026, 11, 22, 11) / 1000
  g(d, 'init', '-q', '-b', 'main')
  if (remote) g(d, 'remote', 'add', 'origin', remote)
  return d
}
function commit(d: string, msg: string, hours = 1): string {
  clock += hours * 3600
  g(d, 'commit', '-q', '--allow-empty', '-m', msg)
  return g(d, 'rev-parse', 'HEAD')
}

type Run = [status: string, conclusion: string | null, name?: string]
const OK: Run = ['COMPLETED', 'SUCCESS']
/** GitHub as it answers for the real repo: a queued, empty suite on every commit nobody built. */
function github(d: string, runs: Record<string, Run[]>): { calls: number } {
  const seen = { calls: 0 }
  resetTestflightBuilds(async (args) => {
    seen.calls++
    const tip = args.find((a) => a.startsWith('tip='))!.slice(4)
    const nodes = g(d, 'log', '-100', '--format=%H', tip)
      .split('\n')
      .map((oid) => ({
        oid,
        checkSuites: {
          nodes: [
            {
              app: { slug: 'xcode-cloud' },
              checkRuns: {
                nodes: (runs[oid] ?? []).map(([status, conclusion, name]) => ({
                  name: name ?? 'SuperAgent - Companion | Default | Archive - iOS',
                  status,
                  conclusion
                }))
              }
            },
            { app: { slug: 'vercel' }, checkRuns: { nodes: [] } }
          ]
        }
      }))
    return JSON.stringify({
      data: {
        repository: {
          object: { history: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } }
        }
      }
    })
  })
  return seen
}

/** superagent-ios from 22 to 27 December, with its real titles. */
function december(
  d: string
): Record<'b272' | 'five' | 'bundle' | 'share' | 'skipped' | 'last', string> {
  commit(d, 'Workspaces at the top left of the sidebar, like a profile; the foot keeps usage only')
  const b272 = commit(
    d,
    'iOS 1.0.15 build 272 for TestFlight (the 1.0.14 train is closed: workspace at the top left) [ci skip]'
  )
  commit(d, 'Same-Wi-Fi link: a first message good once, and no message overtakes another', 36)
  const five = commit(d, 'Merge approved five iPhone fixes for TestFlight', 55)
  commit(
    d,
    'Merge prompt library alongside persistent sends and delete confirmations [ci skip]',
    26
  )
  const bundle = commit(d, 'Release the verified five-change phone bundle for TestFlight', 2)
  commit(d, "The share sheet shows the app's own list\n\nWhy.\n\n[ci skip]", 6)
  const share = commit(d, "Release the share sheet with the app's own list for TestFlight", 1)
  const skipped = commit(
    d,
    'Unfolded Duo: the chat re-wraps to its column after a turn, never cut off under the agents [ci skip]'
  )
  const last = commit(d, 'Release the unfolded iPhone Duo chat width fix for TestFlight')
  return { b272, five, bundle, share, skipped, last }
}

describe('TestFlight builds', () => {
  it('reads only an archive as a build, and only a successful one as shipped', () => {
    const run = (name: string, status: string, conclusion: string | null): CheckRun => ({
      name,
      status,
      conclusion
    })
    expect(archiveState([])).toBeNull()
    expect(
      archiveState([run('App | Archive nightly | Test - iOS', 'COMPLETED', 'SUCCESS')])
    ).toBeNull()
    expect(archiveState([run('App | Default | Archive - iOS', 'IN_PROGRESS', null)])).toBe(
      'running'
    )
    expect(
      archiveState([run('App | Default | Archive - iOS', 'COMPLETED', 'ACTION_REQUIRED')])
    ).toBe('failed')
    expect(archiveState([run('App | Default | Archive - iOS', 'COMPLETED', 'CANCELLED')])).toBe(
      'failed'
    )
    expect(archiveState([run('App | Default | Archive - iOS', 'COMPLETED', 'SUCCESS')])).toBe(
      'success'
    )
  })

  it('knows a release title from work that mentions TestFlight', () => {
    const is = (subject: string): boolean => isReleaseTitle({ sha: 'a', at: 0, subject })
    expect(is('Merge approved five iPhone fixes for TestFlight')).toBe(true)
    expect(is('Release the share sheet for TestFlight [ci skip]')).toBe(false)
    expect(is('Fix the signing for TestFlight')).toBe(false)
    expect(is('Merge the notes for TestFlight testers')).toBe(false)
  })

  it('the real December history: nothing waits, no number is made up', async () => {
    const d = repo()
    const c = december(d)
    const gh = github(d, { [c.five]: [OK], [c.bundle]: [OK], [c.share]: [OK], [c.last]: [OK] })
    const r = await readRepoUnreleased(d, 'superagent-ios')
    expect(r).toMatchObject({ kind: 'testflight', count: 0 })
    expect(r?.since).toBe(`TestFlight build of ${buildDay(c.last, d)} (${c.last.slice(0, 7)})`)
    const f = await readShipFacts({
      cwd: null,
      projectPath: d,
      reply: `Pushed as ${idWithLetter(c.skipped)}`,
      unmergedOf: () => undefined
    })
    expect(f.words).toBe(`in TestFlight build of ${buildDay(c.last, d)}`)
    expect(await buildOfCommit([d], c.skipped)).toEqual({
      build: `of ${buildDay(c.last, d)} (${c.last.slice(0, 7)})`
    })
    // Build 272 is only named by a title: no proof for a wait on it.
    expect(await releaseFacts([d])).toMatchObject({ testflight: 272, built: [], unnumbered: true })
    // The tip is built: one question to GitHub served all four.
    expect(gh.calls).toBe(1)
  })

  it('a numbered title counts as built only with the archive of that very commit', async () => {
    const d = repo()
    const c = december(d)
    github(d, { [c.b272]: [OK] })
    expect(await releaseFacts([d])).toMatchObject({ testflight: 272, built: [272] })
  })

  it('work after the last build still waits, also under a [ci skip] head', async () => {
    const d = repo()
    const c = december(d)
    const fix = commit(d, 'Keep the draft when the phone turns')
    commit(d, 'Tests: turning an iPad keeps your place and your draft [ci skip]')
    github(d, { [c.last]: [OK] })
    const r = await readRepoUnreleased(d, 'ios')
    expect(r).toMatchObject({ count: 2 })
    expect(r?.since).toContain(c.last.slice(0, 7))
    expect(await buildOfCommit([d], fix)).toHaveProperty('newer')
  })

  it('a failed or running build is not shipped, and says so', async () => {
    const d = repo()
    const c = december(d)
    github(d, { [c.share]: [OK], [c.last]: [['COMPLETED', 'FAILURE']] })
    const failed = await readRepoUnreleased(d, 'ios')
    expect(failed).toMatchObject({ count: 2, build: { sha: c.last.slice(0, 7), state: 'failed' } })
    expect(unreleasedLine(failed!)).toContain(`the build of ${c.last.slice(0, 7)} failed`)
    github(d, { [c.share]: [OK], [c.last]: [['IN_PROGRESS', null]] })
    const running = await readRepoUnreleased(d, 'ios')
    expect(running).toMatchObject({ count: 2, build: { state: 'running' } })
    expect(unreleasedLine(running!)).toContain('do not ask yet')
    expect(await buildOfCommit([d], c.last)).toBeNull()
  })

  it('a release title without any archive is not a build when GitHub answers', async () => {
    const d = repo()
    const c = december(d)
    github(d, { [c.share]: [OK] })
    expect((await readRepoUnreleased(d, 'ios'))?.since).toContain(c.share.slice(0, 7))
  })

  it('a build on a side that main was merged into counts for what it held', async () => {
    const d = repo()
    commit(d, 'iOS 1.0.15 build 272 for TestFlight [ci skip]')
    g(d, 'checkout', '-q', '-b', 'share')
    commit(d, "The share sheet shows the app's own list")
    g(d, 'checkout', '-q', 'main')
    const today = commit(d, 'Today looks and behaves like the rest of the app')
    g(d, 'checkout', '-q', 'share')
    clock += 60
    g(
      d,
      'merge',
      '-q',
      '--no-ff',
      '-m',
      "Merge main (Today) into the share sheet's list [ci skip]",
      'main'
    )
    g(d, 'checkout', '-q', 'main')
    g(d, 'merge', '-q', '--ff-only', 'share')
    github(d, { [today]: [OK] })
    expect(await readRepoUnreleased(d, 'ios')).toMatchObject({
      count: 1,
      subjects: ["The share sheet shows the app's own list"]
    })
  })

  it('without gh the titles decide, new style and old, and do not claim more', async () => {
    const d = repo()
    const c = december(d)
    let calls = 0
    resetTestflightBuilds(async () => (calls++, null))
    const r = await readRepoUnreleased(d, 'ios')
    expect(r).toMatchObject({ count: 0 })
    expect(r?.since).toBe(`TestFlight release of ${buildDay(c.last, d)} (${c.last.slice(0, 7)})`)
    // Nobody saw that build: a wait for it stays open. It is not asked again at once either.
    expect(await buildOfCommit([d], c.last)).toBeNull()
    expect(calls).toBe(1)
    commit(d, 'Newer work')
    expect(await readRepoUnreleased(d, 'ios')).toMatchObject({ count: 1 })
    expect(calls).toBe(1)
  })

  it('a build known to have failed stays failed when GitHub goes away', async () => {
    const d = repo()
    const c = december(d)
    github(d, { [c.share]: [OK], [c.last]: [['COMPLETED', 'FAILURE']] })
    const t = Date.now()
    await readTestflightBuilds(d, 'main', t)
    // The same memory, an hour on, with nothing answering.
    setGh(async () => null)
    const { shipped } = await readTestflightBuilds(d, 'main', t + 2 * 3600_000)
    expect(shipped[0].sha).toBe(c.share)
  })

  it('old numbered titles: as before, with gh and without', async () => {
    const d = repo()
    const a = commit(d, 'Old work')
    commit(d, 'iOS 1.0.14 build 271 for TestFlight (header declutter)')
    commit(d, 'Agent cards can be dragged')
    for (const setup of [() => resetTestflightBuilds(async () => null), () => github(d, {})]) {
      setup()
      expect(await readRepoUnreleased(d, 'ios')).toMatchObject({
        since: 'TestFlight 271',
        count: 1
      })
      expect(await buildOfCommit([d], a)).toEqual({ build: 271 })
    }
    const { shipped } = await readTestflightBuilds(d, 'main')
    expect(buildWord(shipped[0])).toBe('271')
  })

  it('a project without TestFlight never asks GitHub', async () => {
    const d = repo('git@github.com:pungme/superagent-desktop.git')
    commit(d, 'First')
    g(d, 'tag', 'v2.1.36')
    commit(d, 'Second')
    const gh = github(d, {})
    expect(await readRepoUnreleased(d, 'desktop')).toMatchObject({
      since: '2.1.36',
      kind: 'tag',
      count: 1
    })
    expect(gh.calls).toBe(0)
  })
})

function buildDay(sha: string, d: string): string {
  const at = new Date(Number(g(d, 'log', '-1', '--format=%ct', sha)) * 1000)
  return `${at.getDate()} Dec`
}
/** A short id the report reader takes for a commit: it needs a letter and a digit. */
function idWithLetter(sha: string): string {
  for (let n = 7; n <= 12; n++)
    if (/[a-f]/.test(sha.slice(0, n)) && /\d/.test(sha.slice(0, n))) return sha.slice(0, n)
  return sha.slice(0, 12)
}
