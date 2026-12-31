import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import type { Cipher, GenStore } from './login-vault'
import { hiddenForms, secretParts } from './key-hide'
import { shapeOf, type KeyAsk, type KeyMeta } from '../shared/keys'

/**
 * Where kept keys live: one file beside logins.vault, sealed with the same Keychain key, and
 * nothing of it anywhere else. The open requests are in it too (names and places, never a value):
 * a request in cove.db could be written by an agent's shell, with another place than the one the
 * agent was heard asking for.
 *
 * "Always allow" is for one exact command (key-always.ts) and follows the logins' rule (login-vault.ts
 * GenStore): a file put back from an older copy, or a count that is gone, keeps the keys and drops
 * every "Always".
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
  /** Commands the person said "Always" to: by mark, with the line Settings shows. `wide`: also when its code changes. */
  allowed?: {
    id: string
    hash: string
    what: string
    label: string
    at: number
    rule?: number
    wide?: true
  }[]
}

const ALLOWED_MAX = 50
/**
 * Which rule offered an "Always" (key-always.ts, key-programs.ts). Raise it when the rule gets stricter:
 * what an older one gave is taken out of the vault, so it neither counts nor stands in Settings.
 */
export const ALWAYS_RULE = 6

interface VaultFile {
  gen: number
  keys: KeyRecord[]
  asks: KeyAsk[]
}

const MAGIC = 'superagent-keys'

export class KeyVault {
  private data: VaultFile | null = null
  private unreadable = false
  /** An older copy could not be told from the real file: no "Always". */
  private unguarded = false
  /** What is looked for in agents' text; worked out again when the keys change. */
  private forms: string[] | null = null
  /** Taken back, also when that could not be written: these ask until the app starts again. */
  private readonly halted = new Set<string>()

  constructor(
    private readonly path: string,
    private readonly cipher: () => Cipher | null,
    private readonly now: () => number = Date.now,
    private readonly gens: GenStore | null = null
  ) {}

  private load(): VaultFile | null {
    if (this.data) return this.data
    const c = this.cipher()
    if (!c) return null
    const kept = this.gens ? this.gens.read() : 'unavailable'
    if (kept === 'unavailable') this.unguarded = true
    const empty = (): VaultFile => ({
      gen: typeof kept === 'number' ? kept : 0,
      keys: [],
      asks: []
    })
    if (!existsSync(this.path)) return (this.data = empty())
    try {
      const text = c.open(readFileSync(this.path))
      const p = text ? (JSON.parse(text) as { magic?: string } & VaultFile) : null
      if (p && p.magic === MAGIC && Array.isArray(p.keys)) {
        const gen = typeof p.gen === 'number' ? p.gen : 0
        this.data = { gen, keys: p.keys, asks: p.asks ?? [] }
        if ((typeof kept === 'number' && gen < kept) || (kept === null && gen > 0)) {
          for (const k of this.data.keys) delete k.allowed
          if (typeof kept === 'number') this.data.gen = kept
          this.save()
        }
        this.dropOldRule()
        return this.data
      }
    } catch {
      // damaged, or another key: below
    }
    this.unreadable = true
    return (this.data = empty())
  }

  private dropOldRule(): void {
    let gone = false
    for (const k of this.data?.keys ?? []) {
      const now = k.allowed?.filter((a) => a.rule === ALWAYS_RULE)
      if (now?.length === k.allowed?.length) continue
      gone = true
      k.allowed = now
    }
    try {
      if (gone) this.save()
    } catch {
      // Not written: taken out here, and again at the next start.
    }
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
    this.data.gen += 1
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, c.seal(JSON.stringify({ magic: MAGIC, ...this.data })), { mode: 0o600 })
    renameSync(tmp, this.path)
    // File first, then the count, as login-vault.ts: a crash in between is a newer file, which is fine.
    if (this.gens && !this.gens.write(this.data.gen)) this.unguarded = true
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
        useCount: k.useCount,
        ...(k.allowed?.length
          ? {
              allowed: k.allowed.map(({ id, label, wide }) => ({
                id,
                label,
                ...(wide ? { wide } : {})
              }))
            }
          : {})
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
      // Another key may do more: each command is asked about again.
      delete old.allowed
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

  /** "Always" can be told from an older copy here. */
  guarded(): boolean {
    this.load()
    return !this.unguarded
  }

  /**
   * "Always allow", for this mark (key-always.ts), on every key the command gets. `what`: the command as the
   * card showed it. Allowed again after its code changed, it takes the place of the older yes. `wide`: the
   * kind that was on the card, kept with it and never changed.
   */
  allow(ids: string[], hash: string, what: string, label: string, wide = false): void {
    const keys = (this.load()?.keys ?? []).filter((k) => ids.includes(k.id))
    if (keys.length !== new Set(ids).size) return // one was deleted meanwhile
    this.setAllowed(keys, (k) =>
      [
        ...(k.allowed ?? []).filter((a) => a.what !== what),
        {
          id: randomUUID(),
          hash,
          what,
          label,
          at: this.now(),
          rule: ALWAYS_RULE,
          ...(wide ? { wide: true as const } : {})
        }
      ].slice(-ALLOWED_MAX)
    )
    this.halted.delete(hash)
  }

  /** The list is what the file says: a change that could not be written is undone here, and thrown. */
  private setAllowed(
    keys: KeyRecord[],
    to: (k: KeyRecord) => NonNullable<KeyRecord['allowed']>
  ): void {
    const was = keys.map((k) => k.allowed)
    for (const k of keys) k.allowed = to(k)
    try {
      this.save()
    } catch (e) {
      keys.forEach((k, i) => (k.allowed = was[i]))
      throw e
    }
  }

  isAllowed(ids: string[], hash: string, wide = false): boolean {
    const keys = this.load()?.keys ?? []
    if (this.unguarded || !ids.length || this.halted.has(hash)) return false
    return ids.every((id) =>
      keys
        .find((k) => k.id === id)
        ?.allowed?.some((a) => a.hash === hash && (a.wide === true) === wide)
    )
  }

  /** Settings: this command asks again. */
  disallow(id: string, allowedId: string): boolean {
    const k = this.load()?.keys.find((x) => x.id === id)
    const gone = k?.allowed?.find((a) => a.id === allowedId)
    if (!k || !gone) return false
    this.halted.add(gone.hash)
    this.setAllowed([k], (x) => (x.allowed ?? []).filter((a) => a.id !== allowedId))
    return true
  }

  /** Its files changed while it ran: this mark counts no more, on any key. */
  drop(hash: string): void {
    this.halted.add(hash)
    const keys = (this.load()?.keys ?? []).filter((k) => k.allowed?.some((a) => a.hash === hash))
    if (keys.length) this.setAllowed(keys, (k) => (k.allowed ?? []).filter((a) => a.hash !== hash))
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
