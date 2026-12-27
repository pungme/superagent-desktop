import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import type { Cipher } from './login-vault'
import { hiddenForms, secretParts } from './key-hide'
import { shapeOf, type KeyAsk, type KeyMeta } from '../shared/keys'

/**
 * Where kept keys live: one file beside logins.vault, sealed with the same Keychain key, and
 * nothing of it anywhere else. The open requests are in it too (names and places, never a value):
 * a request in cove.db could be written by an agent's shell, with another place than the one the
 * agent was heard asking for.
 *
 * No standing yes is kept: every use asks (security review, 2026-12-22), so an older copy put back
 * brings back older keys and nothing that would let one be used.
 */

export interface KeyRecord {
  id: string
  name: string
  workspaceId: string
  value: string
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  useCount: number
}

interface VaultFile {
  keys: KeyRecord[]
  asks: KeyAsk[]
}

const MAGIC = 'superagent-keys'

export class KeyVault {
  private data: VaultFile | null = null
  private unreadable = false
  /** What is looked for in agents' text; worked out again when the keys change. */
  private forms: string[] | null = null

  constructor(
    private readonly path: string,
    private readonly cipher: () => Cipher | null,
    private readonly now: () => number = Date.now
  ) {}

  private load(): VaultFile | null {
    if (this.data) return this.data
    const c = this.cipher()
    if (!c) return null
    const empty = (): VaultFile => ({
      keys: [],
      asks: []
    })
    if (!existsSync(this.path)) return (this.data = empty())
    try {
      const text = c.open(readFileSync(this.path))
      const p = text ? (JSON.parse(text) as { magic?: string } & VaultFile) : null
      if (p && p.magic === MAGIC && Array.isArray(p.keys)) {
        this.data = { keys: p.keys, asks: p.asks ?? [] }
        return this.data
      }
    } catch {
      // damaged, or another key: below
    }
    this.unreadable = true
    return (this.data = empty())
  }

  private save(): void {
    const c = this.cipher()
    if (!c || !this.data) throw new Error('The Keychain key for saved keys is not available')
    if (this.unreadable) {
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`)
      } catch {
        // nothing there any more
      }
      this.unreadable = false
    }
    this.forms = null
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, c.seal(JSON.stringify({ magic: MAGIC, ...this.data })), { mode: 0o600 })
    renameSync(tmp, this.path)
  }

  ready(): boolean {
    return !!this.load()
  }

  list(workspaceId?: string): KeyMeta[] {
    return (this.load()?.keys ?? [])
      .filter((k) => !workspaceId || k.workspaceId === workspaceId)
      .map((k) => ({
        id: k.id,
        name: k.name,
        workspaceId: k.workspaceId,
        shape: shapeOf(k.value),
        createdAt: k.createdAt,
        updatedAt: k.updatedAt,
        ...(k.lastUsedAt ? { lastUsedAt: k.lastUsedAt } : {}),
        useCount: k.useCount
      }))
  }

  /** With its value: for the command runner only. */
  find(workspaceId: string, name: string): KeyRecord | null {
    const n = name.trim().toLowerCase()
    return (
      this.load()?.keys.find((k) => k.workspaceId === workspaceId && k.name.toLowerCase() === n) ??
      null
    )
  }

  put(workspaceId: string, name: string, value: string): void {
    const d = this.load()
    if (!d) throw new Error('The Keychain key for saved keys is not available')
    const old = this.find(workspaceId, name)
    const at = this.now()
    if (old) {
      old.value = value
      old.updatedAt = at
    } else
      d.keys.push({
        id: randomUUID(),
        name,
        workspaceId,
        value,
        createdAt: at,
        updatedAt: at,
        useCount: 0
      })
    this.save()
  }

  remove(id: string): boolean {
    const d = this.load()
    if (!d || !d.keys.some((k) => k.id === id)) return false
    d.keys = d.keys.filter((k) => k.id !== id)
    this.save()
    return true
  }

  used(ids: string[]): void {
    for (const k of this.load()?.keys ?? [])
      if (ids.includes(k.id)) {
        k.lastUsedAt = this.now()
        k.useCount += 1
      }
    this.save()
  }

  // --- Open requests ---

  asks(): KeyAsk[] {
    return this.load()?.asks ?? []
  }

  addAsk(a: KeyAsk): void {
    const d = this.load()
    if (!d) throw new Error('The Keychain key for saved keys is not available')
    d.asks.push(a)
    this.save()
  }

  /** Answered, or some of its keys were: what is left of it stays open. */
  setAsk(id: string, items: KeyAsk['items'], saved: string[] = []): void {
    const d = this.load()
    if (!d) return
    d.asks = items.length
      ? d.asks.map((a) => (a.id === id ? { ...a, items, saved } : a))
      : d.asks.filter((a) => a.id !== id)
    this.save()
  }

  /** What to look for in text bound for an agent. Never loads: this runs on every tool call. */
  hidden(): string[] {
    if (!this.data) return []
    return (this.forms ??= hiddenForms(this.data.keys.flatMap((k) => secretParts(k.value))))
  }
}
