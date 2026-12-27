/**
 * Custom groups in the agents list (2026-12-01, the person: "are these group dynamic. maybe
 * conductor can decide to create a custom one"). A group is a short name (and optionally a topic
 * icon) that several agents share when the state groups do not show what they have in common: a
 * release ("Beta.89 follow-ups"), a blocker outside ("Waiting on Apple"), an epic or a ticket.
 *
 * - The Conductor makes them with `conductor_group`, sparingly (3+ agents), and dissolves its own
 *   when they no longer apply. A group the person made by hand is theirs: the Conductor may add
 *   agents to it, never rename, delete or empty it.
 * - An agent is in at most one group. It keeps its own state pill; an agent that needs the person
 *   is shown under Needs you anyway (with its group's name), so nothing that needs them is buried.
 * - Custom groups sit between Needs you and the state groups, in the order they were made. An
 *   empty group is gone (pruned on every change and every read).
 * - Saved per project (kv `conductor.groups:<workspaceId>`), sent to the window and the phone
 *   (`ConductorState.groups`, `ConductorSession.group`).
 */

import type { AgentState } from './conductor-state'

export interface AgentGroup {
  id: string
  name: string
  /** An AgentTopic key (the same icons as the agents), optional. */
  icon?: string
  /** Who made it: a person's group is never dissolved by the Conductor. */
  by: 'person' | 'conductor'
  /** When it was made (ms): the list's order of groups. */
  at: number
  /** Its agents' chat ids, in the order they were added. */
  members: string[]
}

export const GROUP_NAME_MAX = 32

/** "  waiting  on Apple " → "waiting on Apple"; at most GROUP_NAME_MAX characters. */
export function cleanGroupName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_MAX).trim()
}

export type GroupAction =
  | { kind: 'create'; name: string; icon?: string | null; members?: string[] }
  | { kind: 'rename'; id: string; name?: string; icon?: string | null }
  | { kind: 'delete'; id: string }
  | { kind: 'add'; id: string; members: string[] }
  | { kind: 'remove'; members: string[] }

export type GroupResult =
  | { ok: true; groups: AgentGroup[]; group?: AgentGroup; note?: string }
  | { ok: false; why: string; groups: AgentGroup[] }

/** The group an agent is in, if any. */
export function groupOfAgent(groups: AgentGroup[], chatId: string): AgentGroup | undefined {
  return groups.find((g) => g.members.includes(chatId))
}

/** A group by id, or by name (any case) for the Conductor's convenience. */
export function findGroup(groups: AgentGroup[], ref: string): AgentGroup | undefined {
  const r = ref.trim()
  const low = cleanGroupName(r).toLowerCase()
  return groups.find((g) => g.id === r) ?? groups.find((g) => g.name.toLowerCase() === low)
}

const without = (groups: AgentGroup[], ids: Set<string>): AgentGroup[] =>
  groups.map((g) => ({ ...g, members: g.members.filter((m) => !ids.has(m)) }))

/**
 * Drop members that are no longer agents of the project, then empty groups. `closed` (optional)
 * lists closed agents: a Conductor group whose every member is closed no longer applies and goes;
 * a person's stays (hidden while all its agents are closed, back if one is reopened).
 */
export function pruneGroups(
  groups: AgentGroup[],
  known: Set<string>,
  closed?: Set<string>
): AgentGroup[] {
  return groups
    .map((g) => ({ ...g, members: g.members.filter((m) => known.has(m)) }))
    .filter((g) => g.members.length > 0)
    .filter((g) => g.by === 'person' || !closed || g.members.some((m) => !closed.has(m)))
}

/**
 * Apply one change. `by` is who asks; the Conductor may not rename, delete or take agents out of a
 * group the person made (it may add to one). `newId` makes the id of a created group (injected so
 * tests are stable).
 */
