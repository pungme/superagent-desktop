import { useEffect, useState } from 'react'
import type { LibraryPrompt } from '../../../shared/prompt-library'
import { insertPrompt, type Inserted } from './prompt-insert'
import { isMac } from './platform'

/**
 * The window's side of the prompt library (shared/prompt-library.ts; main keeps it). The panel
 * (components/PromptLibrary.tsx) is mounted once in App; anything opens it with
 * `openPromptLibrary` and puts a prompt in the message box with `insertFromLibrary`.
 */

/** Ctrl+P is "earlier message" in the message box, so where ⌘ is Ctrl the library has ⇧ too. */
export const LIBRARY_KEYS = isMac ? '⌘P' : '⌘⇧P'

export const OPEN_LIBRARY = 'cove:prompt-library'
export const INSERT_RESULT = 'cove:prompt-inserted'

export interface OpenLibrary {
  /** Start on the form that saves this text; 'box' is what is in the message box now. */
  save?: string
  /** The message box it was opened from; else the selected chat's. */
  box?: HTMLTextAreaElement
}

export function openPromptLibrary(how: OpenLibrary = {}): void {
  window.dispatchEvent(new CustomEvent<OpenLibrary>(OPEN_LIBRARY, { detail: how }))
}

export interface InsertResult {
  prompt: LibraryPrompt
  /** 'none': no message box was on screen to take it, so it is on the clipboard. */
  how: Inserted
  /** The chat it was for. */
  chat?: string
}

/** Puts a prompt in a message box, the selected chat's unless one is given. Never sends, never replaces what is typed. */
export function insertFromLibrary(
  prompt: LibraryPrompt,
  into: HTMLTextAreaElement | string | null = null
): void {
  window.dispatchEvent(new CustomEvent('cove:prompt-inserting'))
  void insertPrompt(prompt.text, into).then(({ how, chat }) => {
    if (how === 'none') window.cove.clipboardWrite(prompt.text)
    if (how !== 'busy' && how !== 'away') window.cove.promptLibraryUsed(prompt.id)
    window.dispatchEvent(
      new CustomEvent<InsertResult>(INSERT_RESULT, {
        detail: { prompt, how, chat }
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
