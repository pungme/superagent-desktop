import { useStore } from '../state'

/** An agent to open once the project's Conductor list is on screen (set by openConductor). */
let pending: { workspaceId: string; chatId: string; at: number } | null = null

/**
 * The agent the sidebar asked to open in this project, once: the list takes it when it mounts
 * (or hears `cove:conductor-inspect` while mounted). Stale after a few seconds.
 */
export function takePendingInspect(workspaceId: string): string | null {
  const p = pending
  if (!p || p.workspaceId !== workspaceId) return null
  pending = null
  return Date.now() - p.at < 5000 ? p.chatId : null
}

/**
 * Open a project's Conductor: its Main chat, which shows as the Conductor view. Used by the
 * sidebar's Conductor section and right after a Conductor is started. With `chatId`, that agent
 * opens in it (the sidebar row's agent rectangles).
 */
export async function openConductor(workspaceId: string, chatId?: string): Promise<void> {
  const state = await window.cove.conductorGet(workspaceId)
  const st = useStore.getState()
  st.setActive(workspaceId)
  // Main's desk shows as the Conductor view by itself: Main on the left, the sessions on the right.
  if (state) st.selectChat(workspaceId, state.chatId)
  if (!chatId) {
    // Its message box takes the keyboard (EasyChat), also when it was already on screen.
    window.dispatchEvent(new CustomEvent('cove:conductor-opened', { detail: { workspaceId } }))
    return
  }
  pending = { workspaceId, chatId, at: Date.now() }
  // A list already on screen takes it now; one that mounts with this render takes `pending`.
  window.dispatchEvent(
    new CustomEvent('cove:conductor-inspect', { detail: { chatId, workspaceId } })
  )
}
