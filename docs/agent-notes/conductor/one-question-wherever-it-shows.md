# Conductor (experimental, 2.1.3-beta.47): One question wherever it shows

(Since 2026-12-30 an open question is asked in the decision card only, and Main no longer relays it: decisions-one-by-one.md. The ledger below still settles every copy.)

- **One question wherever it shows** (2026-11-30: answering an agent's ask on its card left Main's relayed copy open and clickable; `shared/ask-link.ts` the rules, `main/ask-ledger.ts` the records with no Electron, `main/asks.ts` the wiring and IPC, `lib/ask-views.ts` + `LinkedChoices` / `ChoicesSettled` in Choices.tsx, own `ask-settled.css`). An agent's ask in its chat, on its card and the copy Main relays are ONE question. A copy in Main's chat is linked to the agent's ask first by the hidden reference `"ask": "<N>/<hash of the agent's own question>"` (`askRef` / `withAskRef`: added to the agent's last ask block wherever Main is shown it, i.e. the finish report, the state block's ASKS THE PERSON and conductor_inspect_session; the prompt tells Main to keep `agent` and `ask` as shown), else by the lead `#N` (or `agent`) + alike options (`alikeOptions`: trimmed or lightly reworded labels, "Yes" is not "Yes, merge and deploy") + a similar question (`matchRelayed`; "#132" inside is a PR, not the agent), saved once found (kv `askLedger.links`). A row with no time (newer assistant ids `msg_…` carry no `at`; 2026-12-01 #224 stayed open for exactly this) is still linked: main takes its time from the chat log; `open: true` marks the card's "the agent's open question" request. **Only a pick answers a question** (2026-12-01, WePush #109: the person wrote "will we spam…" and "what are the 27 columns?" after an A/B ask, and the Conductor's copy read "Answered in #109's chat"): one rule, `askThread` in shared/ask-link.ts, read by the ledger (`asksInChat`) AND the card / Needs you (`askEntry` in conductor-tools): an ask closes only when the person's message IS one of its options (`optionPick`, "A, B" for several), a click or "Other…" is recorded through it (`answeredRecord`), the agent asks something new (`superseded`), or the agent says DONE / that the question no longer stands (`resolvesAsk`). Follow-ups, questions back and quoted replies leave it open on every copy (chat, card, Main's copy, phone); "Not now" only hides it. What a copy shows (`askView`): its own record, the agent's record (only if newer than the ask: an identical question asked again is new), else the agent's chat: picked → answered with the pick, closed otherwise → "No longer open", never "Answered" without a pick. Every click goes through `asks:answer`, which claims the question BEFORE any send (no double answer, also two clicks at once); a relayed copy's pick goes straight to the agent (`askFromDot`), never to Main; the card sends with `deliver`; a failed send reopens it. "Not now" is a record (`aside`), Show removes it. Records persist (kv `askLedger`, 2000 max). Main's state block lists answers of the last 2 h ("never call these open"). Phone: `conductor: 6`, `asks.views` / `asks.answer`; `conductor.send` to an agent with an open ask claims it too. Tests: `shared/ask-link.test.ts`, `main/ask-ledger.test.ts`, `e2e/conductor-ask-sync.spec.ts` (card → copy, stale copy refused, restart, copy → agent); real data `e2e/conductor-ask-sync-real.spec.ts` (COVE_PERF_DATA, ASKSYNC_SHOTS, ASKSYNC_PROJECT/TICKET/TEXT/CHOSEN; ASKSYNC_ONLY_COPY=1 + ASKSYNC_LABEL=before|after only pictures the copy, e.g. superagent / 224 / '6 full sections'; ASKSYNC_ANY=1 for relays named by ticket key, ASKSYNC_NTH=last, ASKSYNC_EXPECT=open + ASKSYNC_OPTIONS='A: 23 columns|B: 27 columns' for a question that must still be open, e.g. wepush / 109 with #109's chat cut back to the screenshot's moment).

