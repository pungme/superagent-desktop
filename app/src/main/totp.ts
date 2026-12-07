import { createHmac } from 'crypto'
import { base32Decode } from '../shared/logins'

/**
 * RFC 6238 time-based one-time codes (SHA-1, 6 digits, 30 s): the code an
 * authenticator app shows, made from the setup key stored with a login. Only
 * main ever computes one, right before it is typed into the page.
 */
export function totpCode(base32Key: string, now = Date.now(), step = 30, digits = 6): string {
  const key = base32Decode(base32Key)
  if (!key) throw new Error('not a 2FA setup key')
  let counter = Math.floor(now / 1000 / step)
  const msg = Buffer.alloc(8)
  for (let i = 7; i >= 0; i--) {
    msg[i] = counter & 0xff
    counter = Math.floor(counter / 256)
  }
  const h = createHmac('sha1', Buffer.from(key)).update(msg).digest()
  const off = h[h.length - 1] & 0x0f
  const bin =
    ((h[off] & 0x7f) << 24) |
    ((h[off + 1] & 0xff) << 16) |
    ((h[off + 2] & 0xff) << 8) |
    (h[off + 3] & 0xff)
  return String(bin % 10 ** digits).padStart(digits, '0')
}

/** Seconds left before the current code changes: a code about to expire is not typed. */
export function totpSecondsLeft(now = Date.now(), step = 30): number {
  return step - (Math.floor(now / 1000) % step)
}
