import { createHash, createPublicKey, verify } from 'crypto'
import type { SecureAsk } from '../shared/companion-protocol'

/**
 * A phone's answer to "may this command have a key?" and "may the agent sign in?" (2026-12-27, "i
 * should be able to do everything from ipad or ios"). Nothing of Electron here; the wiring is
 * companion/secure-approvals.ts, the phone's half is Protocol/SecureAnswer.swift, and
 * fixtures/companion/secure-answer.json holds both to the same bytes.
 *
 * The phone signs with a P-256 key that lives in its Secure Enclave and works only after Face ID,
 * Touch ID or the passcode, once per answer. What it signs names this Mac, that phone, this one
 * request and a digest of everything its card showed, so a signature is good for nothing else.
 */

const DIGEST = 'superagent-ask-v1'
const ANSWER = 'superagent-answer-v1'

/** Everything on the card, each field with its length in front so no two cards read the same. */
export function askDigest(a: Omit<SecureAsk, 'what'> & { what: string }): string {
  const h = createHash('sha256').update(DIGEST)
  for (const f of [
    a.id,
    a.what,
    a.title,
    a.command,
    a.note,
    a.says,
    a.agent,
    a.project,
    a.chat,
    String(a.expiresAt)
  ]) {
    const b = Buffer.from(f, 'utf8')
    h.update(`${b.length}:`).update(b)
  }
  return h.digest('hex')
}

/** The bytes the phone signs. */
export function answerBytes(o: {
  machineId: string
  deviceId: string
  id: string
  digest: string
  approve: boolean
}): Buffer {
  return Buffer.from(
    [ANSWER, o.machineId, o.deviceId, o.id, o.digest, o.approve ? 'allow-once' : 'deny'].join('\n'),
    'utf8'
  )
}

/** SubjectPublicKeyInfo of an uncompressed P-256 point, up to the point itself. */
const SPKI_P256 = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')

/** The phone's public key (65 bytes, 0x04 ‖ x ‖ y, base64), or null when it is not one. */
function publicKey(b64: string): ReturnType<typeof createPublicKey> | null {
  const raw = Buffer.from(b64, 'base64')
  if (raw.length !== 65 || raw[0] !== 4) return null
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_P256, raw]), format: 'der', type: 'spki' })
  } catch {
    return null // not a point on the curve
  }
}

export const isApprovalKey = (b64: string): boolean => publicKey(b64) !== null

/** Whether this phone's key signed exactly these bytes (ECDSA, SHA-256, DER). */
export function signedBy(b64: string, bytes: Buffer, signature: string): boolean {
  const key = publicKey(b64)
  if (!key) return false
  try {
    return verify('sha256', bytes, key, Buffer.from(signature, 'base64'))
  } catch {
    return false
  }
}
