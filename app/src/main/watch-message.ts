import { getChat, getDb } from './store'
import { watchLeftAQuestion, watchWaitsOnPerson } from './person-wait'

export { WATCH_MESSAGE_PREFIX, isWatchMessage } from '../shared/watch-message'

/** May a Watch message go to this chat now? Never while anything there could take it for an answer. */
export function watchMessageAllowed(chatId: string, projectId?: string): boolean {
  try {
    const chat = getChat(chatId)
    if (!chat || (projectId !== undefined && chat.workspaceId !== projectId)) return false
    const project = getDb()
      .prepare('SELECT id, archivedAt, conductorClosedAt, conductorParentId FROM chats WHERE workspaceId = ?')
      .all(chat.workspaceId) as { id: string; archivedAt: number | null; conductorClosedAt: number | null; conductorParentId?: string | null }[]
    return (
      project.some((c) => c.id === chatId) &&
      project.every((c) => !watchWaitsOnPerson(c.id, c.id !== chatId && !!(c.archivedAt || c.conductorClosedAt))) &&
      // A question in plain words: this chat's own, and for a Conductor those of its agents, which it
      // could pass the message on to as the answer.
      project.every(
        (c) =>
          !(c.id === chatId || (c.conductorParentId === chatId && !c.archivedAt && !c.conductorClosedAt)) ||
          !watchLeftAQuestion(c.id)
      )
    )
  } catch { return false }
}
