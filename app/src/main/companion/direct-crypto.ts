import {
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  timingSafeEqual,
  type KeyObject
} from 'crypto'
import type { DeviceKeys } from './crypto'

/**
 * The handshake of the direct (same Wi-Fi) link. The relay path has none: its frames are sealed
 * with keys that never change, so whoever recorded one connection could play it back on a new
 * one. On a shared Wi-Fi that is anybody, so here every connection gets keys of its own.
 *
 *   phone → Mac   e(32) ‖ HMAC(helloKey, "sa-direct-1 phone" ‖ machineId ‖ e)
 *   Mac → phone   f(32) ‖ HMAC(confirm, "sa-direct-1 mac" ‖ t)
 *   both          t = SHA-256("sa-direct-1" ‖ machineId ‖ e ‖ f)
 *                 m2p ‖ p2m ‖ confirm = HKDF(X25519(e, f) ‖ psk, salt = t)
 *   phone → Mac   the ordinary sealed `hello` (id and token), under p2m
 *
 * e and f are one-time X25519 keys; psk and helloKey come from the pairing secret (never the
 * relay path's own keys). What each step gives:
 *  - the Mac answers nobody who does not hold a paired phone's secret: it closes without a byte;
 *  - the Mac proves itself (its tag needs psk and the private half of f) before the phone says
 *    who it is or sends anything of the person's;
 *  - a recorded connection is worth nothing: f is new each time, so the replayed `hello` does not
 *    open, and nothing is acted on before a `hello` has opened;
 *  - a pairing secret that leaks later does not open what was recorded (the X25519 half is gone).
 *
 * The version is inside every label: an end that speaks another one fails the first tag and the
 * phone stays on the relay. The Swift twin is DirectCrypto.swift; both check the same vectors
 * (shared/fixtures/companion/direct-vectors.json).
 */
export const DIRECT_VERSION = 1
const LABEL = `sa-direct-${DIRECT_VERSION}`
/** Both handshake messages: a public key and a tag. */
export const HANDSHAKE_BYTES = 64

export interface DirectSecrets {
  psk: Buffer
  helloKey: Buffer
}

export function deriveDirectSecrets(secret: Buffer, machineId: string): DirectSecrets {
  const salt = Buffer.from(machineId, 'utf8')
  return {
    psk: Buffer.from(hkdfSync('sha256', secret, salt, `${LABEL}-psk`, 32)),
    helloKey: Buffer.from(hkdfSync('sha256', secret, salt, `${LABEL}-hello`, 32))
  }
}

export interface OneTimeKey {
  privateKey: KeyObject
  publicKey: Buffer
}

const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex')

export function oneTimeKey(): OneTimeKey {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  return {
    privateKey,
    publicKey: (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32)
  }
}

const mac = (key: Buffer, ...parts: (Buffer | string)[]): Buffer => {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest()
}

const phoneTag = (s: DirectSecrets, machineId: string, e: Buffer): Buffer =>
  mac(s.helloKey, `${LABEL} phone`, machineId, e)

/** Both sides' last step: this connection's keys and the Mac's proof. */
function finish(
  s: DirectSecrets,
  machineId: string,
  mine: KeyObject,
  theirs: Buffer,
  e: Buffer,
  f: Buffer
): { keys: DeviceKeys; tag: Buffer } {
  // Throws on a key that gives an all-zero secret.
  const shared = diffieHellman({
    privateKey: mine,
    publicKey: createPublicKey({
      key: Buffer.concat([SPKI_X25519, theirs]),
      format: 'der',
      type: 'spki'
    })
  })
  const t = createHash('sha256').update(LABEL).update(machineId).update(e).update(f).digest()
  const okm = Buffer.from(
    hkdfSync('sha256', Buffer.concat([shared, s.psk]), t, `${LABEL}-keys`, 96)
  )
  return {
    keys: { m2p: okm.subarray(0, 32), p2m: okm.subarray(32, 64) },
    tag: mac(okm.subarray(64, 96), `${LABEL} mac`, t)
  }
}

/** The phone's first message. (The app does this in Swift; here for the tests and the bench.) */
export function phoneHello(s: DirectSecrets, machineId: string, own = oneTimeKey()): Buffer {
  return Buffer.concat([own.publicKey, phoneTag(s, machineId, own.publicKey)])
}

/** Which paired phone sent this first message; null for anybody else. */
export function whoSaidHello<T extends { secrets: DirectSecrets }>(
  msg: Buffer,
  machineId: string,
  phones: T[]
): T | null {
  if (msg.length !== HANDSHAKE_BYTES) return null
  const e = msg.subarray(0, 32)
  const tag = msg.subarray(32)
  return phones.find((p) => timingSafeEqual(phoneTag(p.secrets, machineId, e), tag)) ?? null
}

/** The Mac's answer, and the keys of this connection. */
export function macAnswer(
  s: DirectSecrets,
  machineId: string,
  hello: Buffer,
  own = oneTimeKey()
): { msg: Buffer; keys: DeviceKeys } {
  const e = hello.subarray(0, 32)
  const { keys, tag } = finish(s, machineId, own.privateKey, e, e, own.publicKey)
  return { msg: Buffer.concat([own.publicKey, tag]), keys }
}

/** The phone's check of the Mac's answer; null when it is not our Mac. */
export function phoneFinish(
  s: DirectSecrets,
  machineId: string,
  own: OneTimeKey,
  answer: Buffer
): DeviceKeys | null {
  if (answer.length !== HANDSHAKE_BYTES) return null
  const f = answer.subarray(0, 32)
  const { keys, tag } = finish(s, machineId, own.privateKey, f, own.publicKey, f)
  return timingSafeEqual(tag, answer.subarray(32)) ? keys : null
}
