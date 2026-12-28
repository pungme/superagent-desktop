# Conductor (experimental, 2.1.3-beta.47): Verifies work

- **Verifies work** (`shared/conductor-review.ts` the rules, `conductor_review` tool + `startReview` / `handleReviewTurn` / `considerCombined` in conductor-tools). Main starts an independent REVIEWER: its own worktree (new branch `review-…` cut from the author's branch, or from current origin/main for `target:'main'`), a brief Main writes (the person's words, the author's claims, criteria, how to verify) wrapped in the standing rules (`reviewerBrief`: typecheck/tests, build the real production app, LOOK at screens with screenshots, light AND dark for UI, read risky diff, check conflicts with recent pushes; never edits the author's code; ends `VERDICT: pass | pass with notes | fail`, SUMMARY, FINDINGS). It is a normal session row (`chats.conductorReviewOf` = author chat id or 'main'). Automatic, no asking: before a landing proposal (`considerLanding` sends Main a `[Superagent]` "call conductor_review" once per state of the work; `landingAdvice` refuses to propose while a review is needed, running, failed or unclear, and puts the verdict in the proposal after a pass), after 2+ agents touched the same files or a shared stylesheet/schema (`combinedDecision`, `considerCombined`, a check of main), and UI changes get light+dark screenshots. Trivial changes (copy, comments, tests only) are skipped and the proposal says so. Caps (`MAX_REVIEWS` 2): one review, one re-review after fixes, never a reviewer of a reviewer. Verdict routing (`verdictMessage`): pass → Main continues; fail → findings to the author (same topic), then one re-review, or a fixer agent if the author is gone; never lands on a fail. State is `chats.conductorReview` (JSON `ReviewInfo`; for a check of main it sits on the reviewer's own row), shown as `ReviewChip` (reviewing / verified / needs fixes; its CSS is `review-chip.css`) on the row and in the receipt, carried as optional `ConductorSession.review` and `reviewing` / `needsFixes` on the overview (companion `conductor: 3`; older phones ignore them). A pending review is a promise (written by the tool, closed when the verdict is delivered). Tests: `shared/conductor-review.test.ts`, `e2e/conductor-review.spec.ts` (stand-in claude returning fail then pass).
- **Quick review, only when asked** (2026-12-23, "If user ask to do it quicker we can switch to quick review?"; a user's
  four-eyes review took 15 min here, 3 in a terminal; numbers in `.superagent/slow-answers/REPORT.md`). The full review stays
  the default. `shared/quick-review.ts` `asksQuickReview` reads the person's own words, never the model's guess: the review must
  be named ("quick review", "the review is too slow"); a bare "quicker please" counts only while a review agent runs, and "make
  the page load faster" never does. Main then gets `quickReviewNote` in that message and reads the diff itself (no tests, no
  agent). For a running one, `conductor_quick_review` stops the agent (`stopFromDot`) and sends `QUICK_SWITCH_TEXT`, once per
  10 min. It refuses a `conductor_review` reviewer (`reviewOf`: the check before landing always runs in full), writes no review
  state, and the switched agent never ends on a plain pass. A spawn with role reviewer tells Main to mention "quick" once
  (`FULL_REVIEW_HINT`; the role is kept in kv `conductor.reviewRole:`). Tests: `shared/quick-review.test.ts`,
  `main/quick-review-tool.test.ts`. Measured on a small branch, 8 runs each: quick 33 to 44 s,
  full 6.5 to 22 min, switched while running 95 s after the request. Both found all 4 real planted bugs; quick mostly missed the
  speed limits and side effects that full runs measured (`.superagent/slow-answers/QUICK.md`).
