import { useCallback, useRef } from 'react'

/**
 * ↑ / ↓ in a message box walks through what the person sent before, like a terminal. The rules are
 * pure (`stepHistory`) so they can be tested without a window; `useInputHistory` wires them to a
 * textarea and keeps the list per chat across restarts.
 *
 * ↑ recalls when the box is empty or the caret is at its very start (so editing a draft still
 * moves the caret). While walking (nothing typed since), ↑ / ↓ step back and forward at once,
 * however long or many-lined the recalled message is, as long as the caret is where the recall
 * left it; once the person moved it (a click, ← / →), ↑ steps from the first line and ↓ from the
 * last, so the caret can move between lines first. The step past the newest message puts back the
 * draft that was being typed. Esc puts it back at once.
 */

export interface HistState {
  /** Position in the list while browsing; null when not. */
  idx: number | null
  /** What was in the box when browsing began. */
  draft: string
  /** Where the recall left the caret; while it is still there, ↑ / ↓ step at once. */
  caret?: number
}

export const IDLE: HistState = { idx: null, draft: '' }

export interface HistStep {
  text: string
  state: HistState
  /** Where the caret goes: ↑ leaves it at the start so the next ↑ continues, ↓ at the end. */
  caret: 'start' | 'end'
}

export function stepHistory(
  list: readonly string[],
  st: HistState,
  key: 'up' | 'down' | 'esc',
  value: string,
  selStart: number,
  selEnd: number,
  /** ⌃P / ⌃N: the terminal's keys, taken wherever the caret is while the box is empty or browsing. */
  explicit = false
): HistStep | null {
  const browsing = st.idx !== null
  const untouched = browsing && selStart === selEnd && selStart === st.caret
  if (key === 'esc') return browsing ? { text: st.draft, state: IDLE, caret: 'end' } : null
  if (key === 'up') {
    if (list.length === 0) return null
    const firstLine = browsing && selStart === selEnd && !value.slice(0, selStart).includes('\n')
    if (!(
      value === '' ||
      (selStart === 0 && selEnd === 0) ||
      untouched ||
      firstLine ||
      (explicit && browsing)
    ))
      return null
    if (st.idx === 0) return null // already at the oldest: nothing more to recall
    const idx = st.idx === null ? list.length - 1 : st.idx - 1
    return {
      text: list[idx],
      state: { idx, draft: browsing ? st.draft : value, caret: 0 },
      caret: 'start'
    }
  }
  if (!browsing) return null
  const lastLine = selStart === selEnd && !value.slice(selEnd).includes('\n')
  if (!explicit && !untouched && !lastLine) return null
  const next = (st.idx as number) + 1
  if (next >= list.length) return { text: st.draft, state: IDLE, caret: 'end' }
  return {
    text: list[next],
    state: { idx: next, draft: st.draft, caret: list[next].length },
    caret: 'end'
  }
}

/** The list the keys walk: what was saved for this chat, then the person's own messages from the transcript. */
export function mergeHistory(saved: readonly string[], transcript: readonly string[]): string[] {
  const inTranscript = new Set(transcript)
  const older = saved.filter((t) => !inTranscript.has(t))
  const all = [...older, ...transcript]
  return all.filter((t, i) => t.trim() && t !== all[i - 1])
}

const MAX_ENTRIES = 100
const MAX_CHARS = 8000
const KEY = (id: string): string => `cove.inputHistory.v1.${id}`

export function loadSaved(id: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(id)) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function pushSaved(id: string, text: string): void {
  const t = text.trim().slice(0, MAX_CHARS)
  if (!t) return
  try {
    const l = loadSaved(id)
    if (l[l.length - 1] === t) return
    localStorage.setItem(KEY(id), JSON.stringify([...l, t].slice(-MAX_ENTRIES)))
  } catch {
    /* storage full or unavailable: history is a convenience */
  }
}

type KeyEvt = {
  key: string
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  preventDefault: () => void
  stopPropagation: () => void
  currentTarget: { value: string; selectionStart: number; selectionEnd: number }
}

/**
 * `id` keys the saved list (a chat id). `transcript()` returns the person's own earlier messages,
 * oldest first, with notices and Conductor-sent ones already left out.
 */
export function useInputHistory(
  id: string,
  transcript: () => string[]
): {
  /** Call from onKeyDown; true when the key was taken (the caller returns). */
  onKey: (e: KeyEvt, apply: (text: string, caret: 'start' | 'end') => void) => boolean
  /** A message was sent. */
  record: (text: string) => void
  /** The person typed: stop browsing, the box now holds their own text. */
  edited: () => void
} {
  const st = useRef<HistState>(IDLE)
  const list = useRef<string[]>([])
  const transcriptRef = useRef(transcript)
  transcriptRef.current = transcript
  const idRef = useRef(id)
  if (idRef.current !== id) {
    idRef.current = id
    st.current = IDLE
  }

  const onKey = useCallback(
    (e: KeyEvt, apply: (text: string, caret: 'start' | 'end') => void): boolean => {
      if (e.shiftKey || e.altKey || e.metaKey) return false
      const k = e.key.toLowerCase()
      // ⌃P / ⌃N reach history even where plain ↑/↓ belong to something else (the Conductor's agent list).
      const explicit = e.ctrlKey
      if (explicit && k !== 'p' && k !== 'n') return false
      const key = explicit
        ? k === 'p'
          ? 'up'
          : 'down'
        : e.key === 'ArrowUp'
          ? 'up'
          : e.key === 'ArrowDown'
            ? 'down'
            : e.key === 'Escape'
              ? 'esc'
              : null
      if (!key) return false
      if (st.current.idx === null && key === 'up') {
        list.current = mergeHistory(loadSaved(idRef.current), transcriptRef.current())
      }
      const t = e.currentTarget
      const step = stepHistory(
        list.current,
        st.current,
        key,
        t.value,
        t.selectionStart,
        t.selectionEnd,
        explicit
      )
      if (!step) return false
      e.preventDefault()
      e.stopPropagation()
      st.current = step.state
      apply(step.text, step.caret)
      return true
    },
    []
  )

  return {
    onKey,
    record: useCallback((text: string) => {
      pushSaved(idRef.current, text)
      st.current = IDLE
    }, []),
    edited: useCallback(() => {
      st.current = IDLE
    }, [])
  }
}
