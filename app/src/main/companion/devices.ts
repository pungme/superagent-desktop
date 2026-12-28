import { timingSafeEqual } from 'crypto'
import { connLog } from './conn-log'
import { getDb, kvDel } from '../store'
import { boardCutsKey } from './board-cuts-key'
import { protect, unprotect, machineId } from './identity'
import { deriveKeys, hashToken, newSecret, DeviceKeys } from './crypto'
import { derivePushKey } from './push-crypto'
import { deriveDirectSecrets } from './direct-crypto'
import type { KnownPhone } from './direct-server'

/**
 * Phones paired with this Mac. Each has its own secret (so revoking one never
 * touches another) and a bearer token the phone presents in `hello`.
 */

export interface Device {
  id: string
  name: string
  model: string
  pushToken: string | null
  pushEnv: 'production' | 'sandbox'
  createdAt: number
  lastSeenAt: number | null
}

interface Row extends Device {
  secret: Buffer
  tokenHash: string
}

/** A paired phone's secret is replaced after this long (and at its first hello after pairing). */
export const ROTATE_EVERY_MS = 30 * 24 * 3600_000

const keyCache = new Map<string, DeviceKeys>()
const pushKeyCache = new Map<string, Buffer>()
const nextKeyCache = new Map<string, DeviceKeys>()

export function listDevices(): Device[] {
  return getDb()
    .prepare(
      'SELECT id, name, model, pushToken, pushEnv, createdAt, lastSeenAt FROM devices ORDER BY createdAt'
    )
    .all() as Device[]
}

export function addDevice(
  d: { id: string; name: string; model: string; pushToken?: string },
  secret: Buffer,
  token: string
): void {
  getDb()
    .prepare(
      `INSERT INTO devices (id, name, model, secret, tokenHash, pushToken, pushEnv, createdAt, lastSeenAt)
       VALUES (?, ?, ?, ?, ?, ?, 'production', ?, NULL)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, model = excluded.model,
         secret = excluded.secret, tokenHash = excluded.tokenHash, pushToken = excluded.pushToken,
         nextSecret = NULL, rotatedAt = NULL, approvalKey = NULL, lastSeenAt = NULL, createdAt = excluded.createdAt`
    )
    .run(d.id, d.name, d.model, protect(secret), hashToken(token), d.pushToken ?? null, Date.now())
  keyCache.delete(d.id)
  pushKeyCache.delete(d.id)
}

/**
 * Time to replace this phone's secret? (The one it was paired with travelled in a QR code / link.)
 * Returns the new secret to send it, kept beside the old one until the phone proves it holds it
 * (commitRekey); null when it is not due. Until then both open this phone's frames.
 */
export function beginRekey(id: string, now = Date.now()): Buffer | null {
  const row = getDb().prepare('SELECT rotatedAt FROM devices WHERE id = ?').get(id) as
    { rotatedAt: number | null } | undefined
  if (!row) return null
  if (row.rotatedAt !== null && now - row.rotatedAt < ROTATE_EVERY_MS) return null
  const next = newSecret()
  getDb().prepare('UPDATE devices SET nextSecret = ? WHERE id = ?').run(protect(next), id)
  return next
}

/** The phone spoke with the new secret: it is the secret now, the old one is gone. */
export function commitRekey(id: string, now = Date.now()): void {
  getDb()
    .prepare(
      'UPDATE devices SET secret = nextSecret, nextSecret = NULL, rotatedAt = ? WHERE id = ? AND nextSecret IS NOT NULL'
    )
    .run(now, id)
  keyCache.delete(id)
  pushKeyCache.delete(id)
  nextKeyCache.delete(id)
}

export function removeDevice(id: string): void {
  getDb().prepare('DELETE FROM devices WHERE id = ?').run(id)
  kvDel(boardCutsKey(id))
  keyCache.delete(id)
  pushKeyCache.delete(id)
  nextKeyCache.delete(id)
  nextKeyCache.delete(id)
}

export function touchDevice(id: string): void {
  getDb().prepare('UPDATE devices SET lastSeenAt = ? WHERE id = ?').run(Date.now(), id)
}

export function setPushToken(
  id: string,
  token: string | null,
  env: 'production' | 'sandbox'
): void {
  getDb().prepare('UPDATE devices SET pushToken = ?, pushEnv = ? WHERE id = ?').run(token, env, id)
}

