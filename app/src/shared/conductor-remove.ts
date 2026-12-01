/**
 * Removing a project's Conductor (2026-12-01, "how do i delete conductor?"): the words the confirm
 * sheet shows, on the Mac and the phone (iOS mirrors them in ConductorRemove.swift), and the name
 * the old Main chat gets so its history reads as what it was in the project's chat list.
 *
 * What removing does is in conductor-store `removeConductor` and conductor-tools
 * `removeConductorFor`: Main's agent stops and its Conductor tools go with it; the project, Main's
 * chat and every agent's chat stay; agents that are working keep working as ordinary chats; no
 * folder, worktree or branch is touched. Undo puts it back for `UNDO_MS`.
 */

/** How long the Undo stays offered after a removal. */
export const REMOVE_UNDO_MS = 8000
/** How long main keeps what Undo needs (a phone's Undo may arrive a little late). */
export const REMOVE_KEEP_MS = 10 * 60_000

export interface RemoveAgent {
  chatId: string
  title: string
  /** "WD-299" or "#142", as the cards name it. */
  ref: string
}

/** What the confirm sheet needs (`conductor:remove-preview`, companion `conductor.removePreview`). */
export interface RemovePreview {
  workspaceId: string
  name: string
  /** Open agents connected to it (closed ones not counted). */
  agents: number
  /** Agents with a turn or background work running now: they keep running. */
  running: RemoveAgent[]
}

export interface RemoveWords {
  title: string
  /** What stops, one line each. */
  stops: string[]
  /** What stays, one line each. */
  stays: string[]
  /** Above the list of running agents, or null when none runs. */
  runningHead: string | null
  confirm: string
  /** The toast after removing. */
  done: string
}

const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`

export function removeWords(p: Pick<RemovePreview, 'name' | 'agents' | 'running'>): RemoveWords {
  const name = p.name.trim() || 'this project'
  const n = p.running.length
  return {
    title: `Remove the Conductor from ${name}?`,
    stops: [
      'The Conductor chat stops, and stops starting, routing to and checking on agents.',
      `${name} leaves the Conductor list here and on your phone.`
    ],
    stays: [
      `${name} and all its chats stay.`,
      p.agents > 0
        ? `Its ${plural(p.agents, 'agent')} become${p.agents === 1 ? 's' : ''} ordinary chats of the project, with their worktrees and branches.`
        : 'Worktrees and branches stay. Nothing is deleted from disk.',
      "The Conductor's conversation stays in the project's chats, as \"" + endedTitle() + '".'
    ],
    runningHead:
      n > 0 ? `${plural(n, 'agent')} ${n === 1 ? 'is' : 'are'} working and will keep going:` : null,
    confirm: 'Remove Conductor',
    done: `Removed the Conductor from ${name}`
  }
}

/** The old Main chat's new title. Dated, so two earlier Conductors of one project read apart. */
export function endedTitle(at: Date = new Date()): string {
  const d = at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `Earlier Conductor (${d})`
}

/** Kept per project in kv `conductor.formerMains`: chats that were a Main, never adopted as agents. */
export const FORMER_MAINS_KEY = 'conductor.formerMains'

export function parseFormerMains(raw: string | undefined | null): Record<string, string[]> {
  try {
    const v = JSON.parse(raw ?? '{}') as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, string[]> = {}
    for (const [k, ids] of Object.entries(v as Record<string, unknown>))
      if (Array.isArray(ids)) out[k] = ids.filter((x): x is string => typeof x === 'string')
    return out
  } catch {
    return {}
  }
}
