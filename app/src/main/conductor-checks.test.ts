import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onMain, urlState } from './conductor-checks'
import { toolingNote, toolingStuckIn } from '../shared/tooling-stuck'
import { ROLES, withRole } from '../shared/conductor-roles'
import { silentMessage } from '../shared/supervision'

const git = (cwd: string, ...a: string[]): string =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' }).trim()

describe('conductor_check', () => {
  it('on_main: a commit on main, and one that is not', async () => {
    const origin = mkdtempSync(join(tmpdir(), 'chk-o-'))
    git(origin, 'init', '-q', '-b', 'main')
    writeFileSync(join(origin, 'a'), '1')
    git(origin, 'add', '.')
    git(origin, 'commit', '-qm', 'one')
    const work = mkdtempSync(join(tmpdir(), 'chk-w-'))
    git(work, 'clone', '-q', origin, '.')
    git(work, 'checkout', '-qb', 'fix')
    writeFileSync(join(work, 'b'), '2')
    git(work, 'add', '.')
    git(work, 'commit', '-qm', 'two')
    expect(await onMain(work, 'main')).toMatch(/IS on origin\/main/)
    expect(await onMain(work, 'fix')).toMatch(/is NOT on origin\/main: 1 commit/)
    expect(await onMain(work, 'nope')).toMatch(/not a commit/)
    expect(await onMain(work, 'a; rm -rf /')).toMatch(/Not a usable ref/)
  })
  it('url: status, expected text, refusal of other schemes', async () => {
    const srv = createServer((_q, r) => r.end('<html><body><h1>Payout card 0%</h1></body></html>'))
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
    const port = (srv.address() as { port: number }).port
    const r = await urlState(`http://127.0.0.1:${port}/`, 'Payout card')
    srv.close()
    expect(r).toMatch(/^200 /)
    expect(r).toContain('contains "Payout card": YES')
    expect(await urlState('file:///etc/passwd')).toMatch(/Only http/)
  })
})

describe('an agent stuck on a tooling problem', () => {
  it('reads the real shapes', () => {
    expect(toolingStuckIn('zsh: command not found: gh')?.tool).toBe('gh')
    expect(toolingStuckIn('The release script stops with "gh is not installed".')?.tool).toBe('gh')
    expect(toolingStuckIn('npm: command not found')?.tool).toBe('node')
    expect(toolingStuckIn('bash: jq: command not found')?.tool).toBe('jq')
    expect(toolingStuckIn('All checks passed and the release is live.')).toBeNull()
  })
  it('rides on the stalled notice', () => {
    const m = silentMessage([
      { ticket: 347, title: 'Release', silence: { silentMs: 3_600_000, limitMs: 1_800_000, network: false }, last: 'cannot find gh, stopping', retrying: false } as never
    ])
    expect(m).toContain('TOOLING PROBLEM')
    expect(toolingNote('fine')).toBe('')
  })
})

describe('roles', () => {
  it('prefix the brief', () => {
    for (const r of ROLES) expect(withRole(r, 'do x')).toMatch(/^ROLE: /)
    expect(withRole(undefined, 'do x')).toBe('do x')
  })
})
