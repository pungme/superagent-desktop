import { noteUserMessage, browserInstruction, browserHasRefusal } from './browser-ask'
import {
  finishSignInForChat,
  allowBrowserReopen,
  browserFor,
  yourBrowser
} from './external-browser'
export function handleBrowserUserMessage({
  chatId,
  workspaceId,
  text,
  source
}: {
  chatId?: string
  workspaceId?: string
  text?: string
  source?: string
}): void {
  if (noteUserMessage(chatId, text, source)) {
    if (!workspaceId || !chatId) return
    const scope = `${workspaceId}::${chatId}`
    finishSignInForChat(scope)
    if (browserHasRefusal(chatId)) return
    const request = browserInstruction(String(text ?? ''))
    if (!request) return
    const named = /\b(brave|chrome|edge)\b/i.exec(request)?.[1].toLowerCase()
    const current = browserFor(scope)
    const id =
      named === 'brave' || named === 'chrome' || named === 'edge'
        ? named
        : current !== 'builtin'
          ? current
          : yourBrowser()
    if (id) allowBrowserReopen(id)
  }
}
