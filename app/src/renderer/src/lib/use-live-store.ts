import { useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../state'

type State = ReturnType<typeof useStore.getState>

/**
 * `useStore(selector)` that holds still while `live` is false. A project's view that is mounted
 * but hidden (every project you have opened stays mounted, so its agents keep running) used to
 * re-render on every step of every agent anywhere: with a few Conductors mounted and agents
 * streaming, the hidden trees did three times the work of the one on screen (about 290,000
 * component renders in 10 s on the real stores) and a click waited behind them. A frozen view
 * keeps the last value it drew; the moment it is shown again the selector reads the store, so it
 * catches up in the frame it appears in.
 */
export function useLiveStore<T>(selector: (s: State) => T, live: boolean): T {
  const last = useRef<{ v: T } | null>(null)
  return useStore((s) => {
    if (live || last.current === null) last.current = { v: selector(s) }
    return last.current.v
  })
}

/** The same, for a selector that builds a new object each time: it re-renders only when an entry changed. */
export function useLiveStoreShallow<T extends object>(selector: (s: State) => T, live: boolean): T {
  const last = useRef<{ v: T } | null>(null)
  return useStore(
    useShallow((s) => {
      if (live || last.current === null) last.current = { v: selector(s) }
      return last.current.v
    })
  )
}

/** The entries of a per-chat record (busy, to-dos) for the given chats. */
export function pickOf<V>(record: Record<string, V>, ids: readonly string[]): Record<string, V> {
  const out: Record<string, V> = {}
  for (const id of ids) if (id in record) out[id] = record[id]
  return out
}

/** The ids of the chats that keep a project's view mounted because they are busy (a stable string). */
export function busyKey(s: State): string {
  let k = ''
  for (const id in s.busy) {
    const b = s.busy[id]
    if (b.generating || b.turnActive || (b.background ?? 0) > 0) k += id + ','
  }
  return k
}
