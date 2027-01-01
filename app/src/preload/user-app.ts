import { contextBridge, ipcRenderer } from 'electron'
import { PageStore } from '../shared/user-app-data'
import type { MacAnswer } from '../shared/user-app-mac'

/**
 * All an app made in Superagent gets: a place to keep things, `superagent.data`. Main answers on
 * this view's own channel and knows which app it is from the view, so nothing here says who it is.
 *
 * What the app kept is read once, before its first script, so `get` answers at once. Changes are
 * gathered here and sent together: a page that saves in a loop costs main one message.
 */
function bridge(): void {
  const store = new PageStore((ipcRenderer.sendSync('sa-app:load') ?? {}) as Record<string, string>)
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The page is going: what it still saves has no later. */
  let leaving = false
  /** The person's phone is saving into this app: what changes here meanwhile waits for main's word. */
  let held = false

  function flush(): void {
    if (timer) clearTimeout(timer)
    timer = null
    held = false
    const changes = store.changes()
    if (changes.length) ipcRenderer.send('sa-app:save', changes)
  }
  // A start reads what the page holds: main asks for what is not sent yet (user-app-view.ts savedNow).
  ipcRenderer.on('sa-app:send', () => {
    flush()
    ipcRenderer.send('sa-app:sent')
  })
  const soon = (changed: boolean): void => {
    if (!changed) return
    if (leaving) flush()
    else if (!held) timer ??= setTimeout(flush, 200)
  }
  const put = (key: string, text: string): void => soon(store.put(key, text))
  const drop = (key: string): void => soon(store.drop(key))
  // Everything so far goes first, so main compares the phone's changes with the newest there is.
  ipcRenderer.on('sa-app:hold', () => {
    flush()
    held = true
    ipcRenderer.send('sa-app:held')
  })
  ipcRenderer.on('sa-app:go-on', flush)
  // Only the browser's own: a page can send itself any event, and would end the hold with it.
  window.addEventListener('pagehide', (e) => {
    if (!e.isTrusted) return
    leaving = true
    flush()
  })
  window.addEventListener('pageshow', (e) => {
    if (e.isTrusted) leaving = false
  })
  document.addEventListener('visibilitychange', (e) => e.isTrusted && document.hidden && flush())

  // The app's own keys and what it puts in localStorage share one store, told apart by a prefix.
  const OWN = 'd:'
  const LS = 'l:'
  const names = (p: string): string[] =>
    store.keys().filter((k) => k.startsWith(p)).map((k) => k.slice(p.length))

  contextBridge.exposeInMainWorld('superagent', {
    data: {
      get: (key: string, fallback?: unknown): unknown => {
        const v = store.get(OWN + String(key))
        return v === undefined ? fallback : JSON.parse(v)
      },
      set: (key: string, value: unknown): void => {
        const text = JSON.stringify(value)
        if (text === undefined) drop(OWN + String(key))
        else put(OWN + String(key), text)
      },
      remove: (key: string): void => drop(OWN + String(key)),
      keys: (): string[] => names(OWN)
    },
    /**
     * One helper of its app.json, by name. Main asks the person, runs it inside what they allowed and
     * answers { ok: true, value } or { ok: false, code, why }, never an exception. `code`: not-connected, refused, stopped,
     * bad-call, failed, busy, not-here.
     */
    mac: {
      run: async (name: string, inputs?: Record<string, unknown>): Promise<unknown> => {
        const r = (await ipcRenderer.invoke('sa-app:mac', String(name), inputs ?? {})) as MacAnswer
        if (r.ok) return { ok: true, value: r.json ? JSON.parse(r.text) : r.text }
        return { ok: false, code: r.code, why: r.why }
      }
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
    },
    args: [
      (k: string) => store.get(LS + k) ?? null,
      (k: string, v: string) => put(LS + k, v),
      (k: string) => drop(LS + k),
      () => names(LS)
    ]
  })
}

// A frame it makes gets nothing: the page itself is the app.
if (process.isMainFrame) bridge()
