import { describe, it, expect } from 'vitest'
import { checkRemoteEnv, remoteCommand, shellQuote, sshArgs, sshFailureLine } from './remote-env'

describe('checkRemoteEnv', () => {
  it('accepts user@host, an alias and a port', () => {
    const r = checkRemoteEnv({ host: 'root@203.0.113.7', port: 2222, cwd: '/srv/app' })
    expect(r.ok && r.env).toMatchObject({ host: 'root@203.0.113.7', port: 2222, command: 'claude' })
    expect(checkRemoteEnv({ host: 'hetzner-1' }).ok).toBe(true)
  })
  it('refuses what ssh would read as an option or a shell trick', () => {
    for (const host of ['-oProxyCommand=x', 'a b', 'a;rm -rf /', '', 'host`id`'])
      expect(checkRemoteEnv({ host }).ok).toBe(false)
    expect(checkRemoteEnv({ host: 'h', cwd: 'relative' }).ok).toBe(false)
    expect(checkRemoteEnv({ host: 'h', command: 'claude; id' }).ok).toBe(false)
    expect(checkRemoteEnv({ host: 'h', port: 70000 }).ok).toBe(false)
  })
})

describe('commands', () => {
  it('quotes every argument for the remote shell', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`)
    const env = { id: 'a', name: 'a', host: 'h', cwd: "/srv/my app", command: 'claude' }
    const c = remoteCommand(env, ['--model', "x'y"])
    expect(c.startsWith('bash -lc ')).toBe(true)
    expect(c).toContain('exec claude')
  })
  it('never prompts and ends options before the host', () => {
    const a = sshArgs({ id: 'a', name: 'a', host: 'u@h', port: 22 }, 'true')
    expect(a).toContain('BatchMode=yes')
    expect(a.slice(-3)).toEqual(['--', 'u@h', 'true'])
  })
  it('explains the usual failures in one line', () => {
    expect(sshFailureLine('Permission denied (publickey).', 'h')).toMatch(/refused the Mac's keys/)
    expect(sshFailureLine('ssh: connect to host h port 22: Connection refused', 'h')).toMatch(/Could not reach/)
  })
})
