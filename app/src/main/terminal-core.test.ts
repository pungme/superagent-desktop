/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest'
import { createRequire } from 'module'
import { fixSpawnHelper } from './terminal-helper'
import { Terminals, type PtyLike } from './terminal-core'

class FakePty implements PtyLike {
  pid = 1
  written: string[] = []
  killed = false
  size = [0, 0]
  private d: Array<(s: string) => void> = []
  private x: Array<(e: { exitCode: number }) => void> = []
  onData(cb: (s: string) => void) {
    this.d.push(cb)
    return { dispose: () => {} }
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.x.push(cb)
    return { dispose: () => {} }
  }
  write(s: string) {
    this.written.push(s)
  }
  resize(c: number, r: number) {
    this.size = [c, r]
  }
  kill() {
    this.killed = true
  }
  out(s: string) {
    this.d.forEach((f) => f(s))
  }
  end(code = 0) {
    this.x.forEach((f) => f({ exitCode: code }))
  }
}

function make() {
  const ptys: FakePty[] = []
  const args: unknown[] = []
  const events: string[] = []
  const t = new Terminals({
    spawn: (file, a, o) => {
      args.push({ file, a, o })
      const p = new FakePty()
      ptys.push(p)
      return p
    },
    env: { SHELL: '/bin/zsh', PATH: '/usr/bin', COVE_X: '1' },
    platform: 'darwin',
    home: '/Users/x',
    dirExists: (p) => p === '/work/a',
    emitData: (_id, d) => events.push(`d:${d}`),
    emitExit: (_id, c) => events.push(`x:${c}`)
  })
  return { t, ptys, args, events }
}

describe('terminal manager', () => {
  it('opens a login shell in the chat folder, or home when it is gone', () => {
    const { t, args } = make()
    t.create('chat1', '/work/a')
    t.create('chat1', '/work/gone')
    expect((args[0] as any).o.cwd).toBe('/work/a')
    expect((args[0] as any).a).toEqual(['-l'])
    expect((args[1] as any).o.cwd).toBe('/Users/x')
    expect((args[0] as any).o.env.COVE_X).toBeUndefined()
  })
  it('keeps output for a window that attaches later, and lists tabs per chat', () => {
    const { t, ptys } = make()
    const a = t.create('c1', '/work/a')!
    t.create('c2', '/work/a')
    ptys[0].out('hello\r\n')
    expect(t.kept(a.id)).toBe('hello\r\n')
    expect(t.list('c1')).toHaveLength(1)
    expect(t.list('c2')).toHaveLength(1)
  })
  it('writes only to a live tab and ignores junk', () => {
    const { t, ptys } = make()
    const a = t.create('c1', '/work/a')!
    t.write(a.id, 'ls\r')
    t.write(a.id, 42 as unknown as string)
    t.write('nope', 'x')
    expect(ptys[0].written).toEqual(['ls\r'])
    ptys[0].end(0)
    t.write(a.id, 'late')
    expect(ptys[0].written).toEqual(['ls\r'])
    expect(t.list('c1')[0].exited).toBe(0)
  })
  it('kills the shells with the chat, and caps the tabs', () => {
    const { t, ptys } = make()
    for (let i = 0; i < 8; i++) expect(t.create('c1', '/work/a')).not.toBeNull()
    expect(t.create('c1', '/work/a')).toBeNull()
    t.create('c2', '/work/a')
    t.closeDesk('c1')
    expect(ptys.slice(0, 8).every((p) => p.killed)).toBe(true)
    expect(ptys[8].killed).toBe(false)
    expect(t.list('c1')).toEqual([])
    t.closeAll()
    expect(ptys[8].killed).toBe(true)
  })
})

describe('node-pty itself (the real module, the Mac’s shell)', () => {
  it('runs a login shell and echoes', async () => {
    let pty: typeof import('node-pty')
    try {
      pty = createRequire(import.meta.url)('node-pty')
    } catch {
      return // no native module on this machine: the packaged-build check covers it
    }
    fixSpawnHelper()
    const p = pty.spawn('/bin/sh', ['-c', 'echo pty-works; exit 3'], {
      cwd: '/tmp',
      env: { PATH: '/usr/bin:/bin' },
      cols: 80,
      rows: 24
    })
    let out = ''
    p.onData((d) => (out += d))
    const code = await new Promise<number>((r) => p.onExit((e) => r(e.exitCode)))
    expect(out).toContain('pty-works')
    expect(code).toBe(3)
  })
})
