/**
 * Per-Conductor Auto-allow switch (shared/auto-allow.ts has the rules). Held in memory, so it is off
 * after a restart, except for the projects the person chose "Keep on" for (kv, main-owned). No
 * Electron: the kv is handed in, unit-tested on its own.
 */
import { AUTO_ALLOW_KEEP_KEY, parseKept } from '../shared/auto-allow'

export interface AutoAllowKv {
  get: (key: string) => string | null | undefined
  set: (key: string, value: string) => void
}

export interface AutoAllowState {
  on: boolean
  keep: boolean
}

/**
 * Whether a change lets agents do more: on while it is off, or kept after a restart while it is not. From a
 * phone that needs the person's signature (companion/auto-allow-phone.ts); anything else is free.
 */
export const allowsMore = (now: AutoAllowState, on: boolean, keep?: boolean): boolean =>
  on && (!now.on || (keep === true && !now.keep))

export class AutoAllow {
  private on = new Set<string>()
  private kept: Set<string>

  constructor(private kv: AutoAllowKv) {
    this.kept = new Set(parseKept(kv.get(AUTO_ALLOW_KEEP_KEY)))
    // Off at every start, unless the person chose to keep it on.
    for (const ws of this.kept) this.on.add(ws)
  }

  /** Off, and not kept, for every project `has` says no to: its Conductor went while nobody cleared this. */
  dropWithout(has: (workspaceId: string) => boolean): void {
    for (const ws of [...this.kept]) if (!has(ws)) this.set(ws, false)
  }

  isOn(workspaceId: string): boolean {
    return this.on.has(workspaceId)
  }

  state(workspaceId: string): AutoAllowState {
    return { on: this.on.has(workspaceId), keep: this.kept.has(workspaceId) }
  }

  /** `keep` left out keeps what was chosen before; turning off also drops "keep on". */
  set(workspaceId: string, on: boolean, keep?: boolean): AutoAllowState {
    if (on) this.on.add(workspaceId)
    else this.on.delete(workspaceId)
    const k = on ? (keep ?? this.kept.has(workspaceId)) : false
    if (k !== this.kept.has(workspaceId)) {
      if (k) this.kept.add(workspaceId)
      else this.kept.delete(workspaceId)
      this.kv.set(AUTO_ALLOW_KEEP_KEY, JSON.stringify([...this.kept]))
    }
    return this.state(workspaceId)
  }
}