**An answer counts once, for its exact scope** (2027-01-01). An ask block may carry a `scope` (`ASK_RULE`: the exact commit or version, target
and action), shown as "For: …" on the card, in the chat and in the Dot. With one, the question's identity (`askSig`) is its words, scope, hints and
`next`: change any and it is a new question. Without one nothing changed. The scope counts as risk too (`askRisk`).
**An answer is never given to its agent a second time**: the same question asked after it was answered is the person's again. Handing the old
answer back was built and taken out the same day (two security reviews): no list of words tells a harmless preference from an order ("How many
seats do I add?"), and an agent whose memory was compacted cannot say whether it already acted. Do not build it again from the question's words.
Asked again word for word while still open, it stays one question, waiting since the first time (`askEntry`).
`pendingAsk` must pass a scoped block on whole; a phone that drops the scope is matched by its words, never when two scopes share them (`whole`).
A go that names versions must name every version the brief releases (`releasedVersions`). Tests: `main/asked-again.test.ts` (real store),
`main/ask-ledger.test.ts`.

**Every field of an ask block is text** (2027-01-02: `"scope": {"commit": …}` ended the whole conversation, "could not be drawn"). An agent can
write any JSON there. `textSpec` / `fieldText` (shared/ask-block.ts) make the question, scope, `next`, labels and hints text: a string stays as it
is, anything else is its JSON with sorted keys, so two scopes stay two and key order does not matter. Never parse a block yourself and never drop a
scope that is not text: read it with `parseChoiceSpec`, or pass what a window or a phone sends through `textSpec`. Blocks are stored as written and
read again each time, so old ones are covered. Tests: `shared/ask-block.test.ts`, `main/asked-again.test.ts`; `e2e/ask-odd-fields-real.spec.ts`
(COVE_PERF_DATA, DECISIONS_SHOTS).
A check that looks for words in a question (`askRisk`, `releaseGoPick`, `personOnly`) reads such a field a second time through `jsonWords`, in
addition to the text: in JSON a line break is `\n` stuck to the next word, so "build\ndelete" showed no risk. A new word check does the same.

**What an agent writes beside its question can only make an answer harder** (2027-01-02: with a saved release go "Deploy it to production?" was
answered "Yes" because its scope said "fix the typo"). `releaseGoPick` looks for the small fix in the question alone, and a risk in ANY part
(`goRisk`: release, deploy, store, merge, deletion, login, permission…) keeps the question for the person, also "fix the brace and cut 2.1.5".
With a scope the sentence before the block is kept as `cut`, for the risk checks only (`pendingAsk`). "Asked again" after a self-answer goes by the
words, whatever the scope (`sameWords`). Tests: "a scope never makes an answer easier" in `shared/ask-answer.test.ts`, `main/ask-answerer.test.ts`.

**Release words count on every route** (2027-01-02). `PUT_OUT` in `RISK` (shared/ask-answer.ts) finds the act ("roll it out to everyone", "put the
cards live", "jetzt ausrollen"), not the word: the saved go's `RELEASE_STEP` used everywhere caught 40 of 322 harmless real questions (Live Activity,
where people live), `PUT_OUT` 17, about 5 of them needlessly. Measure on a data copy before adding a word. `jsonWords` also reads JSON inside a
sentence and names like changeTheDNSSettings or cut215. A status call whose next, hint or label is no text is `unread`; `parseStatusCall` reads a
stored call once more (`statusOfRow`), so it must keep the `cut` and `unread` it finds, or a risk at the end of a long hint is lost again.
A field nobody reads (`{"label":"Yes","description":"Deploys it"}`) is not passed on: its name and words go to `cut` in a block and in a call
(`extraWords`). The fields the code knows are listed in `QUESTION_FIELDS` / `OPTION_FIELDS` (`shared/ask-block.ts`): add a new one there.
The checks read `plain` too, and what `plainOf` shortens or drops of it goes to `cut`: it can add a risk, never take one away.
`unread` is also set for a choice without a text label (`{"text":"Deploy it"}`) and for a question with more than `TOO_LONG` (100,000) characters in
all, shown or not: the word checks do not read those at all (some MB held the window up for seconds), and not read is never harmless. Each of them
asks `tooLong` itself, so a question made without the parser counts too. A new word check does the same.
