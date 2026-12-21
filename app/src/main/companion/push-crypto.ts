import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'crypto'

/**
 * End-to-end encrypted push notifications (SPEC §2.5, push).
 *
 * A push to a locked phone goes Mac → relay → Apple (APNs) → phone. Neither
 * the relay nor Apple should read it, so the real title, body and the ids the
 * phone needs to open the right chat travel sealed with a key only this Mac
 * and that phone hold. What APNs shows if the phone cannot decrypt (an older
 * app, a phone not yet unlocked since it restarted, a timeout) is the neutral
 * fallback below and nothing else.
 *
 *   key_push = HKDF-SHA256(k, salt = machineId, info = "sa-push")
 *   blob     = base64( nonce(12, random) ‖ ciphertext ‖ tag(16) )   AES-256-GCM
 *   AAD      = machineId ‖ "push"
 *
 * Same secret `k` as the relay traffic (from the pairing QR), its own HKDF
 * label so the push key can never collide with a frame key. Pushes are
 * independent messages with no connection to pin a counter to, so the nonce is
 * random: 96 random bits over a handful of pushes a day is far from the GCM
 * birthday bound. The plaintext is padded to a multiple of PAD bytes so the
 * blob's length says little about how long the message is.
 *
 * The Swift side (Shared/PushCrypto.swift, run by the Notification Service
 * Extension) mirrors this; both test suites decode the same vector in
 * fixtures/companion/crypto-vectors.json.
 */

export const PUSH_INFO = 'sa-push'
const PAD = 128

/** What APNs shows when the phone cannot open the blob. Says nothing about the work. */
export const NEUTRAL_ALERT = { title: 'Superagent', body: 'An agent needs you' } as const

/** The sealed part of a push: everything the phone shows or routes on. */
export interface PushContent {
  title: string
  subtitle?: string
  body: string
  category: string
  threadId: string
  interruption: 'active' | 'time-sensitive'
  kind: string
  chatId: string | null
  workspaceId: string | null
  approvalId: string | null
  /** A question the phone answers from the notification (shared/push-digest.ts `PushAsk`). */
  ask?: { question: string; options: string[]; at?: number }
}

export function derivePushKey(secret: Buffer, machineId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.from(machineId, 'utf8'), PUSH_INFO, 32))
}

function pushAad(machineId: string): Buffer {
  return Buffer.from(`${machineId}push`, 'utf8')
}

/** Pads JSON with trailing spaces (still valid JSON) to the next PAD boundary. */
function pad(json: string): Buffer {
  const raw = Buffer.from(json, 'utf8')
  const len = Math.ceil(raw.length / PAD) * PAD
  return Buffer.concat([raw, Buffer.alloc(len - raw.length, 0x20)])
}

export function sealPush(
  key: Buffer,
  machineId: string,
  content: PushContent,
  nonce: Buffer = randomBytes(12)
): string {
  const pt = pad(JSON.stringify(content))
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(pushAad(machineId), { plaintextLength: pt.length })
  const ct = Buffer.concat([cipher.update(pt), cipher.final()])
  return Buffer.concat([nonce, ct, cipher.getAuthTag()]).toString('base64')
}

/** The test suites' half of the round trip; the phone has its own. */
export function openPush(key: Buffer, machineId: string, blob: string): PushContent | null {
  const buf = Buffer.from(blob, 'base64')
  if (buf.length < 12 + 16) return null
  try {
    const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
    d.setAAD(pushAad(machineId), { plaintextLength: buf.length - 28 })
    d.setAuthTag(buf.subarray(buf.length - 16))
    const pt = Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()])
    return JSON.parse(pt.toString('utf8')) as PushContent
  } catch {
    return null
  }
}

/**
 * APNs collapses pushes that share an id, and the id is a header Apple and
 * the relay both see. A keyed hash keeps the collapsing (same chat, same id)
 * without handing out the chat or approval id itself.
 */
export function opaqueCollapseId(key: Buffer, id: string): string {
  return createHmac('sha256', key).update(`collapse:${id}`, 'utf8').digest('hex').slice(0, 32)
}

/** The APNs payload as it leaves this Mac: a neutral alert and the sealed blob. */
export function encryptedPayload(blob: string): Record<string, unknown> {
  return {
    aps: {
      alert: { ...NEUTRAL_ALERT },
      sound: 'default',
      // Wakes the phone's Notification Service Extension, which swaps in the
      // real title and body. Without it (older app) the neutral alert shows.
      'mutable-content': 1
    },
    sa: { v: 1, e: blob }
  }
}
