import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRemoteSession, type RunRecord, type RunStore } from './remote-session'
import type { AgentBackend, SessionHost } from '../agent-backend'

// Two stand-ins, because this Mac has no sshd account and no tmux:
//  - fake-ssh: same argument shape as ssh (options, `--`, host, command); runs the command locally with
//    HOME pointed at a temp folder. Host "down" is unreachable (exit 255); "notmux" has no tmux.
//  - fake tmux: `new-session -d -s NAME CMD` runs CMD detached, so it outlives the ssh process like tmux does.
// The attach script, fifo, offsets and markers are the real ones. Real tmux / a real sshd are NOT exercised here.
let dir = ''
let home = ''
let fakeSsh = ''
let fakeClaude = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'remote-env-'))
  home = join(dir, 'home')
  const bin = join(dir, 'bin')
  mkdirSync(home)
  mkdirSync(bin)
  fakeSsh = join(dir, 'fake-ssh')
  fakeClaude = join(dir, 'fake-claude')
  writeFileSync(
    join(bin, 'tmux'),
    `#!/bin/sh
case "$1" in
  new-session) shift; while [ "$1" != "-s" ]; do shift; done; name="$2"; cmd="$3"
    nohup sh -c "$cmd" >/dev/null 2>&1 </dev/null &
    echo $! > "${home}/tmux-$name.pid" ;;
  kill-session) kill $(cat "${home}/tmux-$3.pid") 2>/dev/null; true ;;
esac
`
  )
  writeFileSync(
    fakeSsh,
    `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
shift
host="$1"; shift
if [ "$host" = "down" ]; then echo "ssh: connect to host down port 22: Connection refused" >&2; exit 255; fi
export HOME="${home}"
if [ "$host" != "notmux" ]; then export PATH="${bin}:$PATH"; fi
exec sh -c "$1"
`
  )
  writeFileSync(
    fakeClaude,
    `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s1","cwd":"'"$PWD"'"}'
while IFS= read -r line; do
  case "$line" in *bye*) exit 3;; esac
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"got: '"$(echo "$line" | grep -o 'hello [a-z0-9]*')"'"}]}}'
done
`
  )
  for (const f of [fakeSsh, fakeClaude, join(bin, 'tmux')]) chmodSync(f, 0o755)
})
afterAll(() => {
  try {
    execFileSync('pkill', ['-f', fakeClaude])
  } catch {
    // none left
  }
  rmSync(dir, { recursive: true, force: true })
})

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await wait(50)
  }
}
const texts = (events: Record<string, unknown>[]): string[] =>
  events
    .filter((e) => e.type === 'assistant')
    .map((e) => ((e.message as { content: { text: string }[] }).content[0].text))

function memStore(): RunStore & { rec: RunRecord | null } {
  const s = {
    rec: null as RunRecord | null,
    get: () => s.rec,
    set: (r: RunRecord) => (s.rec = r),
    clear: () => (s.rec = null)
  }
  return s
}

function run(host: string, store: RunStore, extra: { backoffMs?: number[] } = {}) {
  const events: Record<string, unknown>[] = []
  const links: boolean[] = []
  let backend!: AgentBackend
  let exit: { code: number; reason?: string } | null = null
  const h: SessionHost = {
    ready: (b) => (backend = b),
    event: (e) => events.push(e),
    stderr: () => {},
    exit: (code, reason) => (exit = { code, reason }),
    resumeLost: () => {},
    limit: () => {}
  }
  startRemoteSession(
    {
      env: { id: 'e', name: 'e', host, cwd: dir, command: fakeClaude },
      chatId: 'chat1',
      sshBin: fakeSsh,
      store,
      backoffMs: extra.backoffMs ?? [100],
      onLink: (up) => links.push(up)
    },
    h
  )
  return { events, links, backend: () => backend, exit: () => exit }
}

describe('startRemoteSession (ssh and tmux stand-ins)', () => {
  it('starts the agent in the remote folder, streams both ways, and kill cleans up', async () => {
    const store = memStore()
    const s = run('box', store)
    await until(() => s.events.length >= 1)
    expect(s.events[0]).toMatchObject({ type: 'system', subtype: 'init' })
    expect(String(s.events[0].cwd)).toContain('remote-env-')
    expect(s.backend().send('hello one', [], [])).toBe(true)
    await until(() => texts(s.events).length === 1)
    expect(texts(s.events)).toEqual(['got: hello one'])
    expect(store.rec?.offset).toBeGreaterThan(0)
    const runDir = join(home, '.superagent/runs', store.rec!.run)
    expect(existsSync(runDir)).toBe(true)
    s.backend().kill()
    await until(() => s.exit() !== null)
    await until(() => !existsSync(runDir), 15000)
    expect(store.rec).toBeNull()
  })

  it('survives the link dropping: reattaches, loses nothing, repeats nothing, delivers a message sent while down', async () => {
    const store = memStore()
    const s = run('box', store)
    await until(() => s.events.length >= 1)
    s.backend().send('hello a', [], [])
    await until(() => texts(s.events).length === 1)
    // The link dies (Mac sleep / Wi-Fi): kill the local ssh. The "remote" agent must keep running.
    process.kill(s.backend().pid!, 'SIGKILL')
    await until(() => s.links.includes(false))
    s.backend().send('hello b', [], []) // typed while down: queued
    await until(() => s.links.includes(true))
    await until(() => texts(s.events).length === 2)
    expect(texts(s.events)).toEqual(['got: hello a', 'got: hello b'])
    expect(s.events.filter((e) => e.type === 'system')).toHaveLength(1) // init not replayed
    s.backend().kill()
    await until(() => s.exit() !== null)
  })

  it('a second Superagent start with the same record picks the running agent up where the first stopped', async () => {
    const store = memStore()
    const a = run('box', store, { backoffMs: [60_000] })
    await until(() => a.events.length >= 1)
    a.backend().send('hello a', [], [])
    await until(() => texts(a.events).length === 1)
    process.kill(a.backend().pid!, 'SIGKILL') // the app quit; the agent stays in tmux
    await wait(300)
    const b = run('box', store) // after a restart: same record, new process
    await until(() => b.exit() === null && b.events.length === 0 ? (b.backend().send('hello c', [], []), true) : true)
    await until(() => texts(b.events).length === 1)
    expect(texts(b.events)).toEqual(['got: hello c']) // not a's events again
    b.backend().kill()
    await until(() => b.exit() !== null)
  })

  it('tells the host when the agent itself ends, with its status', async () => {
    const store = memStore()
    const s = run('box', store)
    await until(() => s.events.length >= 1)
    s.backend().send('bye', [], [])
    await until(() => s.exit() !== null)
    expect(s.exit()!.code).toBe(3)
    expect(store.rec).toBeNull() // the next start is a fresh run
  })

  it('names a missing tmux and an unreachable host in words', async () => {
    const a = run('notmux', memStore())
    await until(() => a.exit() !== null)
    expect(a.exit()).toMatchObject({ code: 127 })
    expect(a.exit()!.reason).toMatch(/tmux is not installed on notmux/)
    const b = run('down', memStore())
    await until(() => b.exit() !== null)
    expect(b.exit()!.code).toBe(255)
    expect(b.exit()!.reason).toMatch(/Could not reach down/)
  })
})
