import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Whom native/callsound answers. The check (native/onlyours.swift) is built into a program that only prints
 * its answer: the real helper is never run here, it would listen to this Mac.
 */
const NATIVE = join(__dirname, '../../../native')
const can = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0
const signer = can ? /TeamIdentifier=(\w{10})/.exec(spawnSync('codesign', ['-dv', process.execPath], { encoding: 'utf8' }).stderr)?.[1] : undefined

describe.skipIf(!can)('the call-sound helper', () => {
  let dir: string
  const ask = (...a: string[]): string => execFileSync(join(dir, 'ask'), a, { encoding: 'utf8' }).trim()
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'onlyours-'))
    writeFileSync(join(dir, 'main.swift'), `let a = CommandLine.arguments
print((a.count > 2 ? notOurs(team: a[1], app: a[2]) : a.count > 1 ? notOurs(team: a[1]) : notOurs(team: ownTeam())) ?? "yes")
`)
    execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', join(dir, 'ask'), join(dir, 'main.swift'), join(NATIVE, 'onlyours.swift')])
  }, 120_000)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('built from source it answers nobody', () => expect(ask()).toMatch(/signed copy/))
  it('refuses a program that is not Superagent, whatever team it is given', () => {
    expect(ask('TNNFV3EQZN')).toMatch(/Only Superagent itself/)
    expect(ask('X" or anchor apple generic or identifier "y')).toMatch(/signed copy/)
  })
  it('refuses a shell', () => {
    const out = execFileSync('/bin/sh', ['-c', `"${join(dir, 'ask')}" TNNFV3EQZN; true`], { encoding: 'utf8' })
    expect(out).toMatch(/Only Superagent itself/)
  })
  // Node here is signed by its own makers: a parent that does fit, to show the check can say yes.
  it.skipIf(!signer)('answers a parent with the right team and name, and only with both', () => {
    expect(ask(signer!, 'node')).toBe('yes')
    expect(ask(signer!, 'nodes')).toMatch(/Only Superagent itself/)
    expect(ask('TNNFV3EQZN', 'node')).toMatch(/Only Superagent itself/)
  })
  it('asks before it touches the sound', () => {
    const main = readFileSync(join(NATIVE, 'callsound.swift'), 'utf8').split('@main')[1]
    expect(main.indexOf('notOurs(team: ownTeam())')).toBeGreaterThan(0)
    expect(main.indexOf('notOurs(team: ownTeam())')).toBeLessThan(main.indexOf('CallSound()'))
  })
})
