import { describe, expect, it } from 'vitest'
import { etimeSeconds, isOrphanStub, parsePs } from './stub-reaper'

const NODE = '/Users/x/.nvm/versions/node/v22.23.4/bin/node'
const STUB = `${NODE} /tmp/ba/fake/claude -p --output-format stream-json --input-format stream-json`

describe('orphaned stub agents', () => {
  it('reads ps etime', () => {
    expect(etimeSeconds('00:05')).toBe(5)
    expect(etimeSeconds('01:02:03')).toBe(3723)
    expect(etimeSeconds('04-08:05:12')).toBe(4 * 86400 + 8 * 3600 + 5 * 60 + 12)
  })

  it('takes only an hour-old, parentless node stub from a temp folder', () => {
    const row = { pid: 9, ppid: 1, ageS: 4 * 86400, command: STUB }
    expect(isOrphanStub(row)).toBe(true)
    expect(
      isOrphanStub({
        ...row,
        command: `${NODE} /var/folders/4m/bs0/T/cove-mic-fake-bt0g1x/claude -p --output-format`
      })
    ).toBe(true)
    expect(isOrphanStub({ ...row, command: `${NODE} /private/tmp/x/ba-fake-1/codex exec` })).toBe(
      true
    )
    // A parent still there (a running e2e), or young: left alone.
    expect(isOrphanStub({ ...row, ppid: 500 })).toBe(false)
    expect(isOrphanStub({ ...row, ageS: 600 })).toBe(false)
    // Real agents: the installed CLI, never a temp fake folder.
    expect(
      isOrphanStub({ ...row, command: '/Users/x/.local/bin/claude -p --output-format stream-json' })
    ).toBe(false)
    expect(isOrphanStub({ ...row, command: `${NODE} /Users/x/.npm/claude-code/cli.js -p` })).toBe(
      false
    )
    expect(
      isOrphanStub({ ...row, command: `${NODE} /var/folders/4m/b/T/cove-todos-Ab12/claude -p` })
    ).toBe(true)
    expect(isOrphanStub({ ...row, command: `${NODE} /Users/x/fake/claude -p` })).toBe(false)
    expect(isOrphanStub({ ...row, command: `${NODE} /tmp/ba/fake/server.js` })).toBe(false)
  })

  it('parses ps rows', () => {
    const rows = parsePs(`  168     1 04-08:05:12 ${STUB}\n  44938 44000 00:00 -zsh\n`)
    expect(rows).toEqual([
      { pid: 168, ppid: 1, ageS: 4 * 86400 + 8 * 3600 + 5 * 60 + 12, command: STUB },
      { pid: 44938, ppid: 44000, ageS: 0, command: '-zsh' }
    ])
  })
})
