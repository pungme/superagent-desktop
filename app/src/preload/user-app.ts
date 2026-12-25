import { contextBridge, ipcRenderer } from 'electron'

/**
 * All an app made in Superagent gets: a place to keep things, `superagent.data`. Main answers on
 * this view's own channel and knows which app it is from the view, so nothing here says who it is.
 *
 * What the app kept is read once, before its first script, so `get` answers at once. Changes are
 * gathered here and sent together: a page that saves in a loop costs main one message.
 */
const LIMIT = 5 * 1024 * 1024
const kept = new Map<string, string>(
  Object.entries((ipcRenderer.sendSync('sa-app:load') ?? {}) as Record<string, string>)
)
let bytes = [...kept].reduce((n, [k, v]) => n + k.length + v.length, 0)
const dirty = new Set<string>()
let timer: ReturnType<typeof setTimeout> | null = null

function flush(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (!dirty.size) return
  const changes = [...dirty].map((k) => [k, kept.get(k) ?? null])
  dirty.clear()
  ipcRenderer.send('sa-app:save', changes)
}
function changed(key: string): void {
  dirty.add(key)
  timer ??= setTimeout(flush, 200)
}
function put(key: string, text: string): void {
  if (!key || key.length > 300) throw new Error('A key is 1 to 300 characters')
  const next = bytes - (kept.has(key) ? key.length + kept.get(key)!.length : 0) + key.length + text.length
  if (next > LIMIT) throw new Error('This app is full: it can keep 5 MB')
  if (kept.get(key) === text) return
  bytes = next
  kept.set(key, text)
  changed(key)
}
function drop(key: string): void {
  if (!kept.has(key)) return
  bytes -= key.length + kept.get(key)!.length
  kept.delete(key)
  changed(key)
}
window.addEventListener('pagehide', flush)
document.addEventListener('visibilitychange', () => document.hidden && flush())

// The app's own keys and what it puts in localStorage share one store, told apart by a prefix.
const OWN = 'd:'
const LS = 'l:'
const names = (p: string): string[] =>
  [...kept.keys()].filter((k) => k.startsWith(p)).map((k) => k.slice(p.length))

contextBridge.exposeInMainWorld('superagent', {
  data: {
    get: (key: string, fallback?: unknown): unknown => {
      const v = kept.get(OWN + String(key))
      return v === undefined ? fallback : JSON.parse(v)
    },
    set: (key: string, value: unknown): void => {
      const text = JSON.stringify(value)
      if (text === undefined) drop(OWN + String(key))
      else put(OWN + String(key), text)
    },
    remove: (key: string): void => drop(OWN + String(key)),
    keys: (): string[] => names(OWN)
  }
})

/**
 * localStorage, kept in the same place. The view's own storage lives in memory only (so a deleted
 * app leaves nothing behind); a page written the usual way would silently forget everything.
 */
contextBridge.executeInMainWorld({
  func: (
    read: (k: string) => string | null,
    write: (k: string, v: string) => void,
    remove: (k: string) => void,
    list: () => string[]
  ) => {
    const api = {
      getItem: (k: unknown) => read(String(k)),
      setItem: (k: unknown, v: unknown) => write(String(k), String(v)),
      removeItem: (k: unknown) => remove(String(k)),
      clear: () => list().forEach((k) => remove(k)),
      key: (n: number) => list()[n] ?? null
    }
    const store = new Proxy(api as Record<string, unknown>, {
      get: (t, k) =>
        k === 'length'
          ? list().length
          : typeof k === 'symbol'
            ? undefined
            : Object.hasOwn(t, k)
              ? t[k]
              : (read(k) ?? undefined),
      set: (_t, k, v) => {
        write(String(k), String(v))
        return true
      },
      deleteProperty: (_t, k) => {
        remove(String(k))
        return true
      },
      has: (t, k) => Object.hasOwn(t, k) || read(String(k)) !== null,
      ownKeys: () => list(),
      getOwnPropertyDescriptor: (_t, k) => {
        const v = read(String(k))
        return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true }
      }
    })
    Object.defineProperty(window, 'localStorage', { value: store, configurable: false })
    // Would put the Mac's print window up; an app is a page to look at.
    Object.defineProperty(window, 'print', { value: () => undefined, configurable: false })
  },
  args: [
    (k: string) => kept.get(LS + k) ?? null,
    (k: string, v: string) => put(LS + k, v),
    (k: string) => drop(LS + k),
    () => names(LS)
  ]
})
