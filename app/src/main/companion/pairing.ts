import { hostname } from 'os'
import { execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import { newSecret, deriveKeys, pairingDigest, DeviceKeys } from './crypto'
import { machineId } from './identity'
import {
  PROTOCOL_VERSION,
  pairingCodeFromDigest,
  type PairPayload
} from '../../shared/companion-protocol'

/**
 * One pairing at a time. The Mac shows a QR carrying a fresh secret; a phone
 * that scans it can speak to us with keys nobody else has. The secret dies
 * with the pairing screen (or after 120 s), and a phone still has to be
 * accepted by a click on the Mac before it becomes a device.
 *
 *  pairingBus 'changed'   the Settings UI re-reads state()
 *  pairingBus 'request'   { device, code }  a phone asked to pair; needs Accept
 */
export const pairingBus = new EventEmitter()

export const PAIRING_TTL_MS = 120_000

export interface PairingRequest {
  device: { id: string; name: string; model: string; pushToken?: string }
  code: string
  accept: () => void
  reject: () => void
}

interface Pending {
  secret: Buffer
  keys: DeviceKeys
  payload: PairPayload
  code: string
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
  request: PairingRequest | null
}

let pending: Pending | null = null
/** Two different phones answered the last code, so neither was paired. Cleared by the next one. */
let conflict = false

export function pendingPairing(): Pending | null {
  if (pending && Date.now() > pending.expiresAt) cancelPairing()
  return pending
}

export function startPairing(relay: string): {
  payload: PairPayload
  code: string
  expiresAt: number
} {
  // Idempotent while a pairing is still live. Rotating the secret here meant a
  // link copied a moment ago stopped matching the code on screen, and the phone
  // that opened it was dropped by a Mac that no longer held its key.
  const live = pendingPairing()
  if (live) {
    // Still say so. Showing the code is the moment to make sure the Mac is
    // actually in its room on the relay: it only dials while a phone is paired
    // or being paired, so after the last phone is removed the socket is down,
    // and returning early here left it down while the sheet claimed to be
    // waiting for a phone.
    pairingBus.emit('changed')
    return { payload: live.payload, code: live.code, expiresAt: live.expiresAt }
  }
  conflict = false
  const secret = newSecret()
  const m = machineId()
  const payload: PairPayload = {
    v: PROTOCOL_VERSION,
    name: prettyHostname(),
    relay,
    m,
    k: secret.toString('base64url')
  }
  const code = pairingCodeFromDigest(pairingDigest(secret, m))
  const expiresAt = Date.now() + PAIRING_TTL_MS
  pending = {
    secret,
    keys: deriveKeys(secret, m),
    payload,
    code,
    expiresAt,
    timer: setTimeout(cancelPairing, PAIRING_TTL_MS),
    request: null
  }
  pairingBus.emit('changed')
  return { payload, code, expiresAt }
}

export function cancelPairing(): void {
  if (!pending) return
  clearTimeout(pending.timer)
  pending.request?.reject()
  pending = null
  pairingBus.emit('changed')
}

/**
 * A phone proved it has the secret and wants in. The UI decides. Returns how to take the offer
 * back (the phone's connection went), so Accept never approves a phone that has left.
 *
 * Both phones that read one QR show the same six digits, so the code cannot tell them apart: a
 * second, different phone means somebody else read it. Neither is paired, and the person is told.
 */
export function offerPairing(
  device: PairingRequest['device'],
  onDecision: (accepted: boolean) => void
): () => void {
  const nothing = (): void => undefined
  if (!pending) {
    onDecision(false)
    return nothing
  }
  const p = pending
  if (p.request && p.request.device.id !== device.id) {
    conflict = true
    cancelPairing()
    onDecision(false)
    return nothing
  }
  let decided = false
  const request: PairingRequest = {
    device,
    code: p.code,
    accept: () => {
      if (decided || pending !== p) return
      decided = true
      p.request = null // settled — closing the pairing must not reject it again
      onDecision(true)
    },
    reject: () => {
      if (decided) return
      decided = true
      p.request = null
      onDecision(false)
    }
  }
  p.request = request
  pairingBus.emit('request', request)
  return () => {
    if (decided || p.request !== request) return
    decided = true
    p.request = null
    pairingBus.emit('changed')
  }
}

export function decidePairing(accepted: boolean): void {
  const p = pendingPairing()
  if (!p?.request) return
  if (accepted) p.request.accept()
  else p.request.reject()
}

export function state(): {
  open: boolean
  conflict?: boolean
  payload?: PairPayload
  code?: string
  expiresAt?: number
  request?: { device: PairingRequest['device'] }
} {
  const p = pendingPairing()
  if (!p) return conflict ? { open: false, conflict: true } : { open: false }
  return {
    open: true,
    payload: p.payload,
    code: p.code,
    expiresAt: p.expiresAt,
    ...(p.request ? { request: { device: p.request.device } } : {})
  }
}

let cachedName: string | null = null
/** The name the Mac calls itself in System Settings ("Pung's MacBook Pro"), else the hostname. */
export function prettyHostname(): string {
  if (cachedName) return cachedName
  let name = ''
  if (process.platform === 'darwin') {
    try {
      name = execFileSync('scutil', ['--get', 'ComputerName'], { timeout: 2000 }).toString().trim()
    } catch {
      name = ''
    }
  }
  if (!name)
    name = hostname()
      .replace(/\.local$/i, '')
      .replace(/-/g, ' ')
      .trim()
  cachedName = name || 'Mac'
  return cachedName
}
