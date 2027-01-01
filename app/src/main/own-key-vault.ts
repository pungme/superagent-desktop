import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import type { Cipher } from './login-vault'
import { hiddenForms, secretParts } from './key-hide'

/**
 * Keys Superagent uses itself and hands to no agent: the App Store Connect key behind the Builds page
 * (apple-key.ts). In a file of their own beside keys.vault, sealed with the same Keychain key: nothing that
 * looks a key up by name for an agent can find one, and an older Superagent, which writes keys.vault without
 * what it does not know, leaves this file alone.
 */
export interface OwnKey {
  id: string
  keyId: string
  issuerId?: string
  value: string
  /** The projects whose page uses it. */
  workspaceIds: string[]
  createdAt: number
}

const MAGIC = 'superagent-own-keys'

/** One broken entry would make `hidden` throw on every tool answer. */
const isKey = (k: OwnKey | null): boolean =>
  typeof k?.id === 'string' &&
  typeof k.keyId === 'string' &&
  typeof k.value === 'string' &&
  Array.isArray(k.workspaceIds)

const without = (own: OwnKey[], workspaceId: string): OwnKey[] =>
  own
    .map((k) => ({ ...k, workspaceIds: k.workspaceIds.filter((w) => w !== workspaceId) }))
    .filter((k) => k.workspaceIds.length)

export class OwnKeyVault {
  private keys: OwnKey[] | null = null
  private unreadable = false
  private forms: string[] | null = null

  constructor(
    private readonly path: string,
    private readonly cipher: () => Cipher | null,
    private readonly now: () => number = Date.now
  ) {}

  private load(): OwnKey[] | null {
    if (this.keys) return this.keys
    const c = this.cipher()
    if (!c) return null
    if (!existsSync(this.path)) return (this.keys = [])
    try {
      const text = c.open(readFileSync(this.path))
      const p = text ? (JSON.parse(text) as { magic?: string; keys?: OwnKey[] }) : null
      if (p?.magic === MAGIC && Array.isArray(p.keys) && p.keys.every(isKey))
        return (this.keys = p.keys)
    } catch {
      // damaged, or another key: below
    }
    this.unreadable = true
    return (this.keys = [])
  }

  /** What is in memory is what the file says: a change that could not be written is none, and throws. */
  private set(to: (own: OwnKey[]) => OwnKey[]): void {
    const was = this.load()
    const c = this.cipher()
    if (!was || !c) throw new Error('The Keychain key for saved keys is not available')
    const keys = to(was)
    if (this.unreadable) {
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`)
      } catch {
        // nothing there any more
      }
      this.unreadable = false
    }
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, c.seal(JSON.stringify({ magic: MAGIC, keys })), { mode: 0o600 })
    renameSync(tmp, this.path)
    this.keys = keys
    this.forms = null
  }

  ready(): boolean {
    return !!this.load()
  }

  /** With its value: for app-store-connect.ts only. */
  ownFor(workspaceId: string): OwnKey | null {
    return this.load()?.find((k) => k.workspaceIds.includes(workspaceId)) ?? null
  }

  /** Without values. */
  ownList(): Omit<OwnKey, 'value'>[] {
    return (this.load() ?? []).map(({ value: _value, ...k }) => k)
  }

  /** This project uses this key from now on, and no other. */
  putOwn(workspaceId: string, k: Pick<OwnKey, 'keyId' | 'issuerId' | 'value'>): void {
    this.set((own) => {
      const same = own.find((x) => x.keyId === k.keyId)
      return [
        ...without(
          own.filter((x) => x !== same),
          workspaceId
        ),
        {
          id: same?.id ?? randomUUID(),
          keyId: k.keyId,
          ...(k.issuerId ? { issuerId: k.issuerId } : {}),
          value: k.value,
          workspaceIds: [...new Set([...(same?.workspaceIds ?? []), workspaceId])],
          createdAt: this.now()
        }
      ]
    })
  }

  /** This project too uses a key another one has. */
  shareOwn(id: string, workspaceId: string): boolean {
    const k = this.load()?.find((x) => x.id === id)
    if (!k) return false
    this.set((own) => [
      ...without(
        own.filter((x) => x !== k),
        workspaceId
      ),
      { ...k, workspaceIds: [...new Set([...k.workspaceIds, workspaceId])] }
    ])
    return true
  }

  /** The last project that lets go of a key deletes it. */
  dropOwnFor(workspaceId: string): void {
    if (this.ownFor(workspaceId)) this.set((own) => without(own, workspaceId))
  }

  /** Deletes it for every project; the ones that used it. */
  removeOwn(id: string): string[] {
    const k = this.load()?.find((x) => x.id === id)
    if (k) this.set((own) => own.filter((x) => x !== k))
    return k?.workspaceIds ?? []
  }

  /** What to look for in text bound for an agent. Never loads: this runs on every tool call. */
  hidden(): string[] {
    if (!this.keys) return []
    return (this.forms ??= hiddenForms(this.keys.flatMap((k) => secretParts(k.value))))
  }
}
