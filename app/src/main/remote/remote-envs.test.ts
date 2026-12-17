import { describe, it, expect } from 'vitest'
import { createRemoteEnvs, type Kv } from './remote-envs'

const kv = (): Kv => {
  const m = new Map<string, string>()
  return { get: (k) => m.get(k), set: (k, v) => void m.set(k, v) }
}

describe('remote environments store', () => {
  it('adds, lists, refuses a bad host and removes', () => {
    const s = createRemoteEnvs(kv())
    const a = s.add({ name: 'Hetzner', host: 'root@203.0.113.7', cwd: '/srv/app' })
    expect(a.ok && a.env.name).toBe('Hetzner')
    expect(s.add({ host: '-oProxyCommand=x' }).ok).toBe(false)
    expect(s.list()).toHaveLength(1)
    if (a.ok) s.remove(a.env.id)
    expect(s.list()).toHaveLength(0)
  })
  it('a chat keeps the machine it first got; the default only fills chats with no record', () => {
    const s = createRemoteEnvs(kv())
    const a = s.add({ host: 'h1' })
    const b = s.add({ host: 'h2' })
    if (!a.ok || !b.ok) throw new Error('add')
    expect(s.envForChat('c1')).toBeNull() // nothing set: this Mac
    s.setDefault(a.env.id)
    expect(s.envForChat('c1')?.host).toBe('h1')
    s.setDefault(b.env.id)
    expect(s.envForChat('c1')?.host).toBe('h1') // stays where its session lives
    expect(s.envForChat('c2')?.host).toBe('h2')
    expect(s.envForChat('c3', false)).toBeNull() // a Conductor's Main needs this Mac's tools
    s.bindChat('c2', null)
    expect(s.envForChat('c2')).toBeNull()
    s.remove(b.env.id)
    expect(s.defaultId()).toBeNull()
  })
  it('keeps a run record per chat and clears it', () => {
    const s = createRemoteEnvs(kv())
    const r = s.runStore('c1')
    expect(r.get()).toBeNull()
    r.set({ run: 'sa-c1-abc', offset: 12 })
    expect(r.get()).toEqual({ run: 'sa-c1-abc', offset: 12 })
    r.clear()
    expect(r.get()).toBeNull()
  })
})
