/**
 * The words typed on the start screen, sent as the new chat's first message. Its own message box
 * sends them once it is up (EasyChat's `cove:send-to-chat`, taken by one chat only). When the chat
 * never comes on screen, because another workspace was picked meanwhile, main sends them: they used
 * to be fired once at whatever was on screen, and were lost.
 */
export const BOX_UP_MS = 600
export const GIVE_UP_MS = 2_600
const AGAIN_MS = 200

export function sendFirst(chatId: string, text: string): void {
  const started = Date.now()
  const attempt = (): void => {
    const detail = { chatId, text, taken: false }
    window.dispatchEvent(new CustomEvent('cove:send-to-chat', { detail }))
    if (detail.taken) return
    if (Date.now() - started < GIVE_UP_MS) setTimeout(attempt, AGAIN_MS)
    else
      void window.cove
        .chatSendFirst(chatId, text)
        .catch(() => ({ ok: false }))
        .then((r) => {
          // Not sent after all: the words wait in that chat's message box instead of being lost.
          if (!r.ok) window.cove.draftSet(chatId, text)
        })
  }
  setTimeout(attempt, BOX_UP_MS)
}
