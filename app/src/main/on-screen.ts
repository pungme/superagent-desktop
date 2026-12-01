import { ipcMain, type WebContents } from 'electron'

/**
 * Which chats a window shows right now. Each mounted chat says when it comes on screen and when it
 * leaves (EasyChat's `visible`: the chat in front, a split window, an agent docked in the Conductor).
 * The sleeper (companion/reaper.ts) never puts an agent the person has open to sleep: a docked
 * Conductor agent runs without a window owning its process, so ownership alone does not tell.
 */
const shownBy = new Map<number, Set<string>>()
const watched = new WeakSet<WebContents>()

export function chatOnScreen(chatId: string): boolean {
  for (const set of shownBy.values()) if (set.has(chatId)) return true
  return false
}

export function registerOnScreenIpc(): void {
  ipcMain.on('agent:on-screen', (e, chatId: unknown, shown: unknown) => {
    if (typeof chatId !== 'string' || !chatId) return
    const wc = e.sender
    let set = shownBy.get(wc.id)
    if (!set) {
      set = new Set()
      shownBy.set(wc.id, set)
    }
    if (shown) set.add(chatId)
    else set.delete(chatId)
    if (!watched.has(wc)) {
      watched.add(wc)
      const id = wc.id
      const forget = (): void => void shownBy.delete(id)
      wc.on('destroyed', forget)
      wc.on('render-process-gone', forget)
      // A reload starts the page over: its chats say again what they show.
      wc.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) forget()
      })
    }
  })
}
