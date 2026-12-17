import { checkRemoteEnv, type RemoteEnv } from '../../shared/remote-env'
import type { RunRecord, RunStore } from './remote-session'

/**
 * The person's remote environments and which chats run on one. Kept in the kv table (no Electron
 * here, so it is unit-tested). Holds a host name and a folder, never a password or a key: ssh gets
 * those from the Mac's ssh-agent. Keys are main-owned (shared/kv-owned.ts, prefix `remote.`).
 */
export interface Kv {
  get(key: string): string | undefined
  set(key: string, value: string): void
}

const ENVS = 'remote.envs'
const DEFAULT = 'remote.default'
const CHAT = (id: string): string => `remote.chat:${id}`
const RUN = (id: string): string => `remote.run:${id}`

export function createRemoteEnvs(kv: Kv) {
  const read = (): RemoteEnv[] => {
    try {
      const v = JSON.parse(kv.get(ENVS) || '[]')
      return Array.isArray(v) ? v : []
    } catch {
      return []
    }
  }
  const write = (envs: RemoteEnv[]): void => kv.set(ENVS, JSON.stringify(envs))

  return {
    list: read,
    defaultId: (): string | null => kv.get(DEFAULT) || null,

    add(input: Partial<RemoteEnv>): { ok: true; env: RemoteEnv } | { ok: false; why: string } {
      const c = checkRemoteEnv(input)
      if (!c.ok) return c
      const envs = read()
      let id = c.env.id
      if (!input.id) while (envs.some((e) => e.id === id)) id += '-2'
      const env = { ...c.env, id }
      write([...envs.filter((e) => e.id !== id), env])
      return { ok: true, env }
    },

    remove(id: string): void {
      write(read().filter((e) => e.id !== id))
      if (kv.get(DEFAULT) === id) kv.set(DEFAULT, '')
    },

    setDefault(id: string | null): void {
      kv.set(DEFAULT, id && read().some((e) => e.id === id) ? id : '')
    },

    /** Pin one chat to an environment (or back to this Mac with null). Takes effect when its agent next starts. */
    bindChat(chatId: string, envId: string | null): void {
      kv.set(CHAT(chatId), envId ?? 'local')
    },

    /**
     * Where this chat's agent runs. A chat keeps what it first got (a conversation's session lives on
     * one machine); a chat with no record takes the default, if any, and keeps it from then on.
     * `allowDefault` is false for chats that need this Mac's tools (a Conductor's Main).
     */
    envForChat(chatId: string, allowDefault = true): RemoteEnv | null {
      const bound = kv.get(CHAT(chatId))
      if (bound === 'local') return null
      if (bound) return read().find((e) => e.id === bound) ?? null
      const d = allowDefault ? kv.get(DEFAULT) : ''
      const env = d ? read().find((e) => e.id === d) : undefined
      if (env) kv.set(CHAT(chatId), env.id)
      return env ?? null
    },

    runStore(chatId: string): RunStore {
      return {
        get(): RunRecord | null {
          try {
            const r = JSON.parse(kv.get(RUN(chatId)) || 'null')
            return r && typeof r.run === 'string' && typeof r.offset === 'number' ? r : null
          } catch {
            return null
          }
        },
        set: (r) => kv.set(RUN(chatId), JSON.stringify(r)),
        clear: () => kv.set(RUN(chatId), '')
      }
    }
  }
}
