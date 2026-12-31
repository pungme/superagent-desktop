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

Tests: `lib/code-editor.test.ts` (with `lib/code-setup.ts`, the editor state they check); e2e `file-editor.spec.ts` (updated to the new editor, not yet run).
