/**
 * The ONE way a project's display name and icon change (shared/project-look.ts for the rules and
 * words). The sheet in the window (`project:look-set`), the right-click inline rename, the phone's
 * `workspace.rename` and the agents' `app_rename_project` / `app_set_project_icon` all land here,
 * so the receipt, the one-step undo and the push to the phone are the same for each.
 *
 * Never renames the folder, never touches git: only `workspaces.name` and kv `icon:<id>`.
 * No Electron here (deps are handed in), so it is unit-tested against a fake store.
 */
import { cleanName, folderName, lookLine, type Look } from '../shared/project-look'
import { okIconPng } from '../shared/project-icon-suggest'

export interface LookDeps {
  workspace(id: string): { id: string; name: string; path: string; kind?: string } | undefined
  setName(id: string, name: string): void
  kvGet(key: string): string | undefined | null
  kvSet(key: string, value: string): void
  kvDel(key: string): void
  now?: () => number
}

export const iconKey = (id: string): string => `icon:${id}`
/** The look before the last change, for Undo (main-owned: shared/kv-owned.ts). */
export const prevKey = (id: string): string => `projectLook.prev:${id}`

/** A change: a name (null = back to the folder's), an icon PNG (null = back to the detected one). */
export interface LookChange {
  name?: string | null
  icon?: string | null
}

export type LookResult =
  | { ok: true; id: string; before: Look; after: Look; folder: string; line: string | null }
  | { ok: false; why: string }

export function currentLook(deps: LookDeps, id: string): (Look & { folder: string; canUndo: boolean; path: string }) | null {
  const ws = deps.workspace(id)
  if (!ws) return null
  return {
    name: ws.name,
    icon: deps.kvGet(iconKey(id)) || null,
    folder: folderName(ws.path),
    canUndo: !!deps.kvGet(prevKey(id)),
    path: ws.path
  }
}

function apply(deps: LookDeps, id: string, to: Look): void {
  deps.setName(id, to.name)
  if (to.icon) deps.kvSet(iconKey(id), to.icon)
  else deps.kvDel(iconKey(id))
}

export function changeProjectLook(deps: LookDeps, id: string, change: LookChange): LookResult {
  const cur = currentLook(deps, id)
  if (!cur) return { ok: false, why: 'There is no such project.' }
  const before: Look = { name: cur.name, icon: cur.icon }
  const after: Look = { ...before }
  if (change.name !== undefined) {
    if (change.name === null) after.name = cur.folder
    else {
      const n = cleanName(change.name)
      if (!n) return { ok: false, why: 'A name needs at least one letter.' }
      after.name = n
    }
  }
  if (change.icon !== undefined) {
    if (change.icon === null) after.icon = null
    else if (!okIconPng(change.icon)) return { ok: false, why: 'That picture could not be used (a PNG under 300 KB is needed).' }
    else after.icon = change.icon
  }
  const line = lookLine(before, after, cur.folder)
  if (!line) return { ok: true, id, before, after, folder: cur.folder, line: null }
  deps.kvSet(prevKey(id), JSON.stringify({ ...before, at: (deps.now ?? Date.now)() }))
  apply(deps, id, after)
  return { ok: true, id, before, after, folder: cur.folder, line }
}

/** Puts the look before the last change back; the undone look becomes the one Undo returns to. */
export function undoProjectLook(deps: LookDeps, id: string): LookResult {
  const cur = currentLook(deps, id)
  if (!cur) return { ok: false, why: 'There is no such project.' }
  let prev: Look | null = null
  try {
    const raw = deps.kvGet(prevKey(id))
    const p = raw ? (JSON.parse(raw) as Partial<Look>) : null
    if (p && typeof p.name === 'string' && cleanName(p.name))
      prev = { name: cleanName(p.name) as string, icon: okIconPng(p.icon) ? p.icon : null }
  } catch {
    prev = null
  }
  if (!prev) return { ok: false, why: 'There is no earlier name or icon to go back to.' }
  const before: Look = { name: cur.name, icon: cur.icon }
  deps.kvSet(prevKey(id), JSON.stringify({ ...before, at: (deps.now ?? Date.now)() }))
  apply(deps, id, prev)
  return { ok: true, id, before, after: prev, folder: cur.folder, line: lookLine(before, prev, cur.folder, true) }
}
