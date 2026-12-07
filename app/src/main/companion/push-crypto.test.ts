import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  derivePushKey,
  sealPush,
  openPush,
  opaqueCollapseId,
  encryptedPayload,
  NEUTRAL_ALERT,
  type PushContent
} from './push-crypto'
import { deriveKeys } from './crypto'

const vectorsPath = join(__dirname, '../../shared/fixtures/companion/crypto-vectors.json')
const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8'))
const secret = Buffer.from(vectors.secretHex, 'hex')
const machineId: string = vectors.machineId

const content: PushContent = {
  title: 'Claude wants to act',
  subtitle: 'Studio Mac · rowfill',
  body: 'rm -rf build',
  category: 'APPROVAL',
  threadId: 'c1',
  interruption: 'time-sensitive',
  kind: 'approval',
  chatId: 'c1',
  workspaceId: 'w1',
  approvalId: 'gate-3'
}

describe('push crypto', () => {
  it('derives a push key distinct from both frame keys', () => {
    const k = derivePushKey(secret, machineId)
    const frames = deriveKeys(secret, machineId)
    expect(k.length).toBe(32)
    expect(k.equals(frames.m2p)).toBe(false)
    expect(k.equals(frames.p2m)).toBe(false)
    expect(derivePushKey(secret, 'cd'.repeat(32)).equals(k)).toBe(false)
  })

  it('round-trips, and refuses the wrong key, the wrong Mac and tampering', () => {
    const k = derivePushKey(secret, machineId)
    const blob = sealPush(k, machineId, content)
    expect(openPush(k, machineId, blob)).toEqual(content)
    expect(openPush(derivePushKey(Buffer.alloc(32, 9), machineId), machineId, blob)).toBeNull()
    expect(openPush(k, 'cd'.repeat(32), blob)).toBeNull()
    const raw = Buffer.from(blob, 'base64')
    raw[20] ^= 1
    expect(openPush(k, machineId, raw.toString('base64'))).toBeNull()
    expect(openPush(k, machineId, 'AAAA')).toBeNull()
  })

  it('uses a fresh nonce each time and pads so length hides the text', () => {
    const k = derivePushKey(secret, machineId)
    const a = sealPush(k, machineId, content)
    const b = sealPush(k, machineId, content)
    expect(a).not.toBe(b)
    const short = sealPush(k, machineId, { ...content, body: 'x' })
    const long = sealPush(k, machineId, { ...content, body: 'x'.repeat(20) })
    expect(Buffer.from(short, 'base64').length).toBe(Buffer.from(long, 'base64').length)
    expect((Buffer.from(a, 'base64').length - 28) % 128).toBe(0)
  })

  it('puts nothing readable in the clear part of the payload', () => {
    const k = derivePushKey(secret, machineId)
    const payload = encryptedPayload(sealPush(k, machineId, content))
    const clear = JSON.stringify({ ...payload, sa: { ...(payload.sa as object), e: '' } })
    for (const s of ['rowfill', 'Studio Mac', 'rm -rf', 'gate-3', 'Claude', 'APPROVAL', 'c1', 'w1'])
      expect(clear).not.toContain(s)
    expect(payload).toMatchObject({
      aps: { alert: NEUTRAL_ALERT, 'mutable-content': 1 },
      sa: { v: 1 }
    })
    const cid = opaqueCollapseId(k, 'gate-3')
    expect(cid).toMatch(/^[0-9a-f]{32}$/)
    expect(cid).toBe(opaqueCollapseId(k, 'gate-3'))
    expect(cid).not.toBe(opaqueCollapseId(k, 'gate-4'))
  })

  it('matches the shared vector the phone decodes', () => {
    const k = derivePushKey(secret, machineId)
    const nonce = Buffer.from(vectors.push.nonceHex, 'hex')
    if (process.env.REGEN_PUSH_VECTOR) {
      vectors.push.keyHex = k.toString('hex')
      vectors.push.blob = sealPush(k, machineId, vectors.push.content, nonce)
      writeFileSync(vectorsPath, JSON.stringify(vectors, null, 2) + '\n')
    }
    expect(k.toString('hex')).toBe(vectors.push.keyHex)
    expect(sealPush(k, machineId, vectors.push.content, nonce)).toBe(vectors.push.blob)
    expect(openPush(k, machineId, vectors.push.blob)).toEqual(vectors.push.content)
  })
})
