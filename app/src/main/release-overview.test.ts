import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parseLog, readRepoUnreleased } from './release-overview'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'rel-'))
  dirs.push(d)
  const g = (...a: string[]): string =>
    execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' })
  g('init', '-q', '-b', 'main')
  return d
}
function commit(d: string, msg: string): void {
  writeFileSync(join(d, `f-${Math.random()}.txt`), msg)
  execFileSync('git', ['-C', d, 'add', '-A'])
  execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', msg])
}

describe('main/release-overview', () => {
  it('parses a log, dropping bookkeeping', () => {
    const r = parseLog('a\t100\tFix it\nb\t200\t2.1.4-beta.5\nc\t300\tx [skip ci]\n')
    expect(r.subjects).toEqual(['Fix it'])
    expect(r.newestAt).toBe(100_000)
  })

  it('a version-tagged repo: commits after the newest tag', async () => {
    const d = repo()
    commit(d, 'First')
    execFileSync('git', ['-C', d, 'tag', 'v2.1.4-beta.4'])
    commit(d, 'Add the overview')
    commit(d, '2.1.4-beta.5')
    const r = await readRepoUnreleased(d, 'desktop')
    expect(r).toMatchObject({ since: 'beta.4', kind: 'tag', count: 1, subjects: ['Add the overview'] })
  })

  it('nothing after the tag: nothing waits', async () => {
    const d = repo()
    commit(d, 'First')
    execFileSync('git', ['-C', d, 'tag', 'v1.0.0'])
    expect((await readRepoUnreleased(d, 'x'))?.count).toBe(0)
  })

  it('an iOS repo: commits after the newest TestFlight build', async () => {
    const d = repo()
    commit(d, 'Old work')
    commit(d, 'iOS 1.0.6 build 240 for TestFlight')
    commit(d, 'Keep a message where it was sent')
    const r = await readRepoUnreleased(d, 'ios')
    expect(r).toMatchObject({ since: 'TestFlight 240', kind: 'testflight', count: 1 })
    // A build cut for App Store review counts as the last release too.
    commit(d, 'iOS 1.0.6 build 241 for App Store review')
    commit(d, 'Newer work')
    expect(await readRepoUnreleased(d, 'ios')).toMatchObject({ since: 'TestFlight 241', count: 1 })
  })

  it('a repo with no release marker is not reported', async () => {
    const d = repo()
    commit(d, 'Only commit')
    expect(await readRepoUnreleased(d, 'site')).toBeNull()
  })
})
