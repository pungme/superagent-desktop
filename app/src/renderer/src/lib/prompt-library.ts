import { useEffect, useState } from 'react'
import type { LibraryPrompt } from '../../../shared/prompt-library'
import { insertPrompt } from './prompt-insert'

/**
 * The window's side of the prompt library (shared/prompt-library.ts; main keeps it). The panel
 * (components/PromptLibrary.tsx) is mounted once in App; anything opens it with
 * `openPromptLibrary` and puts a prompt in the message box with `insertFromLibrary`.
 */

export const OPEN_LIBRARY = 'cove:prompt-library'
export const INSERT_RESULT = 'cove:prompt-inserted'

export interface OpenLibrary {
  /** Start on the form that saves this text; 'box' is what is in the message box now. */
  save?: string
}

export function openPromptLibrary(how: OpenLibrary = {}): void {
  window.dispatchEvent(new CustomEvent<OpenLibrary>(OPEN_LIBRARY, { detail: how }))
}

export interface InsertResult {
  prompt: LibraryPrompt
  /** Where it went; 'copied' when no message box was on screen to take it. */
  how: 'box' | 'copied'
}

/** Puts a prompt in the message box on screen. Never sends, never replaces what is typed. */
export function insertFromLibrary(prompt: LibraryPrompt): void {
  window.dispatchEvent(new CustomEvent('cove:prompt-inserting'))
  void insertPrompt(prompt.text).then((done) => {
    if (!done) window.cove.clipboardWrite(prompt.text)
    window.cove.promptLibraryUsed(prompt.id)
    window.dispatchEvent(
      new CustomEvent<InsertResult>(INSERT_RESULT, {
        detail: { prompt, how: done ? 'box' : 'copied' }
      })
    )
  })
}

/** The list, read when first wanted and kept current while it is. */
export function useLibrary(wanted: boolean): LibraryPrompt[] {
  const [list, setList] = useState<LibraryPrompt[]>([])
  useEffect(() => {
    if (!wanted) return
    let alive = true
    void window.cove
      .promptLibraryList()
      .then((l) => alive && setList(l))
      .catch(() => undefined)
    const off = window.cove.onPromptLibraryChanged((l) => setList(l))
    return () => {
      alive = false
      off()
    }
  }, [wanted])
  return list
}
