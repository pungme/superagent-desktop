import { useEffect, useState } from 'react'
import { idleFor } from '../lib/idle-for'

export type ProjectIconState =
  | { source: 'app-icon' | 'favicon' | 'custom'; dataUri: string }
  | { source: 'kind'; kind: string }
  | null

/** What a code/app project actually IS, read off its own files — a manual
 *  override if one was set, else a website's favicon, a native app's own app
 *  icon, or a symbolic glyph for a non-dev project (screenplay, design,
 *  music, documents). Re-fetched on 'cove:workspace-idle' so "Change icon…"
 *  and "Use detected icon" show up without a full reload. Browser-kind
 *  projects use their own live-page favicon instead (see WorkspaceRow). */
/**
 * Icons, kept. A row used to start blank every time it mounted (a project
 * folded open, a window reloaded, the sidebar re-rendered) and wait for the
 * main process to read the icon off disk again — so icons blinked out and back.
 * The last one seen is drawn at once, from memory, or from localStorage on a
 * fresh start; the refresh still runs, behind it.
 */
const memory = new Map<string, ProjectIconState>()
const STORE = 'cove.projectIcon:'
/** Big enough for an app icon; anything larger is not worth a storage slot. */
const MAX_STORED = 200_000

function remembered(key: string): ProjectIconState | undefined {
  if (memory.has(key)) return memory.get(key)
  try {
    const raw = localStorage.getItem(STORE + key)
    if (!raw) return undefined
    const icon = JSON.parse(raw) as ProjectIconState
    memory.set(key, icon)
    return icon
  } catch {
    return undefined
  }
}

function remember(key: string, icon: ProjectIconState): void {
  memory.set(key, icon)
  try {
    const raw = JSON.stringify(icon)
    if (raw.length <= MAX_STORED) localStorage.setItem(STORE + key, raw)
  } catch {
    /* storage full: memory still has it for this session */
  }
}

/**
 * One request per project at a time, and one per session unless something
 * changed. Every palette row and sidebar row used to ask main afresh on mount,
 * and main reads the folder to answer: opening ⌘K with hundreds of chats queued
 * hundreds of folder walks and froze the app.
 */
const inFlight = new Map<string, Promise<ProjectIconState>>()
const fetched = new Set<string>()
/**
 * An agent finishing in a project reads its icon again at most this often (and main keeps the same
 * gap): with many agents, a turn ended every few seconds and each one re-walked the project folder.
 */
export const FORCE_GAP_MS = 10 * 60_000
const forcedAt = new Map<string, number>()
/** Whether an idle refresh of this project should go to disk now (and note it if so). Pure but for the map. */
export function mayForce(key: string, now = Date.now()): boolean {
  if (now - (forcedAt.get(key) ?? -Infinity) < FORCE_GAP_MS) return false
  forcedAt.set(key, now)
  return true
}
function fetchIcon(
  key: string,
  workspaceId: string,
  path: string,
  force: boolean
): Promise<ProjectIconState> {
  if (!force && fetched.has(key) && memory.has(key)) return Promise.resolve(memory.get(key) ?? null)
  const running = inFlight.get(key)
  if (running) return running
  const p = window.cove
    .projectIcon(workspaceId, path, force)
    .then((d) => {
      const before = memory.get(key)
      if (JSON.stringify(before) !== JSON.stringify(d)) remember(key, d)
      else memory.set(key, d)
      fetched.add(key)
      return d
    })
    .finally(() => inFlight.delete(key))
  inFlight.set(key, p)
  return p
}

/** A project's icon was set here (the Conductor's offer): show it everywhere at once. */
export function applyProjectIcon(workspaceId: string, path: string, dataUri: string): void {
  const icon: ProjectIconState = { source: 'custom', dataUri }
  remember(`${workspaceId}|${path}`, icon)
  fetched.add(`${workspaceId}|${path}`)
  window.dispatchEvent(
    new CustomEvent('cove:project-icon-set', { detail: { workspaceId, path, icon } })
  )
}

/**
 * A project's icon changed in main (shared/project-look.ts: the sheet, an agent's tool, the phone):
 * a new picture shows everywhere at once; a reset forgets what was kept and reads the folder again.
 */
export function projectLookChanged(workspaceId: string, path: string, icon: string | null): void {
  if (icon) return applyProjectIcon(workspaceId, path, icon)
  const prefix = `${workspaceId}|`
  for (const k of [...memory.keys()]) if (k.startsWith(prefix)) memory.delete(k)
  for (const k of [...fetched]) if (k.startsWith(prefix)) fetched.delete(k)
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && k.startsWith(STORE + prefix)) localStorage.removeItem(k)
    }
  } catch {
    /* nothing kept */
  }
  window.dispatchEvent(new CustomEvent('cove:project-icon-refetch', { detail: { workspaceId } }))
}

type Listener = (e: Event) => void
const EVENTS = [
  'cove:workspace-idle',
  'cove:project-icon-set',
  'cove:project-icon-refetch'
] as const
const listeners = new Map<(typeof EVENTS)[number], Set<Listener>>(EVENTS.map((n) => [n, new Set()]))
const relay = (e: Event): void => {
  for (const fn of listeners.get(e.type as (typeof EVENTS)[number])!) fn(e)
}

/**
 * Hear the three icon events through one window listener each, however many icons are on screen
 * (Today's "Show all" draws one per to-do, some 900).
 */
export function hearIconEvents(on: Record<(typeof EVENTS)[number], Listener>): () => void {
  for (const name of EVENTS) {
    const set = listeners.get(name)!
    if (!set.size) window.addEventListener(name, relay)
    set.add(on[name])
  }
  return () => {
    for (const name of EVENTS) {
      const set = listeners.get(name)!
      set.delete(on[name])
      if (!set.size) window.removeEventListener(name, relay)
    }
  }
}

export function useProjectIcon(workspaceId: string, path: string, kind: string): ProjectIconState {
  const key = `${workspaceId}|${path}`
  const [icon, setIcon] = useState<ProjectIconState>(() =>
    kind === 'app' ? (remembered(key) ?? null) : null
  )
  const [seenKind, setSeenKind] = useState(kind)
  if (seenKind !== kind) {
    setSeenKind(kind)
    if (kind !== 'app') setIcon(null)
  }
  useEffect(() => {
    if (kind !== 'app') return
    let alive = true
    const refresh = (force: boolean): void => {
      fetchIcon(key, workspaceId, path, force)
        .then((d) => {
          if (alive) setIcon(d)
        })
        // A failed read keeps the icon that was there rather than blanking it.
        .catch(() => {})
    }
    refresh(false)
    // The agent finished in this project: its files may have changed, read again (not more than
    // every FORCE_GAP_MS for the project, however many rows show it and agents finish).
    const onIdle = idleFor(workspaceId, () => mayForce(key) && refresh(true))
    const onSet = (e: Event): void => {
      const d = (e as CustomEvent<{ workspaceId: string; icon: ProjectIconState }>).detail
      if (alive && d.workspaceId === workspaceId) setIcon(d.icon)
    }
    const onRefetch = (e: Event): void => {
      if ((e as CustomEvent<{ workspaceId: string }>).detail?.workspaceId === workspaceId)
        refresh(false)
    }
    const off = hearIconEvents({
      'cove:workspace-idle': onIdle,
      'cove:project-icon-set': onSet,
      'cove:project-icon-refetch': onRefetch
    })
    return () => {
      alive = false
      off()
    }
  }, [workspaceId, path, kind, key])
  return icon
}
