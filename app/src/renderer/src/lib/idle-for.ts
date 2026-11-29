import { throttled } from './throttled'
/**
 * A 'cove:workspace-idle' listener for one project: it reacts when that project
 * went idle, or when the event names no project (a deliberate "refresh
 * everything"). Every row of the sidebar used to refresh — git branch, worktree
 * list, icon — whenever ANY agent anywhere finished a turn: with two dozen
 * projects and eighty chats, each turn's end started a burst of git processes
 * and synchronous work in the main process, and the app stalled while agents
 * worked (2026-10-22).
 */
export function idleFor(workspaceId: string | undefined, run: () => void): (e: Event) => void {
  return (e: Event): void => {
    const id = (e as CustomEvent<{ workspaceId?: string } | undefined>).detail?.workspaceId
    if (!id || !workspaceId || id === workspaceId) run()
  }
}

/**
 * idleFor for a read that may be asked for in bursts: news for this project (or with no project of
 * its own here) reads at once; news for every project (no workspaceId: projects:changed) reads at
 * once and then at most once per `gapMs` (lib/throttled.ts). Call `cancel` on unmount.
 */
export function idleForThrottled(
  workspaceId: string | undefined,
  run: () => void,
  gapMs = 1500
): { onIdle: (e: Event) => void; cancel: () => void } {
  const reads = throttled(run, gapMs)
  return {
    onIdle: (e: Event): void => {
      const id = (e as CustomEvent<{ workspaceId?: string } | undefined>).detail?.workspaceId
      if (!id) reads.soon()
      else if (!workspaceId || id === workspaceId) reads.now()
    },
    cancel: reads.cancel
  }
}
