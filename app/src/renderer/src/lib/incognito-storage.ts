/**
 * localStorage without the incognito chats. Many keys name a chat (its tabs, its page, what was sent, prompts
 * saved for later), and localStorage is a file that keeps old values for a long time, also of keys that were
 * removed. So a key that names an incognito chat is kept in this window's memory instead; the reads answer as
 * if it were there, so nobody who uses localStorage has to know.
 */
const ids = new Set<string>()
const memory = new Map<string, string>()

/** The chat is incognito from now on (its id stays known after it is deleted: late writes come). */
export function noteIncognito(chatId: string): void {
  if (chatId) ids.add(chatId)
}
export function namesIncognito(key: string): boolean {
  for (const id of ids) if (key.includes(id)) return true
  return false
}

interface Mirror {
  set: (key: string, value: string) => void
  del: (key: string) => void
}

/** Puts the memory in front of `store`, once. `mirror` hears of every change to it, as main keeps a copy. */
export function installIncognitoStorage(store: Storage, mirror: Mirror): void {
  // What an older version, or a crash of one, left in the file.
  for (let i = store.length - 1; i >= 0; i--) {
    const k = store.key(i)
    if (k && namesIncognito(k)) store.removeItem(k)
  }
  const proto = Object.getPrototypeOf(store) as Storage
  const get = proto.getItem
  const set = proto.setItem
  const remove = proto.removeItem
  const key = proto.key
  const length = Object.getOwnPropertyDescriptor(proto, 'length')!.get!
  proto.getItem = function (k: string) {
    const mine = this === store ? memory.get(String(k)) : undefined
    return mine ?? get.call(this, k)
  }
  proto.setItem = function (k: string, v: string) {
    if (this === store && namesIncognito(String(k))) memory.set(String(k), String(v))
    else set.call(this, k, v)
    if (this === store) mirror.set(k, v)
  }
  proto.removeItem = function (k: string) {
    if (!(this === store && memory.delete(String(k)))) remove.call(this, k)
    if (this === store) mirror.del(k)
  }
  // Saved prompts are found by walking the keys.
  proto.key = function (i: number) {
    const n = length.call(this) as number
    return this === store && i >= n ? ([...memory.keys()][i - n] ?? null) : key.call(this, i)
  }
  Object.defineProperty(proto, 'length', {
    configurable: true,
    get(this: Storage) {
      return (length.call(this) as number) + (this === store ? memory.size : 0)
    }
  })
}
