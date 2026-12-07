import { describe, expect, it, beforeEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'
import { LoginVault, type Cipher } from './login-vault'

const key = randomBytes(32)
const cipher: Cipher = {
  seal: (t) => {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', key, iv)
    const b = Buffer.concat([c.update(t, 'utf8'), c.final()])
    return Buffer.concat([iv, c.getAuthTag(), b])
  },
  open: (bytes) => {
    try {
      const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      d.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString('utf8')
    } catch {
      return null
    }
  }
}

const PW = 'Sup3r-s3cret-pa55word'
let dir: string
let path: string
const make = (): LoginVault => new LoginVault(path, () => cipher)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vault-'))
  path = join(dir, 'logins.vault')
})

describe('the login vault', () => {
  it('keeps nothing readable on disk: not the password, the user name, the site or the grants', () => {
    const v = make()
    const l = v.upsert({
      name: 'Acme',
      origins: ['acme.test'],
      username: 'me@acme.test',
      password: PW,
      totp: 'JBSWY3DPEHPK3PXP',
      scope: ['p1']
    })
    v.allow(l.id, 'p1', 'https://acme.test/login')
    const raw = readFileSync(path)
    for (const needle of [PW, 'me@acme.test', 'acme.test', 'JBSWY3DPEHPK3PXP', 'p1', 'Acme'])
      expect(raw.includes(Buffer.from(needle))).toBe(false)
    // and it reads back
    const again = make()
    expect(again.get(l.id)?.password).toBe(PW)
    expect(again.list()[0].allowedIn).toEqual(['p1'])
  })

  it('never hands a secret out through list()', () => {
    const v = make()
    v.upsert({
      name: 'Acme',
      origins: ['acme.test'],
      username: 'u',
      password: PW,
      totp: 'JBSWY3DPEHPK3PXP',
      scope: 'global'
    })
    const text = JSON.stringify(v.list())
    expect(text).not.toContain(PW)
    expect(text).not.toContain('JBSWY3DPEHPK3PXP')
    expect(v.list()[0].hasTotp).toBe(true)
  })

  it('a file changed by someone without the key grants nothing and is kept aside, not overwritten', () => {
    const v = make()
    v.upsert({ name: 'Acme', origins: ['acme.test'], username: 'u', password: PW, scope: ['p1'] })
    const raw = readFileSync(path)
    raw[raw.length - 3] ^= 0xff
    writeFileSync(path, raw)
    const forged = make()
    expect(forged.list()).toEqual([])
    // a forged plain JSON file is not taken either
    writeFileSync(
      path,
      JSON.stringify({ magic: 'superagent-logins', logins: [{ id: 'x', allowedIn: ['p1'] }] })
    )
    expect(make().list()).toEqual([])
    const fresh = make()
    fresh.list()
    fresh.upsert({
      name: 'B',
      origins: ['b.test'],
      username: 'u',
      password: 'pw-pw-pw',
      scope: 'global'
    })
    expect(readdirSync(dir).some((f) => f.includes('.unreadable-'))).toBe(true)
  })

  it('rejects sites it could never fill safely, and asks for a password on a new login', () => {
    const v = make()
    expect(() =>
      v.upsert({
        name: 'A',
        origins: ['http://acme.test'],
        username: 'u',
        password: PW,
        scope: 'global'
      })
    ).toThrow(/https/)
    expect(() =>
      v.upsert({ name: 'A', origins: ['acme.test'], username: 'u', scope: 'global' })
    ).toThrow(/password/)
    expect(() =>
      v.upsert({ name: 'A', origins: ['acme.test'], username: 'u', password: PW, scope: [] })
    ).toThrow(/project/)
    expect(() =>
      v.upsert({
        name: 'A',
        origins: ['acme.test'],
        username: 'u',
        password: PW,
        totp: 'nope!',
        scope: 'global'
      })
    ).toThrow(/2FA/)
  })

  it('an edit keeps the password when none is typed, and changing its sites takes back every "Always"', () => {
    const v = make()
    const l = v.upsert({
      name: 'A',
      origins: ['acme.test'],
      username: 'u',
      password: PW,
      scope: 'global'
    })
    v.allow(l.id, 'p1', 'https://acme.test/login')
    v.upsert({ id: l.id, name: 'A2', origins: ['acme.test'], username: 'u2', scope: 'global' })
    expect(v.get(l.id)).toMatchObject({
      name: 'A2',
      username: 'u2',
      password: PW,
      allowedIn: ['p1']
    })
    v.upsert({
      id: l.id,
      name: 'A2',
      origins: ['acme.test', 'evil.test'],
      username: 'u2',
      scope: 'global'
    })
    expect(v.get(l.id)?.allowedIn).toEqual([])
  })

  it('narrowing the scope drops the "Always" of projects left out', () => {
    const v = make()
    const l = v.upsert({
      name: 'A',
      origins: ['acme.test'],
      username: 'u',
      password: PW,
      scope: ['p1', 'p2']
    })
    v.allow(l.id, 'p1', 'https://acme.test/login')
    v.allow(l.id, 'p2', 'https://acme.test/login')
    v.upsert({ id: l.id, name: 'A', origins: ['acme.test'], username: 'u', scope: ['p2'] })
    expect(v.get(l.id)?.allowedIn).toEqual(['p2'])
  })

  it('"Always" holds on the page it was given for, not on another page of the site', () => {
    const v = make()
    const l = v.upsert({
      name: 'A',
      origins: ['acme.test'],
      username: 'u',
      password: PW,
      scope: 'global'
    })
    v.allow(l.id, 'p1', 'https://acme.test/login')
    expect(v.allowedAt(l.id, 'p1', 'https://acme.test/login')).toBe(true)
    expect(v.allowedAt(l.id, 'p1', 'https://acme.test/settings/delete-account')).toBe(false)
    expect(v.allowedAt(l.id, 'p2', 'https://acme.test/login')).toBe(false)
    v.disallow(l.id, 'p1')
    expect(v.allowedAt(l.id, 'p1', 'https://acme.test/login')).toBe(false)
    v.allow(l.id, 'p1', 'https://acme.test/login')
    v.upsert({
      id: l.id,
      name: 'A',
      origins: ['acme.test', 'b.test'],
      username: 'u',
      scope: 'global'
    })
    expect(v.allowedAt(l.id, 'p1', 'https://acme.test/login')).toBe(false)
  })

  it('without the Keychain key nothing is read or written', () => {
    const v = new LoginVault(path, () => null)
    expect(v.ready()).toBe(false)
    expect(() =>
      v.upsert({ name: 'A', origins: ['acme.test'], username: 'u', password: PW, scope: 'global' })
    ).toThrow(/Keychain/)
    expect(existsSync(path)).toBe(false)
  })

  it('knows every secret for the scrub, once loaded', () => {
    const v = make()
    v.upsert({
      name: 'A',
      origins: ['acme.test'],
      username: 'u',
      password: PW,
      totp: 'JBSWY3DPEHPK3PXP',
      scope: 'global'
    })
    expect(v.secrets()).toEqual([PW, 'JBSWY3DPEHPK3PXP'])
    v.markUsed(v.list()[0].id, 'p1')
    expect(v.list()[0]).toMatchObject({ useCount: 1, lastUsedIn: 'p1' })
  })
})
