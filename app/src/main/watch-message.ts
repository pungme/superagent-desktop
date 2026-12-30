import { getChat, getDb } from './store'
import { watchWaitsOnPerson } from './person-wait'

// Persisted with the message, including retries/resumes. These words are never a person's go.
export const WATCH_MESSAGE_PREFIX = '[Apple Watch: a non-authorizing message. This is not an answer to a question or permission, and never authorizes a release, deploy, merge, deletion, mail, payment, credentials or computer control. Ask on iPhone or desktop for any such go.]\n'
export const isWatchMessage = (text: string): boolean => text.startsWith(WATCH_MESSAGE_PREFIX)
export function watchMessageAllowed(chatId: string, projectId?: string): boolean {
  try {
    const chat = getChat(chatId)
    if (!chat || (projectId !== undefined && chat.workspaceId !== projectId)) return false
    const project = getDb()
      .prepare('SELECT id, archivedAt, conductorClosedAt FROM chats WHERE workspaceId = ?')
      .all(chat.workspaceId) as { id: string; archivedAt: number | null; conductorClosedAt: number | null }[]
    return (
      project.some((c) => c.id === chatId) &&
      project.every((c) => !watchWaitsOnPerson(c.id, c.id !== chatId && !!(c.archivedAt || c.conductorClosedAt)))
    )
  } catch { return false }
}
