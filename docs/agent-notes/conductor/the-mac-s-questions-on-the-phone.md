# The Mac's own questions on the phone (2026-12-27)

Close for an agent that holds work, one agent's Delete (Merge / Keep branch / Discard), the clean-up agent's three questions and
"Clean up old agents?" are answered on an iPhone or iPad too. Mac at `machine.conductor` 17, hello cap `mac-asks`.

- `shared/mac-asks.ts` writes the words and buttons (the same as the Mac's cards); the phone draws what it is sent and knows no rule.
- `main/companion/mac-asks.ts`: an answer is for one id, and an id is one wording. Used up by its first answer. A question a phone
  started (`macAsk.open`: close, delete) is that phone's alone and runs out after 10 minutes; the clean-up ones are on every phone
  (`macAsks` frame) and gone when answered anywhere. The Mac is read again before each answer: a card that changed takes none.
- `main/companion/mac-asks-live.ts`: closing and deleting look at the work again (`main/work-mark.ts`: commits, changed files, their
  times). Other work than was asked about: nothing is done and the question comes back as it reads now. Looking again is
  `lookOne` (`conductor-bulk-flow.ts`), never `deleteOne`: that one deletes at once when nothing would be lost. Work that landed on
  main meanwhile, or that git could not read (`WorkUnread`), counts as changed. A merge that fails
  leaves Keep branch and Discard, as on the Mac.
- "Clean up now" for old agents runs over the agents of that question only (`answerFirstRun(…, shown)`), on the Mac's card too.
- Only over a paired phone's own connection after its hello; the share sheet's link is refused (`companion/session.ts`).
- Face ID, Touch ID or the passcode before what loses something or lands on main (`proof`). It is the phone's word, not signed as
  keys are; without a passcode the phone sends nothing.
- An older app hears no `macAsks` and its Close stays refused for an agent that holds work; an older Mac gets the old Close.
- Only on the Mac: starting "Delete all closed" and the dry run behind "Clean up now…" in Settings.
- Tests: `companion/mac-asks.test.ts`, `work-mark.test.ts`, `companion/e2e.test.ts`, the real app in `e2e/mac-asks-phone.spec.ts`; iOS `MacAskTests`, `MacAskUITests`.