export function applyGroupAction(
  groups: AgentGroup[],
  a: GroupAction,
  by: 'person' | 'conductor',
  newId: () => string,
  now = Date.now()
): GroupResult {
  const fail = (why: string): GroupResult => ({ ok: false, why, groups })
  const personsBlock = (g: AgentGroup | undefined): boolean => by === 'conductor' && g?.by === 'person'
  if (a.kind === 'create') {
    const name = cleanGroupName(a.name)
    if (!name) return fail('A group needs a name.')
    const members = [...new Set(a.members ?? [])]
    const same = findGroup(groups, name)
    if (same) {
      // Creating a group that exists adds to it.
      if (!members.length) return { ok: true, groups, group: same, note: 'exists' }
      return applyGroupAction(groups, { kind: 'add', id: same.id, members }, by, newId, now)
    }
    const takenFromPerson = members.filter((m) => personsBlock(groupOfAgent(groups, m)))
    if (takenFromPerson.length) return fail(lockedWhy(groups, takenFromPerson[0]))
    const g: AgentGroup = {
      id: newId(),
      name,
      ...(a.icon ? { icon: a.icon } : {}),
      by,
      at: now,
      members
    }
    const rest = without(groups, new Set(members)).filter((x) => x.members.length > 0)
    return { ok: true, groups: [...rest, g], group: g }
  }
  if (a.kind === 'remove') {
    const ids = new Set(a.members)
    const locked = a.members.filter((m) => personsBlock(groupOfAgent(groups, m)))
    if (locked.length) return fail(lockedWhy(groups, locked[0]))
    return { ok: true, groups: without(groups, ids).filter((x) => x.members.length > 0) }
  }
  const g = groups.find((x) => x.id === a.id)
  if (!g) return fail('No such group.')
  if (a.kind === 'rename') {
    if (personsBlock(g)) return fail(`"${g.name}" was made by the person: it is theirs to rename.`)
    const name = a.name === undefined ? g.name : cleanGroupName(a.name)
    if (!name) return fail('A group needs a name.')
    const clash = groups.find((x) => x.id !== g.id && x.name.toLowerCase() === name.toLowerCase())
    if (clash) return fail(`There is already a group called "${clash.name}".`)
    const icon = a.icon === undefined ? g.icon : a.icon || undefined
    const next: AgentGroup = { ...g, name, ...(icon ? { icon } : {}) }
    if (!icon) delete next.icon
    return { ok: true, groups: groups.map((x) => (x.id === g.id ? next : x)), group: next }
  }
  if (a.kind === 'delete') {
    if (personsBlock(g)) return fail(`"${g.name}" was made by the person: only they can delete it.`)
    return { ok: true, groups: groups.filter((x) => x.id !== g.id) }
  }
  // add
  const members = [...new Set(a.members)].filter((m) => !g.members.includes(m))
  const locked = members.filter((m) => personsBlock(groupOfAgent(groups, m)))
  if (locked.length) return fail(lockedWhy(groups, locked[0]))
  const moved = without(groups, new Set(members)).map((x) =>
    x.id === g.id ? { ...x, members: [...x.members, ...members] } : x
  )
  const out = moved.filter((x) => x.members.length > 0)
  return { ok: true, groups: out, group: out.find((x) => x.id === g.id) }
}

function lockedWhy(groups: AgentGroup[], chatId: string): string {
  const g = groupOfAgent(groups, chatId)
  return `That agent is in "${g?.name}", a group the person made: leave it there.`
}

/** Read a saved list, dropping anything malformed. */
export function parseGroups(raw: string | null | undefined): AgentGroup[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    if (!Array.isArray(v)) return []
    return v
      .filter(
        (g): g is AgentGroup =>
          !!g &&
          typeof g.id === 'string' &&
          typeof g.name === 'string' &&
          Array.isArray(g.members) &&
          (g.by === 'person' || g.by === 'conductor')
      )
      .map((g) => ({
        id: g.id,
        name: cleanGroupName(g.name) || 'Group',
        ...(typeof g.icon === 'string' && g.icon ? { icon: g.icon } : {}),
        by: g.by,
        at: Number(g.at) || 0,
        members: g.members.filter((m): m is string => typeof m === 'string')
      }))
  } catch {
    return []
  }
}

