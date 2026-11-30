import { useSyncExternalStore } from 'react'

/**
 * Agents that are waiting out the Undo window after "Delete": the list hides them at once, and they
 * come back if the person undoes it or main keeps them (running, not ticked). Nothing is deleted
 * until the window is over, so hiding is all the list needs to do.
 */
let hidden: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())

export function hideAgents(ids: string[]): void {
  hidden = new Set([...hidden, ...ids])
  emit()
}
export function showAgents(ids: string[]): void {
  const next = new Set(hidden)
  for (const i of ids) next.delete(i)
  hidden = next
  emit()
}

export function useHiddenAgents(): ReadonlySet<string> {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => hidden
  )
}

/** Asks main to start the one confirmation for "Delete all closed" in this project. */
export function deleteAllClosed(workspaceId: string): void {
  void window.cove.conductorBulkStart(workspaceId, { kind: 'closed' })
}
