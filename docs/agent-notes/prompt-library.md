# The prompt library (2026-12-25, "We should have prompt library feature")

Prompts kept to use again in every project. Not Save for later (`saved-prompts.ts`: one chat's draft, gone once used).

- **Open**: ⌘P (Ctrl+Shift+P on Windows / Linux, where Ctrl+P is "earlier message"; `LIBRARY_KEYS`; menu Chat → Prompt Library…, `menu:prompts`), the books button in the message box, ⌘K. One panel,
  `components/PromptLibrary.tsx` (`PromptLibraryHost`, once in App), on ⌘K's `.cmdk-*` look. ↩ inserts, ⌘E edits, ⌘S saves
  what is in the box. A sent message's hover button opens the save form (`openPromptLibrary({ save })`).
- **Store**: main owns it, `main/prompt-library.ts`, one kv row per prompt (`promptLibrary.item:<id>`, in `kv-owned.ts` so the
  localStorage mirror never writes it). Rules, search, names, blanks and our examples: `shared/prompt-library.ts`. Examples go in
  once (`promptLibrary.seeded`); editing one makes it the person's own. `promptLibraryBus` is where the phone link can listen.
- **Insert** (`lib/prompt-insert.ts`): never sends, never replaces; at the caret (after a selection) as its own paragraph,
  with the browser's `insertText` so ⌘Z takes it out (past 30,000 characters the value is set at once and ⌘Z does not). It works
  on the textarea from outside EasyChat, so typing costs nothing extra. No message box on screen: copied, with a toast.
- **Which box** (review 2026-12-25): the SELECTED chat's, never the one that last had the cursor. EasyChat marks its root
  `data-selected` from `focused`; `currentBox()` reads that, for insert and for "Save what is in the message box". Settled when
  the library opens. ⌘K and the library (`.cmdk-backdrop`) do not take the selection from an agent opened beside Main
  (WorkspaceView). A box that is starting or dictating (`data-dictating`) is waited for 15 s, then "is busy · Try again", the
  clipboard untouched. Browser first (`data-floating`): the floating chat has one line, so the chat goes back beside the page
  and the words typed in that line come along (`float:take`), before the prompt. "Try again" is for the chat it was meant for.
- **Never insert from inside React's own work** (key handler, effect): `insertPrompt` starts with `await null`. A prompt of
  several lines is several input events; React put the old text back between them and ⌘Z had nothing left to undo (2026-12-25).
  After two frames the blank is selected again, unless the person did anything in the box meanwhile.
- **Nothing written is lost**: opening the library again over a form with unsaved words keeps it and asks (`holdRef`); Discard
  then opens what was asked for. Deletes are a list of their own in the host (`gone`), apart from the other message: the toast
  offers the last one, then the one before; the foot keeps "Undo delete" (⌘Z) until the app quits.
- **Blanks** `[subject]`: Tab / ⇧Tab walk the ones that came with the prompt, found again in the text each time (no
  offsets kept), by a listener that exists only until they are filled or the box is empty. `isCode` leaves out code blocks,
  `inline code`, lists of names, declarations, log lines and levels, config sections, [[wiki]] links; [name], [name, email], [page]: and [COMPANY NAME] stay. Each line is
  looked at once (`codeLine`, its first 400 characters), so 200,000 characters on one line cost milliseconds.
- Tests: `shared/prompt-library.test.ts`, `main/prompt-library.test.ts`, `e2e/prompt-library.spec.ts` (whole flow and a
  restart), `e2e/prompt-library-target.spec.ts` (split view, opened agent, reopened form, undo, busy box, Browser first), real data `e2e/prompt-library-real.spec.ts` (COVE_PERF_DATA, PLIB_SHOTS, PLIB_PROJECT).
- **The phone link** (`companion/library-rpc.ts`, `promptLibrary: 1` in the welcome; methods in `WireMachine.promptLibrary`):
  a phone names a prompt by id only, so it reaches no other row. Its list carries the first 4,000 characters of each, 300 kB
  in all and 1,000 prompts; `prompts.get` has the whole. An edit says which version it started from (`base`): a newer one
  here is handed back as `conflict`, never overwritten. Undo brings back what this Mac kept in memory, so a restart ends it.
  A change is told as `{t:'prompts', rev}`, only to phones whose hello caps include `prompts`. Answers carry no `rev` for a
  phone to adopt: another change may be inside it. Tests: `companion/library-rpc.test.ts`, `companion/e2e.test.ts`.
- Not built: agent tools for it.
