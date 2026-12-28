import { describe, expect, it, beforeEach } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { readShipFacts, resetShipCache } from './ship-facts'
import { commitIdsIn, releaseWord, shipWords } from '../shared/ship-label'

const g = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, ...a], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t'
    }
  }).trim()

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'ship-'))
  g(d, 'init', '-q', '-b', 'main')
  return d
}
function commit(d: string, file: string, msg: string): string {
  mkdirSync(join(d, file, '..'), { recursive: true })
  for (let n = 0; ; n++) {
    writeFileSync(join(d, file), msg + Math.random())
    g(d, 'add', '-A')
    g(d, 'commit', '-q', ...(n ? ['--amend'] : []), '-m', msg)
    const id = g(d, 'rev-parse', '--short=9', 'HEAD')
    // A short id of digits only reads as a number, not a commit (commitIdsIn): take another.
    if (/[a-f]/.test(id) && /\d/.test(id)) return id
  }
}

describe('ship words', () => {
  it('names releases the way the person reads them', () => {
    expect(releaseWord('v2.1.3-beta.87')).toBe('beta.87')
    expect(releaseWord('v2.1.4')).toBe('2.1.4')
    expect(
      shipWords([
        { onMain: true, tag: 'v2.1.3-beta.87' },
        { onMain: true, testflight: '233' }
      ])
    ).toBe('in beta.87 and TestFlight 233')
    expect(shipWords([{ onMain: true, latestTag: 'v2.1.3-beta.87' }])).toBe('ships next beta')
    expect(shipWords([{ onMain: true, webOnly: true }])).toBe('live')
    expect(shipWords([{ onMain: true }])).toBe('on main')
    expect(shipWords([{ onMain: true, tag: 'v1' }, { onMain: false }])).toBeNull()
    expect(commitIdsIn('pushed as `dc922103`, iOS a1f8d2e; see #4161 and deadbeef')).toEqual([
      'dc922103',
      'a1f8d2e'
    ])
  })
})

describe('ship facts from real git repositories', () => {
  beforeEach(() => resetShipCache())
  const noCount = (): undefined => undefined

  it('a commit inside the latest release tag: "in beta.87"; after it: "ships next beta"', async () => {
    const d = repo()
    const a = commit(d, 'src/a.ts', 'feature a')
    g(d, 'tag', 'v2.1.3-beta.87')
    const b = commit(d, 'src/b.ts', 'feature b')
    expect(
      (
        await readShipFacts({
          cwd: null,
          projectPath: d,
          reply: `Pushed as ${a}.`,
          unmergedOf: noCount
        })
      ).words
    ).toBe('in beta.87')
    expect(
      (
        await readShipFacts({
          cwd: null,
          projectPath: d,
          reply: `Pushed as ${b}.`,
          unmergedOf: noCount
        })
      ).words
    ).toBe('ships next beta')
  })

  it('a TestFlight build commit holds it: "in TestFlight 233"', async () => {
    const d = repo()
    const a = commit(d, 'Sources/x.swift', 'fix x')
    commit(d, 'project.yml', 'iOS build 233 for TestFlight (1.0.4)')
    const b = commit(d, 'Sources/y.swift', 'fix y')
    expect(
      (await readShipFacts({ cwd: null, projectPath: d, reply: `iOS ${a}`, unmergedOf: noCount }))
        .words
    ).toBe('in TestFlight 233')
    expect(
      (await readShipFacts({ cwd: null, projectPath: d, reply: `iOS ${b}`, unmergedOf: noCount }))
        .words
    ).toBe('ships next TestFlight')
  })

  it('a website change (docs/ with a CNAME) on main is live', async () => {
    const d = repo()
    writeFileSync(join(d, 'README'), 'x')
    mkdirSync(join(d, 'docs'))
    writeFileSync(join(d, 'docs', 'CNAME'), 'example.com')
    g(d, 'add', '-A')
    g(d, 'commit', '-q', '-m', 'site')
    const a = commit(d, 'docs/index.html', 'menu on the right')
    expect(
      (
        await readShipFacts({
          cwd: null,
          projectPath: d,
          reply: `pushed as ${a}`,
          unmergedOf: noCount
        })
      ).words
    ).toBe('live')
  })

  it("an agent's own checkout with commits not on main: unmerged, no words", async () => {
    const d = repo()
    commit(d, 'a.ts', 'base')
    g(d, 'checkout', '-q', '-b', 'agent')
    commit(d, 'b.ts', 'work')
    const f = await readShipFacts({ cwd: d, projectPath: d, reply: 'DONE', unmergedOf: () => 1 })
    expect(f.unmerged).toBe(1)
    expect(f.words).toBeUndefined()
  })

  it('a multi-repo copy: each own checkout inside the folder counts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ship-copy-'))
    const desk = join(root, 'desktop')
    mkdirSync(desk)
    g(desk, 'init', '-q', '-b', 'main')
    commit(desk, 'a.ts', 'one')
    g(desk, 'tag', 'v2.1.3-beta.87')
    const f = await readShipFacts({
      cwd: root,
      projectPath: null,
      reply: 'Done.',
      unmergedOf: () => 0
    })
    expect(f).toMatchObject({ unmerged: 0, words: 'in beta.87' })
  })
})
