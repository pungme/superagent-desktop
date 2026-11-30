/**
 * Which transcript rows a chat has already shown, kept per chat for the life of the window (not per
 * mount). Opening the Conductor, coming back from an agent, another project or a refocus remounts
 * the chat: rows already in the transcript must not play their entrance again. The first draw of a
 * chat that has rows is its baseline (all of it counts as seen); only rows that arrive after it
 * animate, once. Older history that loads after the first draw sits above rows already seen and is
 * not an arrival either.
 */
const seenByChat = new Map<string, Set<string>>()
const baselined = new Set<string>()

export function seenRows(chatId: string): Set<string> {
  let set = seenByChat.get(chatId)
  if (!set) seenByChat.set(chatId, (set = new Set()))
  return set
}

/** Call on every render with the row keys in order and the length seen last render. */
export function settleSeen(chatId: string, keys: string[], lastLen: number): void {
  const seen = seenRows(chatId)
  if (!baselined.has(chatId)) {
    if (keys.length === 0) return
    baselined.add(chatId)
    for (const k of keys) seen.add(k)
    return
  }
  if (keys.length === lastLen) return
  let last = -1
  for (let i = keys.length - 1; i >= 0 && last < 0; i--) if (seen.has(keys[i])) last = i
  for (let i = 0; i < last; i++) seen.add(keys[i])
}

/** Test hook. */
export function forgetSeen(): void {
  seenByChat.clear()
  baselined.clear()
}
