import { useStore } from '../state'

/**
 * Make a project's workspace (the person's work / hobby…) the one on screen, when it is
 * another one: the sidebar's tree and chats hold only the active workspace's, so
 * `setActive` on a project of another would show nothing. Resolves once the new tree and
 * chats are in the store. A project already shown (or none known to main, e.g. Chats) costs
 * nothing.
 */
export async function revealWorkspace(workspaceId: string): Promise<void> {
  const st = useStore.getState()
  if (st.tree.some((g) => g.workspaces.some((w) => w.id === workspaceId))) return
  const switched = await window.cove.spacesReveal(workspaceId).catch(() => false)
  if (!switched) return
  await useStore.getState().refresh()
  await useStore.getState().refreshChats()
}
