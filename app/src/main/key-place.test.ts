import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { replaceable } from './key-place'

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'key-place-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('could an agent have put it there', () => {
  it('not a program of the system', () => {
    for (const p of ['/bin/sh', '/usr/bin/true', '/bin/../bin/sh']) expect(replaceable(p)).toBe(false)
  })
  it('a program of the person’s own, also one made read-only', () => {
    mkdirSync(join(dir, 'bin'))
    const p = join(dir, 'bin/tool')
    writeFileSync(p, 'x')
    expect(replaceable(p)).toBe(true)
    chmodSync(p, 0o555)
    chmodSync(join(dir, 'bin'), 0o555)
    expect(replaceable(p)).toBe(true)
    chmodSync(join(dir, 'bin'), 0o755)
  })
  it('one that is not there, or cannot be looked at', () => {
    expect(replaceable('/usr/bin/no-such-program-here')).toBe(true)
  })
})