/** Every device's keys — used to work out which phone a fresh connection is. */
export function allDeviceKeys(): { id: string; keys: DeviceKeys; next?: true }[] {
  const rows = getDb().prepare('SELECT id, secret, nextSecret FROM devices').all() as {
    id: string
    secret: Buffer
    nextSecret?: Buffer | null
  }[]
  // One row that will not open (its keychain item denied or gone, written by another build) used
  // to throw out of here, so no phone at all could connect: every hello went unanswered and the
  // phone sat on "Connecting". Skip it; the phone it belongs to cannot connect, the others can.
  const out: { id: string; keys: DeviceKeys; next?: true }[] = []
  for (const r of rows) {
    try {
      out.push({ id: r.id, keys: keysFor(r.id, r.secret) })
      if (r.nextSecret) {
        let nk = nextKeyCache.get(r.id)
        if (!nk) {
          nk = deriveKeys(unprotect(r.nextSecret), machineId())
          nextKeyCache.set(r.id, nk)
        }
        out.push({ id: r.id, keys: nk, next: true })
      }
    } catch (e) {
      if (!unreadable.has(r.id)) {
        unreadable.add(r.id)
        connLog(
          `device ${r.id.slice(0, 8)}: its key would not open (${(e as Error).name}); skipped`
        )
      }
    }
  }
  return out
}

const directCache = new Map<string, { stored: string; phone: KnownPhone }>()
/**
 * Every paired phone's secrets for the direct link's handshake. Read from the table each time, so
 * a phone removed (or paired anew) a moment ago is not among them; only the derivation is kept.
 */
export function directPhones(): KnownPhone[] {
  const rows = getDb().prepare('SELECT id, secret, nextSecret FROM devices').all() as {
    id: string
    secret: Buffer
    nextSecret?: Buffer | null
  }[]
  const out: KnownPhone[] = []
  const live = new Set<string>()
  for (const r of rows)
    for (const [stored, next] of [
      [r.secret, false],
      [r.nextSecret, true]
    ] as const) {
      if (!stored) continue
      const key = `${r.id}:${next}`
      const print = stored.toString('base64')
      let hit = directCache.get(key)
      if (hit?.stored !== print) {
        try {
          const secrets = deriveDirectSecrets(unprotect(stored), machineId())
          hit = { stored: print, phone: { id: r.id, secrets, ...(next ? { next: true } : {}) } }
        } catch {
          continue // its key would not open; allDeviceKeys has said so
        }
        directCache.set(key, hit)
      }
      live.add(key)
      out.push(hit.phone)
    }
  for (const key of directCache.keys()) if (!live.has(key)) directCache.delete(key)
  return out
}

/** Devices already reported as unreadable, so the log says it once. */
const unreadable = new Set<string>()

function keysFor(id: string, stored: Buffer): DeviceKeys {
  let k = keyCache.get(id)
  if (!k) {
    k = deriveKeys(unprotect(stored), machineId())
    keyCache.set(id, k)
  }
  return k
}

/**
 * The key this Mac seals pushes to one phone with (push-crypto.ts). Null when
 * the device is gone; the caller then sends nothing rather than plain text.
 */
export function devicePushKey(id: string): Buffer | null {
  const cached = pushKeyCache.get(id)
  if (cached) return cached
  const row = getDb().prepare('SELECT secret FROM devices WHERE id = ?').get(id) as
    { secret: Buffer } | undefined
  if (!row) return null
  const k = derivePushKey(unprotect(row.secret), machineId())
  pushKeyCache.set(id, k)
  return k
}

/**
 * The key a phone signs its answers with (secure-answer.ts). Sealed together with the phone's id, so
 * a row written into cove.db by anything but this app opens to nothing. The first one after pairing
 * is kept; another one needs the phone paired again.
 */
export function enrollApprovalKey(id: string, key: string): 'new' | 'same' | 'refused' {
  const row = getDb().prepare('SELECT approvalKey FROM devices WHERE id = ?').get(id) as
    { approvalKey: Buffer | null } | undefined
  if (!row) return 'refused'
  if (row.approvalKey) return approvalKeyOf(id) === key ? 'same' : 'refused'
  getDb()
    .prepare('UPDATE devices SET approvalKey = ? WHERE id = ? AND approvalKey IS NULL')
    .run(protect(Buffer.from(`approval|${id}|${key}`, 'utf8')), id)
  return 'new'
}

export function approvalKeyOf(id: string): string | null {
  const row = getDb().prepare('SELECT approvalKey FROM devices WHERE id = ?').get(id) as
    { approvalKey: Buffer | null } | undefined
  if (!row?.approvalKey) return null
  try {
    const [tag, of, key] = unprotect(row.approvalKey).toString('utf8').split('|')
    return tag === 'approval' && of === id && key ? key : null
  } catch {
    return null
  }
}

/** Compared in constant time: how long a wrong token takes says nothing about how close it was. */
export function tokenMatches(id: string, token: string): boolean {
  const row = getDb().prepare('SELECT tokenHash FROM devices WHERE id = ?').get(id) as
    { tokenHash: string } | undefined
  if (!row) return false
  const a = Buffer.from(row.tokenHash, 'hex')
  const b = Buffer.from(hashToken(token), 'hex')
  // timingSafeEqual throws on unequal lengths (a damaged row): that is simply no match.
  return a.length === b.length && timingSafeEqual(a, b)
}

export function devicesWithPush(): Row[] {
  return getDb().prepare('SELECT * FROM devices WHERE pushToken IS NOT NULL').all() as Row[]
}
