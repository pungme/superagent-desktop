import {
  appendChatItems,
  copyChatModel,
  createChat,
  getChat,
  loadChatItems,
  markPendingBranch,
  setChatPinnedAfter,
  setChatProvider,
  setChatTitle,
  spaceOfChat,
  DESKTOP_WORKSPACE_ID
} from './store'
import { markContextCopied } from './agent'
import { chatCopied } from './user-app-guard'
import { flushAllTranscripts } from './transcripts'

/**
 * Duplicate a conversation: the same project, agent and model, the whole
 * transcript, and its agent catches up from a recap on the first message (it
 * has no memory of the original; see agent.ts takeRecap). The copy is pinned,
 * right below the original, when the original is.
 *
 * It starts like "+ New chat": in a project it cuts its own copy of the folder on
 * its first message, so two conversations never work in one folder at once (and a
 * chat that already works in its own branch is not copied into the same branch).
 */
export async function duplicateChat(
  sourceId: string
): Promise<{ workspaceId: string; chatId: string } | null> {
  const source = getChat(sourceId)
  if (!source) return null
  // The copy sits beside the original, whatever workspace is on screen by then.
  const spaceId = spaceOfChat(sourceId)
  // What the window has not saved yet would be missing from the copy.
  await flushAllTranscripts(3000).catch(() => [])
  // A copy of an incognito chat is one too: an ordinary copy would keep all of it, and send it to the phone.
  const secret = source.incognito === 1
  const chatId = createChat(source.workspaceId, undefined, secret, spaceId)
  chatCopied(sourceId, chatId)
  if (source.workspaceId !== DESKTOP_WORKSPACE_ID && !secret) markPendingBranch(chatId)
  if (source.provider) setChatProvider(chatId, source.provider as never)
  copyChatModel(sourceId, chatId)
  if (source.title) setChatTitle(chatId, `${source.title} (copy)`)
  const items = loadChatItems(sourceId)
  if (items.length) {
    await appendChatItems(chatId, items)
    markContextCopied(chatId)
  }
  if (source.pinned) setChatPinnedAfter(chatId, sourceId)
  return { workspaceId: source.workspaceId, chatId }
}
