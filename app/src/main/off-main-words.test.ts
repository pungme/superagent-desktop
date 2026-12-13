import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { offMainWords } from './ship-facts'

const g = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
    encoding: 'utf8'
  })

describe('what keeps an agent off main', () => {
  it('names the repo and the stray commit (#392: an iOS build bump)', () => {
    const root = mkdtempSync(join(tmpdir(), 'offmain-'))
    const repo = join(root, 'superagent-ios')
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    writeFileSync(join(repo, 'a'), '1')
    g(repo, 'add', '.')
    g(repo, 'commit', '-qm', 'first')
    g(repo, 'checkout', '-qb', 'work')
    writeFileSync(join(repo, 'a'), '2')
    g(repo, 'commit', '-qam', 'Bump build 243 for TestFlight')
    return offMainWords(repo, 1).then((w) => {
      expect(w).toMatch(
        /^superagent-ios: 1 commit off main \([0-9a-f]{7,} Bump build 243 for TestFlight\)$/
      )
    })
  })
})
