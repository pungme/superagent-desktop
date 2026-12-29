/**
 * Sidebar actions that the window's menus AND the agents' app_* tools take, in one place:
 * duplicate a chat, move it to another project or workspace, archive a project. The IPC
 * handlers and menus in index.ts call these, and so do the tools in app-tools-more.ts, so a
 * tool never does a second, slightly different version of what a click does.
 *
 * Loaded lazily by the tools (it pulls in the agent, the companion and the live-agent probes).
 */

import { duplicateChat } from './chat-duplicate'
import { projectArchiveRefusal } from './chat-archive'
import { findSessionByChat, markContextLost, stopAgent } from './agent'
import { isGenerating as chatIsGenerating } from './companion/log'
import { backgroundOfChat, subAgentsOfChat } from './companion/reaper'
import { pushChats } from './companion'
import { askToOpen } from './open-request'
import { broadcastToWindows } from './util'
import {
  archiveProject,
  deleteWorkspace,
  DESKTOP_WORKSPACE_ID,
  getChat,
  getDb,
  getWorkspaceName,
  listAllChats,
  moveChatToSpace,
  moveChatToWorkspace
} from './store'

/** Copy a chat, then show the copy (a quiet test run has no window to show it in). */
export async function duplicateAndShow(
  chatId: string
): Promise<{ workspaceId: string; chatId: string } | null> {
  const copy = await duplicateChat(chatId)
  if (!copy) return null
  broadcastToWindows('projects:changed', {})
  pushChats()
  if (process.env.COVE_E2E_QUIET !== '1') askToOpen(copy.workspaceId, copy.chatId)
  return copy
}

/**
 * The chat menu's Move to Workspace: the chat changes workspace, the windows drop it from their
 * lists (`chat:left-workspace`), every other view reloads.
 */
export function moveChatToSpaceAndTell(chatId: string, spaceId: string): boolean {
  const from = getChat(chatId)?.workspaceId
  if (!from || !moveChatToSpace(chatId, spaceId)) return false
  if (from !== DESKTOP_WORKSPACE_ID) markContextLost(chatId)
  broadcastToWindows('chat:left-workspace', { chatId, workspaceId: from })
  broadcastToWindows('projects:changed', {})
  pushChats()
  return true
}

/**
 * Dragged out of its project (onto Chats, or into another project): the session goes with the
 * folder it ran in, so the next message re-seeds the new one with the conversation so far.
 */
export function moveChatToProject(chatId: string, toWorkspaceId: string): boolean {
  const moved = moveChatToWorkspace(chatId, toWorkspaceId)
  if (moved) {
    markContextLost(chatId)
    broadcastToWindows('projects:changed', {})
  }
  return moved
}

/**
 * Archive a whole project (chat-archive.ts): refused while anything in it runs, and the window
 * says why (`project:archive-refused`, the same toast as the archive itself). Menu, ⋯, ⌘K and
 * app_archive_project come here.
 */
export function archiveProjectChecked(wsId: string): { ok: boolean; why?: string } {
  const name = getWorkspaceName(wsId) ?? 'this project'
  const rows = getDb()
    .prepare('SELECT id, title, ticketNumber FROM chats WHERE workspaceId = ?')
    .all(wsId) as { id: string; title: string | null; ticketNumber: number | null }[]
  const mainId = (
    getDb().prepare('SELECT conductorChatId FROM workspaces WHERE id = ?').get(wsId) as
      | { conductorChatId: string | null }
      | undefined
  )?.conductorChatId
  const busy = rows
    .filter(
      (r) => chatIsGenerating(r.id) || backgroundOfChat(r.id) > 0 || subAgentsOfChat(r.id) > 0
    )
    .map((r) => ({ title: r.title, ticket: r.ticketNumber, main: r.id === mainId }))
  const why = projectArchiveRefusal(name, busy)
  if (why) {
    broadcastToWindows('project:archive-refused', { workspaceId: wsId, name, why })
    return { ok: false, why }
  }
  return { ok: archiveProject(wsId, true) }
}

/**
 * Remove a project from Superagent for good (its chats, routines and browser views go; the folder on
 * disk is never touched). The window's Remove and the phone's `workspace.remove` stop the agents and
 * drop the browser panes first, and so does app_delete_project.
 */
export async function removeProject(wsId: string, why: string): Promise<boolean> {
  if (!getWorkspaceName(wsId) || wsId === DESKTOP_WORKSPACE_ID) return false
  for (const c of listAllChats()) {
    if (c.workspaceId !== wsId) continue
    const s = findSessionByChat(c.id)
    if (s) stopAgent(s.id, why, { final: true })
  }
  const { destroyWorkspacePanes } = await import('./browser')
  destroyWorkspacePanes(wsId)
  deleteWorkspace(wsId)
  broadcastToWindows('projects:changed', {})
  pushChats()
  return true
}
