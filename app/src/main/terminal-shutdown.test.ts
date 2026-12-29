import { describe, expect, it, vi } from 'vitest'
import { Terminals, type PtyLike } from './terminal-core'

function setup(platform = 'darwin') {
  const exits: Array<() => void> = []
  const kills: ReturnType<typeof vi.fn>[] = []
  const data: Array<(d: string) => void> = []
  const emitData = vi.fn(),
    emitExit = vi.fn()
  const t = new Terminals({
    platform,
    env: {},
    home: '/test',
    dirExists: () => true,
    emitData,
    emitExit,
    spawn: () => {
      const kill = vi.fn()
      kills.push(kill)
      return {
        pid: kills.length,
        kill,
        write() {},
        resize() {},
        onData: (cb) => {
          data.push(cb)
          return { dispose() {} }
        },
        onExit: (cb) => {
          exits.push(() => cb({ exitCode: 0 }))
          return { dispose() {} }
        }
      } satisfies PtyLike
    }
  })
  return { t, exits, kills, data, emitData, emitExit }
}

describe('terminal shutdown', () => {
  it('waits for all native exits, including tabs already removed from the UI', async () => {
    const { t, exits, kills, data, emitData, emitExit } = setup()
    const a = t.create('chat', '/test')!
    t.create('chat', '/test')
    t.close(a.id)
    const stopped = t.shutdown()
    expect(t.shutdown()).toBe(stopped)
    expect(t.create('late', '/test')).toBeNull()
    expect(kills.every((k) => k.mock.calls.length > 0)).toBe(true)
    let done = false
    void stopped.then(() => {
      done = true
    })
    exits[1]()
    await new Promise(setImmediate)
    expect(done).toBe(false)
    data[0]('late output')
    exits[0]()
    expect(done).toBe(false)
    await expect(stopped).resolves.toBe(0)
    expect(emitData).not.toHaveBeenCalled()
    expect(emitExit).not.toHaveBeenCalled()
  })
  it.each(['darwin', 'win32'])('bounds the wait and escalates safely on %s', async (platform) => {
    const { t, kills } = setup(platform)
    t.create('chat', '/test')
    await expect(t.shutdown(5, 25)).resolves.toBe(1)
    expect(kills[0].mock.calls).toEqual([
      [undefined],
      [platform === 'win32' ? undefined : 'SIGKILL']
    ])
  })
  it('does not wait for a shell that already exited', async () => {
    const { t, exits, kills } = setup()
    t.create('chat', '/test')
    exits[0]()
    await expect(t.shutdown()).resolves.toBe(0)
    expect(kills[0]).not.toHaveBeenCalled()
  })
  it('a throwing kill does not masquerade as an exit', async () => {
    const { t, kills } = setup()
    t.create('chat', '/test')
    kills[0].mockImplementation(() => {
      throw new Error('gone')
    })
    await expect(t.shutdown(5, 25)).resolves.toBe(1)
  })
})
