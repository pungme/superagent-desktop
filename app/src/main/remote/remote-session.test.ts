import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { startRemoteSession } from './remote-session'
import type { AgentBackend, SessionHost } from '../agent-backend'

// A local SSH stand-in: same argument shape as ssh (options, `--`, host, command), it runs the
// command with sh instead of dialling anywhere. The "remote" claude prints stream-json for each
// user line it reads. A host named "down" behaves like an unreachable server (exit 255).
let dir = ''
let fakeSsh = ''
let fakeClaude = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'remote-env-'))
  fakeSsh = join(dir, 'fake-ssh')
  fakeClaude = join(dir, 'fake-claude')
  writeFileSync(
    fakeSsh,
    `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
shift
host="$1"; shift
if [ "$host" = "down" ]; then echo "ssh: connect to host down port 22: Connection refused" >&2; exit 255; fi
exec sh -c "$1"
`
  )
  writeFileSync(
    fakeClaude,
    `#!/bin/sh
echo "Welcome banner, not json"
echo '{"type":"system","subtype":"init","session_id":"s1","cwd":"'"$PWD"'"}'
while IFS= read -r line; do
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"got: '"$(echo "$line" | grep -o 'hello [a-z]*')"'"}]}}'
  echo '{"type":"result","subtype":"success"}'
done
`
  )
  chmodSync(fakeSsh, 0o755)
  chmodSync(fakeClaude, 0o755)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function run(host: string) {
  const events: Record<string, unknown>[] = []
  let backend!: AgentBackend
  const done = new Promise<{ code: number; reason?: string }>((resolve) => {
    const h: SessionHost = {
      ready: (b) => (backend = b),
      event: (e) => events.push(e),
      stderr: () => {},
      exit: (code, reason) => resolve({ code, reason }),
      resumeLost: () => {},
      limit: () => {}
    }
    startRemoteSession(
      { env: { id: 'e', name: 'e', host, cwd: dir, command: fakeClaude }, sshBin: fakeSsh },
      h
    )
  })
  return { events, done, backend: () => backend }
}

describe('startRemoteSession (local ssh stand-in)', () => {
  it('runs the agent in the remote folder and streams its events back', async () => {
    const s = run('box')
    await new Promise((r) => setTimeout(r, 400))
    expect(s.events[0]).toMatchObject({ type: 'system', subtype: 'init' })
    expect(String(s.events[0].cwd)).toContain('remote-env-') // cd into the remote folder happened
    expect(s.backend().send('hello world', [], [])).toBe(true)
    await new Promise((r) => setTimeout(r, 400))
    const types = s.events.map((e) => e.type)
    expect(types).toEqual(['system', 'assistant', 'result']) // the banner line was skipped
    s.backend().kill()
    await s.done
  })

  it('reports an unreachable server in words, not as the agent failing', async () => {
    const r = await run('down').done
    expect(r.code).toBe(255)
    expect(r.reason).toMatch(/Could not reach down/)
  })
})
