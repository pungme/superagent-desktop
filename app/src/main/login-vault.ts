import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import {
  normalizeOrigin,
  parseTotpInput,
  type LoginInput,
  type LoginMeta,
  type LoginRecord
} from '../shared/logins'

/**
 * Where saved logins live: ONE file in the app's data folder, sealed with a key
 * the macOS Keychain holds for Superagent (Electron's safeStorage, the
 * "Superagent Safe Storage" item). Nothing of it is in cove.db, the
 * transcripts, the logs, the relay or the phone.
 *
 * Everything is in the sealed file, not only the passwords: the origins a login
 * may be filled on, its scope and the projects the person said "Always" for.
 * cove.db is writable from an agent's shell; a grant kept there could be forged
 * ("always allowed", "origin: evil.com"). The sealed file cannot be written to
 * mean anything without the key, and reading the key from another process
 * makes macOS ask the person.
 *
 * Read once and held in memory, so a file swapped underneath the running app
 * (an older copy, say) changes nothing until a restart.
 *
 * No Electron here: the cipher is handed in, so tests use their own key.
 */

export interface Cipher {
  seal(text: string): Buffer
  /** null when the bytes are not ours (tampered, another key). */
  open(bytes: Buffer): string | null
}

interface VaultFile {
  v: 1
  logins: LoginRecord[]
  /** Origins the person said "Never" to saving a login for. */
  neverSave: string[]
}

const MAGIC = 'superagent-logins'

export class LoginVault {
  private data: VaultFile | null = null
  /** The file could not be opened (another key, damaged): nothing is written over it. */
  private unreadable = false

  constructor(
    private readonly path: string,
    private readonly cipher: () => Cipher | null,
    private readonly now: () => number = Date.now
  ) {}

  private load(): VaultFile | null {
    if (this.data) return this.data
    const c = this.cipher()
    if (!c) return null
    if (!existsSync(this.path)) {
      this.data = { v: 1, logins: [], neverSave: [] }
      return this.data
    }
    const text = c.open(readFileSync(this.path))
    try {
      const parsed = text ? (JSON.parse(text) as { magic?: string } & VaultFile) : null
      if (parsed && parsed.magic === MAGIC && Array.isArray(parsed.logins)) {
        this.data = { v: 1, logins: parsed.logins, neverSave: parsed.neverSave ?? [] }
        return this.data
      }
    } catch {
      // fall through
    }
    // Not ours, or damaged: refuse to use it, and never overwrite it silently.
    this.unreadable = true
    this.data = { v: 1, logins: [], neverSave: [] }
    return this.data
  }

