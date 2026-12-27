import { describe, expect, it } from 'vitest'
import { generateKeyPairSync, sign } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { answerBytes, askDigest, isApprovalKey, signedBy } from './secure-answer'
import type { SecureAsk } from '../shared/companion-protocol'

/** Shared with superagent-ios (SecureAnswerTests). Made-up names, a throwaway key. */
const FILE = join(__dirname, '../shared/fixtures/companion/secure-answer.json')
const ask: SecureAsk = {
  id: 'gate-00000000-0000-4000-8000-000000000001',
  what: 'key',
  title: 'Wants to use the key “made-up prod”: kubectl auth can-i --list',
  command:
    'Use the key “made-up prod” in:\n/usr/local/bin/kubectl --kubeconfig={key} auth can-i --list\n\nRuns in an empty folder, without your settings files\n\nmade-up prod: through a pipe only this command can read',
  note: 'The key goes to this command, not to the agent. Größe: ✓ 日本 👩‍💻',
  says: "Check, read-only, what 'this key' may change.",
  agent: 'Claude',
  project: 'ingenia',
  chat: 'Check the prod keys',
  expiresAt: 1798400000123
}
const who = { machineId: 'ab'.repeat(32), deviceId: 'iphone-1' }
const raw = (k: ReturnType<typeof generateKeyPairSync>['publicKey']): string =>
  (k.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-65).toString('base64')

if (process.env.REGEN_SECURE_ANSWER || !existsSync(FILE)) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const digest = askDigest(ask)
  const bytes = answerBytes({ ...who, id: ask.id, digest, approve: true })
  writeFileSync(
    FILE,
    JSON.stringify(
      {
        note: 'A phone\'s signed answer (secure-answer.ts / SecureAnswer.swift). Regenerate with REGEN_SECURE_ANSWER=1 npx vitest run secure-answer.',
        ...who,
        ask,
        digest,
        allowText: bytes.toString('utf8'),
        publicKey: raw(publicKey),
        signature: sign('sha256', bytes, privateKey).toString('base64')
      },
      null,
      2
    ) + '\n'
  )
}
const f = JSON.parse(readFileSync(FILE, 'utf8')) as typeof who & {
  ask: SecureAsk; digest: string; allowText: string; publicKey: string; signature: string
}

describe('a signed answer', () => {
  it('is the same bytes on both sides', () => {
    expect(f.ask).toEqual(ask)
    expect(askDigest(f.ask)).toBe(f.digest)
    const bytes = answerBytes({ ...f, id: f.ask.id, approve: true })
    expect(bytes.toString('utf8')).toBe(f.allowText)
    expect(signedBy(f.publicKey, bytes, f.signature)).toBe(true)
  })
  it('is good for nothing else', () => {
    const ok = { ...f, id: f.ask.id, approve: true }
    for (const other of [
      { approve: false },
      { id: 'gate-2' },
      { machineId: 'cd'.repeat(32) },
      { deviceId: 'iphone-2' },
      { digest: askDigest({ ...ask, command: ask.command.replace('can-i', 'can-we') }) }
    ])
      expect(signedBy(f.publicKey, answerBytes({ ...ok, ...other }), f.signature)).toBe(false)
    expect(signedBy(f.publicKey, answerBytes(ok), '')).toBe(false)
    expect(signedBy('', answerBytes(ok), f.signature)).toBe(false)
  })
  it('every field of the card is in the digest, and text cannot move from one to the next', () => {
    for (const k of Object.keys(ask) as (keyof SecureAsk)[]) {
      const changed = { ...ask, [k]: k === 'expiresAt' ? ask.expiresAt + 1 : `${ask[k]}x` }
      expect(askDigest(changed as SecureAsk), k).not.toBe(f.digest)
    }
    expect(askDigest({ ...ask, project: 'ab', chat: 'c' })).not.toBe(askDigest({ ...ask, project: 'a', chat: 'bc' }))
  })
  it('takes only a P-256 public key', () => {
    expect(isApprovalKey(f.publicKey)).toBe(true)
    expect(isApprovalKey('')).toBe(false)
    expect(isApprovalKey(Buffer.alloc(65, 4).toString('base64'))).toBe(false)
  })
})
