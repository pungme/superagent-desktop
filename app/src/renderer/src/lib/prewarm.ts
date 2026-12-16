import { useStore } from '../state'
import { rememberMain } from './open-conductor'

/**
 * Warm the Conductors the person has not opened yet. The first visit to a project's Conductor
 * mounts its whole view (the list of agents, Main's transcript) and reads its state from main:
 * 380-1400 ms on the real stores, against 70-130 ms once it is mounted. So one project at a
 * time, when the window is idle, its Main chat is mounted hidden (as every opened project
 * already stays), and hovering a Conductor row in the sidebar does it at once. Never marks
 * anything read, never changes what is on screen, and `localStorage cove.noPrewarm = 1` turns it off.
 */
export const PREWARM_MAX = 8
const START_MS = 4000
const GAP_MS = 1500

const warmed = new Set<string>()

/** Mount `workspaceId`'s Conductor chat hidden (once). Resolves when it is asked for. */
export async function warmConductor(workspaceId: string): Promise<void> {
  if (warmed.has(workspaceId) || localStorage.getItem('cove.noPrewarm') === '1') return
  warmed.add(workspaceId)
  try {
    const state = await window.cove.conductorGet(workspaceId)
    if (!state) return
    rememberMain(workspaceId, state.chatId)
    useStore.setState((s) => ({ warmChat: { ...s.warmChat, [workspaceId]: state.chatId } }))
    window.dispatchEvent(new CustomEvent('cove:warm-workspace', { detail: { id: workspaceId } }))
  } catch {
    warmed.delete(workspaceId)
  }
}

/**
 * The window let go of a hidden project (shared/mount-keep.ts): forget it was warmed, so hovering
 * its row warms it again.
 */
export function forgetWarm(workspaceId: string): void {
  warmed.delete(workspaceId)
  if (useStore.getState().warmChat[workspaceId] === undefined) return
  useStore.setState((s) => {
    const next = { ...s.warmChat }
    delete next[workspaceId]
    return { warmChat: next }
  })
}

/** Walk the Conductors in the sidebar's order, one every GAP_MS, while the window is on screen. */
export function startPrewarm(): () => void {
  let alive = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = async (): Promise<void> => {
    if (!alive) return
    if (document.hidden || localStorage.getItem('cove.noPrewarm') === '1') {
      timer = setTimeout(run, GAP_MS * 4)
      return
    }
    let rows: { workspaceId: string }[] = []
    try {
      rows = await window.cove.conductorOverview()
    } catch {
      return
    }
    const active = useStore.getState().activeWorkspaceId
    const todo = rows
      .map((r) => r.workspaceId)
      .filter((id) => id !== active && !warmed.has(id))
      .slice(0, PREWARM_MAX)
    const next = (i: number): void => {
      if (!alive || i >= todo.length) return
      const go = (): void => {
        if (!alive) return
        if (document.hidden) {
          timer = setTimeout(go, GAP_MS)
          return
        }
        void warmConductor(todo[i]).then(() => {
          timer = setTimeout(() => next(i + 1), GAP_MS)
        })
      }
      const ric = (
        window as unknown as { requestIdleCallback?: (f: () => void, o?: object) => void }
      ).requestIdleCallback
      if (ric) ric(go, { timeout: 2000 })
      else go()
    }
    next(0)
  }
  timer = setTimeout(run, START_MS)
  return () => {
    alive = false
    if (timer) clearTimeout(timer)
  }
}