  private save(): void {
    const c = this.cipher()
    if (!c || !this.data) throw new Error('The Keychain key for saved logins is not available')
    if (this.unreadable) {
      // Keep the unreadable file aside rather than lose it.
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`)
      } catch {
        // nothing there any more
      }
      this.unreadable = false
    }
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, c.seal(JSON.stringify({ magic: MAGIC, ...this.data })), { mode: 0o600 })
    renameSync(tmp, this.path)
  }

  /** False before the Keychain key can be had. */
  ready(): boolean {
    return !!this.load()
  }

  list(): LoginMeta[] {
    return (this.load()?.logins ?? []).map(meta)
  }

  /** The whole record, secrets included: for the sign-in engine only. */
  get(id: string): LoginRecord | null {
    return this.load()?.logins.find((l) => l.id === id) ?? null
  }

  /** Every stored secret, for the scrub of text bound for agents. */
  secrets(): string[] {
    const d = this.data // never load from here: the scrub runs on every tool call
    if (!d) return []
    return d.logins.flatMap((l) => [l.password, ...(l.totp ? [l.totp] : [])]).filter(Boolean)
  }

  upsert(input: LoginInput): LoginMeta {
    const d = this.load()
    if (!d) throw new Error('The Keychain key for saved logins is not available')
    const name = input.name.trim()
    const origins = [
      ...new Set(input.origins.map((o) => normalizeOrigin(o)).filter(Boolean))
    ] as string[]
    if (!name) throw new Error('Give it a name')
    if (!origins.length)
      throw new Error('Add the site it is for (https only; http only for a site on this Mac)')
    const scope =
      input.scope === 'global'
        ? 'global'
        : [...new Set(input.scope.filter((s) => typeof s === 'string'))]
    if (scope !== 'global' && !scope.length) throw new Error('Choose at least one project')
    let totp: string | undefined
    if (input.totp !== undefined && input.totp !== '') {
      const t = parseTotpInput(input.totp)
      if (!t)
        throw new Error(
          'That 2FA key is not one Superagent can use (a base32 key or an otpauth:// address, 6 digits, 30 s)'
        )
      totp = t
    }
    const at = this.now()
    const old = input.id ? d.logins.find((l) => l.id === input.id) : undefined
    if (old) {
      old.name = name
      // A site removed takes nothing with it; a site added is filled only after a new yes
      // (grants are per login, so changing where it goes resets them).
      const sitesChanged = origins.join('\n') !== old.origins.join('\n')
      old.origins = origins
      old.username = input.username
      if (input.password) old.password = input.password
      if (input.totp === '') delete old.totp
      else if (totp) old.totp = totp
      old.hasTotp = !!old.totp
      old.scope = scope
      if (sitesChanged) old.allowedIn = []
      if (scope !== 'global') old.allowedIn = old.allowedIn.filter((p) => scope.includes(p))
      old.allowedPages = Object.fromEntries(
        Object.entries(old.allowedPages ?? {}).filter(([p]) => old.allowedIn.includes(p))
      )
      old.updatedAt = at
      this.save()
      return meta(old)
    }
    if (!input.password) throw new Error('Type the password')
    const rec: LoginRecord = {
      id: randomUUID(),
      name,
      origins,
      username: input.username,
      password: input.password,
      ...(totp ? { totp } : {}),
      hasTotp: !!totp,
      scope,
      createdAt: at,
      updatedAt: at,
      useCount: 0,
      allowedIn: []
    }
    d.logins.push(rec)
    this.save()
    return meta(rec)
  }

  remove(id: string): boolean {
    const d = this.load()
    if (!d) return false
    const n = d.logins.length
    d.logins = d.logins.filter((l) => l.id !== id)
    if (d.logins.length === n) return false
    this.save()
    return true
  }

  /** "Always for this project", on this sign-in page. */
  allow(id: string, projectId: string, page: string): void {
    const l = this.get(id)
    if (!l) return
    if (!l.allowedIn.includes(projectId)) l.allowedIn.push(projectId)
    const pages = (l.allowedPages ??= {})
    const list = (pages[projectId] ??= [])
    if (!list.includes(page)) list.push(page)
    this.save()
  }

  /** Filled without asking: allowed in this project, on this very page. */
  allowedAt(id: string, projectId: string, page: string): boolean {
    const l = this.get(id)
    return !!l && l.allowedIn.includes(projectId) && !!l.allowedPages?.[projectId]?.includes(page)
  }

  /** Settings → Logins: take a project's "Always" back. */
  disallow(id: string, projectId: string): void {
    const l = this.get(id)
    if (!l) return
    l.allowedIn = l.allowedIn.filter((p) => p !== projectId)
    if (l.allowedPages) delete l.allowedPages[projectId]
    this.save()
  }

  markUsed(id: string, projectId: string): void {
    const l = this.get(id)
    if (!l) return
    l.lastUsedAt = this.now()
    l.lastUsedIn = projectId
    l.useCount = (l.useCount ?? 0) + 1
    this.save()
  }

  neverSave(): string[] {
    return [...(this.load()?.neverSave ?? [])]
  }

  setNeverSave(origin: string, never: boolean): void {
    const d = this.load()
    if (!d) return
    d.neverSave = d.neverSave.filter((o) => o !== origin)
    if (never) d.neverSave.push(origin)
    this.save()
  }
}

function meta(l: LoginRecord): LoginMeta {
  return {
    id: l.id,
    name: l.name,
    origins: [...l.origins],
    username: l.username,
    scope: l.scope === 'global' ? 'global' : [...l.scope],
    hasTotp: !!l.totp,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    ...(l.lastUsedAt ? { lastUsedAt: l.lastUsedAt } : {}),
    ...(l.lastUsedIn ? { lastUsedIn: l.lastUsedIn } : {}),
    useCount: l.useCount ?? 0,
    allowedIn: [...(l.allowedIn ?? [])]
  }
}