/** Where an agent sits in the list: Needs you, Queued, its custom group, or its state group. */
export type ListSection = AgentState | 'queued' | `group:${string}`

/**
 * The section an agent is listed under. Needs you always wins (never buried in a group); a closed
 * agent is Closed; an agent held until the Mac has room is Queued (2026-12-21, "the queue doesnt
 * show up here?": it has never run, so its state is Stopped, folded away below Done); otherwise its
 * custom group, else its state (`state` is groupOf's answer).
 */
export function sectionOf(
  chatId: string,
  state: AgentState,
  groupIdOf: (chatId: string) => string | undefined,
  queued = false
): ListSection {
  if (state === 'needs-you' || state === 'closed') return state
  if (queued) return 'queued'
  const g = groupIdOf(chatId)
  return g ? `group:${g}` : state
}

/**
 * The list's state order (2026-12-17, the person: Ready to check buried at the bottom "makes no
 * sense"): what needs the person first (Needs you, Ready to check), then what is moving (Working,
 * Later, Waiting), then Done, Stopped, Closed. Every list, strip and palette ranks by this.
 */
export const STATE_RANK: Record<AgentState, number> = {
  'needs-you': 0,
  ready: 1,
  working: 2,
  later: 3,
  waiting: 4,
  done: 5,
  idle: 6,
  closed: 7
}

/** Queued (held until the Mac has room) sits right under Working: it is the next to run. */
export const QUEUED_RANK = STATE_RANK.working + 0.5

/** The states in list order. */
export const STATE_ORDER = (Object.keys(STATE_RANK) as AgentState[]).sort(
  (a, b) => STATE_RANK[a] - STATE_RANK[b]
)

/**
 * A section's place in the list: Needs you, Ready to check, then the custom groups in the order
 * they were made, then Working, Later, Waiting, Done, Stopped, Closed. Inside a custom group agents keep the
 * state order (`STATE_RANK`) and then the most recently active first.
 */
export function sectionRank(sec: ListSection, groupOrder: Map<string, number>): number {
  if (sec.startsWith('group:')) return 2 + (groupOrder.get(sec.slice(6)) ?? 0)
  const r = sec === 'queued' ? QUEUED_RANK : (STATE_RANK[sec as AgentState] ?? 3)
  // Needs you and Ready to check stay above the custom groups: both wait on the person.
  return r <= 1 ? r : r + groupOrder.size
}

export function stateRank(s: AgentState): number {
  return STATE_RANK[s] ?? 3
}

/** Groups in list order (oldest first; equal times by name). */
export function orderedGroups(groups: AgentGroup[]): AgentGroup[] {
  return [...groups].sort((a, b) => a.at - b.at || a.name.localeCompare(b.name))
}

/**
 * The lines Main is shown about groups (its state block): each group, who made it and its agents
 * by name, plus a nudge to dissolve a Conductor group whose agents are all done.
 */
export function describeGroups(
  groups: AgentGroup[],
  nameOf: (chatId: string) => string | null,
  stateOfAgent: (chatId: string) => AgentState | undefined
): string[] {
  return orderedGroups(groups).map((g) => {
    const names = g.members.map((m) => nameOf(m)).filter(Boolean)
    const live = g.members.filter((m) => {
      const s = stateOfAgent(m)
      return s && s !== 'done' && s !== 'closed'
    })
    const tail =
      g.by === 'conductor' && live.length === 0 ? ' — all done: dissolve it (conductor_group delete)' : ''
    return `"${g.name}" (${g.by === 'person' ? "the person's, keep it" : 'yours'}): ${names.join(', ')}${tail}`
  })
}
