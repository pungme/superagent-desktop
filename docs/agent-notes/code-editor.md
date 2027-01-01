# The file viewer's code editor (2026-12-31, "can we have code editor as well with colored stuff")

`components/FileViewer.tsx` owns reading, autosave, the "changed on disk" choice and the header; `CodeView.tsx`
(CodeMirror 6, MIT, a lazy chunk) is View and Edit of every text file, and Source of Markdown. Rendered Markdown,
the page editor (Milkdown), pictures and PDFs are as before. Both places that show a file use FileViewer.

- **Languages** by file name in `lib/code-language.ts`, each loaded on first use; unknown types are plain.
  Colours are tagged `cv-*` classes over the app's `--syn-*` (code-view.css).
- **Big files** (`lib/code-document.ts`: over 1.5 MB, or one line over 10,000 characters) are plain and unwrapped.
  `files:read` reads up to 8 MB for the viewer (the phone still 2 MB).
- **Wrap** is off for code, on for prose, remembered apart (`cove.codeWrap` / `cove.proseWrap`).
- **A change from disk** is applied as the smallest replacement, outside undo: ⌘Z must never put the old file back
  over an agent's. CRLF files are written back as CRLF.
- **Window-wide single keys** (Return renames, Backspace trashes a desk file) must skip the editor, which is
  contenteditable, not a textarea: use `isTypingIn` (lib/typing.ts).
- ⌘[ ⌘] ⌘L stay the app's (filtered from CodeMirror's keymap). ⌘F inside the viewer or file list is the file's find.

## Saving never drops words (2026-12-31, review #851)

- Words not on disk are kept per path (`unsaved` in FileViewer.tsx) across closing and switching; in memory only,
  so quitting the app still loses them. Each path gets its own `FileDocument` (keyed), so a draft cannot be written
  to another file, and nothing is written to a file that was not read.
- Words put back into a viewer leave `unsaved` at once (review C1: a stale copy was written over the file on a later
  open); leaving with them still unsaved stores them again.
- A failed write says "Could not save" (Try Again / Discard Changes) and is not retried until the text changes.
  A file gone or unreadable meanwhile counts as failed; it is not recreated.
- `readTextFile` refuses anything that is not UTF-8. Pasted line ends become the file's own (code-setup.ts).
- Close waits for a running save, then saves again if the text differs.

Tests: `components/FileViewer.test.ts` (the real viewer on a made-up disk, jsdom), `lib/code-editor.test.ts` (with
`lib/code-setup.ts`, the editor state they check); e2e `file-editor.spec.ts` (hidden app, 3 tests).