- **A failed review is followed up without the person** (2026-12-28, "so many agent said needs fixes can u check it all
  please", "i have to say this all the time can we not"). On the real data 24 open cards said "needs fixes"; all authors had
  the findings and had answered, nobody was ever asked to look, and for 21 the reviewer's chat (with the findings) was already
  deleted, so `conductor_check_review` said "not a review of this project". Now: a fail's report is kept in kv
  `conductor.reviewReport:<reviewer>`; `failedReviewRef` / `reviewRecord` (conductor-tools) find a deleted review through its
  author's card (its `summary`, unless cut at 3,000 characters), and `reviewedCommit` reads the reviewed commit from the
  author's reflog at the review's start (never when the Conductor named a later commit). `followCards` lists cards with news
  (the author answered with commits, it landed, a new commit after a check that left something open), `createReviewFollower`
  (main/review-followup.ts, rules and words in shared/review-followup.ts) tells Main once per state, one message per project,
  at most every 10 minutes, not while the Mac is loaded; kv `conductor.reviewTold:<author>` survives a restart. Findings that
  cannot be checked one by one get ONE review past the cap (`oneMore`). The chip says "being fixed" / "checking fixes"
  (`ReviewInfo.phase`, sent only; `state` stays `needs-fixes`, so landing and older phones read it as before) and falls back to
  "needs fixes" after a day without a recorded check. Nothing here clears a card: only `addChecks` or a new verdict does.
  An author whose folder was cleaned away is cleared once work and fixes are on main (`authorHead` = 'gone'). Tests:
  `main/review-followup.test.ts`, `shared/review-followup.test.ts`; real data `e2e/review-followup-real.spec.ts`.
  After review #708 (same day): checks are tied to the reviewer's LAST failed verdict, the newer of its chat and the kept report
  (`lastFailure`), so a later blocker is never covered, also once that chat is deleted. A checked fix that main took back
  becomes an `open` check by "Superagent" (`undoneOnMain`: the quoted line is gone and what the fix replaced is back; later work
  that wrote something else there is not that). An answer in words counts once (`answeredAt`, `ReviewTold.answer`). A failed
  review whose author was deleted is a card of its own (kind `orphan`) and nothing automatic closes it (`orphanedFail`).
  Reviews past the cap: one at a time per project, `EXTRA_PER_DAY` 6 (kv `conductor.extraReviews:<ws>`), every reviewer goes
  through the spawn queue when the Mac is busy, one checking agent per message (`FollowBatch.checker`). The message never goes
  while Main works or the person types (`mayGo`, asked again at delivery), and it stays pending in kv
  `conductor.followBatch:<ws>` until Main's turn on it ends well; a failed or cut turn makes its cards untold.
  Second round: a failed check of main stays open whatever its age (`mainFail`) until its findings are recorded as gone from
  main or a review with its `rereview_of` gave a verdict. The extra review under way sits in its own kv
  `conductor.extraRunning:<ws>`, apart from the daily count, until its verdict; deleted, closed or 48 h without a sign of life
  (`EXTRA_SILENT_MS`) it frees the way and the author's card says "needs fixes" again. An expired "being fixed" is kept too
  (`conductor.fixingOver:<author>`).
- **Ignored files never hold a label red** (2026-12-28, "you should be able to update the label now. if its actually done"). Eight opencrew cards stayed "needs fixes" with every finding settled and nothing of their own: the label's check used the close guard's `ownWork`, which counts ignored files that differ from the project's checkout (build output, `.env.local`, a data cache). It now asks `uncommittedWork` (close-guard-core.ts): tracked edits and new files only, by name. `ownWork` and closing are unchanged. `standing` takes `tell`, and `stillRed` puts the one real reason (file, commit, finding) in the tool's answer, also when it is called with `review` alone. Real data: `e2e/review-followup-real.spec.ts` with FOLLOW_LABELS_OF=opencrew (stand-ins for the ignored files, by name), then FOLLOW_EDIT / FOLLOW_NEW / FOLLOW_COMMIT for the must-stay-red cards.
- **A failed review without findings can be settled too** (#517: "FINDINGS: none"). `reviewRecord` gives it one entry of ours (`whole`, `wholeFinding`), answered by ONE check of the whole work: `not_a_problem`, a revision that holds all of the reviewed work, a quote from one of its files (`ReviewInfo.signature` names them) and at least 200 characters on what was run. Refused: the author, whoever changed any of those files, another commit, a review with readable or unreadable findings. The verdict and the report are kept. Its follow-up is still the extra re-review first, the whole check once that is used up. A number no card waits for (#361) is answered with the review each red card really has (#343 has #376).
