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
 *   phone → Mac   e(32) ‖ HMAC(helloKey, "sa-direct-1 phone" ‖ machineId ‖ e ‖ step)
 *   Mac → phone   f(32) ‖ HMAC(confirm, "sa-direct-1 mac" ‖ t)
 *   step          floor(unix seconds / 300), 8 bytes big-endian; not sent
 *   both          t = SHA-256("sa-direct-1" ‖ machineId ‖ e ‖ f)
 *                 m2p ‖ p2m ‖ confirm = HKDF(X25519(e, f) ‖ psk, salt = t)
 *   phone → Mac   the ordinary sealed `hello` (id and token), under p2m
 *
 * e and f are one-time X25519 keys; psk and helloKey come from the pairing secret (never the
 * relay path's own keys). What each step gives:
 *  - the Mac answers nobody who does not hold a paired phone's secret: it closes without a byte;
 *  - nor a recording of a phone's first message: each is good once (UsedHellos) and only within
 *    a step of the Mac's clock. The memory of used ones is empty after an app restart, so one
 *    recorded in the minutes before could be answered once more: 64 bytes that open nothing;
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

/** The first message carries the time in steps this long; a phone whose clock is further off than
 *  one of them stays on the relay. */
export const STEP_SECONDS = 300
export const stepAt = (ms: number): number => Math.floor(ms / 1000 / STEP_SECONDS)

const phoneTag = (s: DirectSecrets, machineId: string, e: Buffer, step: number): Buffer => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(step))
  return mac(s.helloKey, `${LABEL} phone`, machineId, e, b)
}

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
export function phoneHello(
  s: DirectSecrets,
  machineId: string,
  own = oneTimeKey(),
  now = Date.now()
): Buffer {
  return Buffer.concat([own.publicKey, phoneTag(s, machineId, own.publicKey, stepAt(now))])
}

/** Which paired phone sent this first message, and in which step; null for anybody else. */
export function whoSaidHello<T extends { secrets: DirectSecrets }>(
  msg: Buffer,
  machineId: string,
  phones: T[],
  now = Date.now()
): { phone: T; step: number } | null {
  if (msg.length !== HANDSHAKE_BYTES) return null
  const e = msg.subarray(0, 32)
  const tag = msg.subarray(32)
  const at = stepAt(now)
  for (const phone of phones)
    for (const step of [at, at - 1, at + 1])
      if (timingSafeEqual(phoneTag(phone.secrets, machineId, e, step), tag)) return { phone, step }
  return null
}

/** First messages already answered. Ask only once the tag has matched, so strangers cannot grow it. */
export class UsedHellos {
  private seen = new Map<string, number>()
  /** The newest step let go of. Nothing up to it is taken again, even if the clock is set back. */
  private floor = -1

  /** True the first time, and never again for the same message. */
  take(msg: Buffer, step: number, now = Date.now()): boolean {
    const oldest = stepAt(now) - 1
    for (const [e, s] of this.seen)
      if (s < oldest) {
        this.seen.delete(e)
        this.floor = Math.max(this.floor, s)
      }
    const e = msg.toString('hex', 0, 32)
    if (step <= this.floor || this.seen.has(e)) return false
    this.seen.set(e, step)
    return true
  }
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
