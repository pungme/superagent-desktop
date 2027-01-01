/**
 * The editor's state: what CodeView shows, without the DOM parts, so it can be tested on its own.
 */
import {
  EditorState,
  Text,
  Transaction,
  type Extension,
  type TransactionSpec
} from '@codemirror/state'
import { indentUnit } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { changeBetween, indentOf, lineBreakOf } from './code-document'

export function textSettings(text: string, fallbackIndent: string): Extension {
  return [
    EditorState.lineSeparator.of(lineBreakOf(text)),
    // Pasted or dropped text takes the file's own line ends.
    EditorView.clipboardInputFilter.of((given, state) =>
      given.replace(/\r\n?|\n/g, state.lineBreak)
    ),
    indentUnit.of(indentOf(text, fallbackIndent)),
    EditorState.tabSize.of(4)
  ]
}

/**
 * The file changed under the editor (an agent wrote it): replace only what differs, so the caret
 * and scroll stay put, and keep it out of undo: ⌘Z must never put the old file back over the
 * agent's. Null when the line endings changed too (start over then).
 */
export function outsideChange(state: EditorState, text: string): TransactionSpec | null {
  if (lineBreakOf(text) !== state.lineBreak) return null
  const next = text.split(state.lineBreak).join('\n')
  const { from, to, insert } = changeBetween(state.doc.toString(), next)
  return {
    changes: { from, to, insert: Text.of(insert.split('\n')) },
    annotations: Transaction.addToHistory.of(false)
  }
}
