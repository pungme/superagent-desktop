import { useStore } from '../state'

/**
 * Helpers for the first screens: the start surface (StartScreen), the Conductor step of setting
 * up, and the sidebar's Conductor section while it is empty.
 */

/** The groups no project of the person's lives in. */
const TABS_GROUP = '__tabs'
const FLAT_GROUP = '__flat'

/** The landing's line, word for word. */
export const CONDUCTOR_HEADLINE = 'One conversation. A whole team.'

/** What a Conductor does, in three short lines. */
export const CONDUCTOR_LINES = [
  'You describe the goal in one chat.',
  'It plans the work and starts agents that build it side by side.',
  'You answer only what needs you.'
]

export type ProjectLite = { id: string; name: string }

/** The person's folder projects (not quick browser tabs, not browser projects), in sidebar order. */
export function folderProjects(
  tree: { name: string; workspaces: { id: string; name: string; kind?: string | null }[] }[]
): ProjectLite[] {
  return tree
    .filter((g) => g.name !== TABS_GROUP)
    .flatMap((g) => g.workspaces)
    .filter((w) => w.kind !== 'browser')
    .map((w) => ({ id: w.id, name: w.name }))
}

/**
 * The folder picker, then the project is added WITHOUT opening it: the screen that asked stays,
 * so it can offer the next step (a Conductor there, or a chat in it). Null when cancelled.
 */
export async function addFolderProject(): Promise<ProjectLite | null> {
  const picked = await window.cove.pickFolder()
  if (!picked) return null
  const { tree } = useStore.getState()
  const group =
    tree.find((g) => g.name === FLAT_GROUP) ?? tree.find((g) => g.name !== TABS_GROUP) ?? null
  const { tree: next, workspaceId } = await window.cove.createWorkspace(
    group?.id ?? '',
    picked.name,
    picked.path
  )
  useStore.setState({ tree: next })
  return { id: workspaceId, name: picked.name }
}

/** Open the Start Conductor sheet for a project (App owns it). */
export function askStartConductor(workspaceId: string): void {
  window.dispatchEvent(new CustomEvent('cove:start-conductor', { detail: { workspaceId } }))
}

/** Set by setting up ("Start a Conductor for …"): App opens the sheet once the app is on screen. */
export const PENDING_CONDUCTOR_KEY = 'cove.pendingConductor'

/**
 * The one hint for people who have never started a Conductor (the sidebar's Conductor section,
 * empty): a card until they dismiss it or start one, then a single quiet line. Per user, kept in
 * this profile's storage: `{ shownAt, dismissedAt? }`.
 */
export const CONDUCTOR_HINT_KEY = 'cove.conductorHint'

type HintRecord = { shownAt: number; dismissedAt?: number }

function readHint(): HintRecord | null {
  try {
    const v = JSON.parse(localStorage.getItem(CONDUCTOR_HINT_KEY) ?? 'null') as HintRecord | null
    return v && typeof v.shownAt === 'number' ? v : null
  } catch {
    return null
  }
}

/** Whether the card shows (else the quiet line). Records the first time it was shown. */
export function conductorHintOpen(now = Date.now()): boolean {
  const h = readHint()
  if (!h) {
    localStorage.setItem(CONDUCTOR_HINT_KEY, JSON.stringify({ shownAt: now }))
    return true
  }
  return !h.dismissedAt
}

export function dismissConductorHint(now = Date.now()): void {
  const h = readHint() ?? { shownAt: now }
  localStorage.setItem(CONDUCTOR_HINT_KEY, JSON.stringify({ ...h, dismissedAt: now }))
}
