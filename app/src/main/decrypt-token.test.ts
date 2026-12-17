import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ safeStorage: {}, app: { getPath: () => '/tmp' } }))
import { decryptToken } from './accounts'

const b64 = (b: Buffer): string => b.toString('base64')
describe('decryptToken', () => {
  it('never turns an undecryptable blob into a token', () => {
    const blob = Buffer.concat([Buffer.from('v10'), Buffer.from([0xff, 0xfe, 0x80, 0x91, 0xc3, 0x28])])
    const enc = { isEncryptionAvailable: () => true, decryptString: () => { throw new Error('no key') } }
    expect(decryptToken(b64(blob), enc)).toBeNull()
  })
  it('decrypts a good blob', () => {
    const enc = { isEncryptionAvailable: () => true, decryptString: () => "sk-ant-oat01-abc" }
    expect(decryptToken(b64(Buffer.from('v10xxxx')), enc)).toBe('sk-ant-oat01-abc')
  })
  it('keeps a plain token stored without encryption, rejects garbage', () => {
    const enc = { isEncryptionAvailable: () => false, decryptString: () => '' }
    expect(decryptToken(b64(Buffer.from('sk-ant-oat01-abc')), enc)).toBe('sk-ant-oat01-abc')
    expect(decryptToken(b64(Buffer.from([0xff, 0xfe, 0x41])), enc)).toBeNull()
  })
})
