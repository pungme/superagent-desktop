# The prompt library (2026-12-25, "We should have prompt library feature")

Prompts kept to use again in every project. Not Save for later (`saved-prompts.ts`: one chat's draft, gone once used).

- **Open**: ⌘P (menu Chat → Prompt Library…, `menu:prompts`), the books button in the message box, ⌘K. One panel,
  `components/PromptLibrary.tsx` (`PromptLibraryHost`, once in App), on ⌘K's `.cmdk-*` look. ↩ inserts, ⌘E edits, ⌘S saves
  what is in the box. A sent message's hover button opens the save form (`openPromptLibrary({ save })`).
- **Store**: main owns it, `main/prompt-library.ts`, one kv row per prompt (`promptLibrary.item:<id>`, in `kv-owned.ts` so the
  localStorage mirror never writes it). Rules, search, names, blanks and our examples: `shared/prompt-library.ts`. Examples go in
  once (`promptLibrary.seeded`); editing one makes it the person's own. `promptLibraryBus` is where the phone link can listen.
- **Insert** (`lib/prompt-insert.ts`): never sends, never replaces; at the caret (after a selection) as its own paragraph,
  with the browser's `insertText` so ⌘Z takes it out (past 30,000 characters the value is set at once and ⌘Z does not). It works
  on the textarea from outside EasyChat, so typing costs nothing extra. No message box on screen: copied, with a toast.
- **Blanks** `[subject]`: Tab / ⇧Tab walk the ones that came with the prompt, found again in the text each time (no
  offsets kept), by a listener that exists only until they are filled or the box is empty.
- Tests: `shared/prompt-library.test.ts`, `main/prompt-library.test.ts`, `e2e/prompt-library.spec.ts` (whole flow and a
  restart), real data `e2e/prompt-library-real.spec.ts` (COVE_PERF_DATA, PLIB_SHOTS, PLIB_PROJECT).
- Not built: phone and iPad, agent tools for it, the floating chat of Browser first.
