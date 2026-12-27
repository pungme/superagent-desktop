import { useStore } from '../state'
import { revealWorkspace } from './reveal-workspace'
import { afterPaint } from './after-paint'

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

/** Each project's Main chat as last read, so a click never waits for main to say which it is. */
const mainOf = new Map<string, string>()
export function rememberMain(workspaceId: string, chatId: string): void {
  mainOf.set(workspaceId, chatId)
}

/**
 * Open a project's Conductor: its Main chat, which shows as the Conductor view. Used by the
 * sidebar's Conductor section and right after a Conductor is started. With `chatId`, that agent
 * opens in it (the sidebar row's agent rectangles).
 */
export async function openConductor(workspaceId: string, chatId?: string): Promise<void> {
  await revealWorkspace(workspaceId)
  // Show it at once from what is known (the chat id never changes while the Conductor exists);
  // the read from main (50+ ms with hundreds of agents) only confirms it afterwards.
  const known = mainOf.get(workspaceId) ?? useStore.getState().warmChat[workspaceId]
  const show = (id: string): void => {
    const st = useStore.getState()
    st.setActive(workspaceId)
    // Main's desk shows as the Conductor view by itself: Main on the left, the sessions on the right.
    st.selectChat(workspaceId, id)
  }
  if (known) {
    show(known)
    // The read below blocks main; the page of the Conductor being left must come down before it.
    await afterPaint()
    // Clicked on to another project meanwhile: nothing to confirm here any more.
    if (useStore.getState().activeWorkspaceId !== workspaceId) return
  }
  const state = await window.cove.conductorGet(workspaceId)
  if (state) {
    rememberMain(workspaceId, state.chatId)
    if (state.chatId !== known) show(state.chatId)
  } else if (!known) useStore.getState().setActive(workspaceId)
  if (!chatId) {
    // The Conductor itself: its list, never the agent that was open over Main's right side last time.
    window.dispatchEvent(new CustomEvent('cove:conductor-list', { detail: { workspaceId } }))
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

/**
 * A keyboard jump to an agent (⌘K's agent rows, ⌘⇧I): the agent's whole chat, the same as the
 * inspector's "Open as full chat". The Conductor is one ⌘⇧C (or its sidebar card) away.
 */
export async function openAgentFull(workspaceId: string, chatId: string): Promise<void> {
  await revealWorkspace(workspaceId)
  const st = useStore.getState()
  st.setActive(workspaceId)
  st.selectChat(workspaceId, chatId)
}
