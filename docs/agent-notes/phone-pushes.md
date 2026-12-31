# Phone pushes: which project needs you (2026-12-19)

The person, with a lock screen of three "Claude is done · wepush — Tap to see what it did." in a minute: "lets do a smarter push notification like this is pointless. More like which project needs you etc. not just for every reply."

- Rules: `shared/push-digest.ts` (`turnMoment`, `digestPush`). Ledger and timers: `main/companion/push-digest.ts`. Wiring: `companion/index.ts` (`noteTurnEnd` on Stop, `answered` on the person's message, `notePhoneSeen` from session.ts on `device.presence` active).
- A worker under a Conductor never pushes (its Conductor relays). The Conductor pushes when it asks or reports; a chat on its own when it asks, waits on the person, is ready to check, or finishes with a real result (`finishKind`). An answer to what the person typed at the Mac pushes only if it asks. Quiet wake-ups never.
- The Notification hook no longer pushes: both its callers (Antigravity gate, Codex) are followed by `requestApproval`, which pushes with Approve / Deny. Approvals stay their own push (collapse id = approval id).
- One push per project: gathered 6 s, at most one per 45 s, each says everything unseen ("Needs you · 2 questions", questions oldest first, "Also: …"). `thread-id` = workspace id (iOS groups per project and keys the project picture on it), collapse id `project:<ws>` (opaque-hashed in `sealPushFor`, so APNs replaces the project's previous push). The phone puts the project name first (iOS `PushAvatar.title`), so desktop titles are only "Needs you", "Update", "2 updates" or a solo chat's title.
- Encryption untouched: all of it is inside the sealed `PushContent`; titles and bodies are still composed by `companion/push.ts` (`composePush`).
- Real-data replay: `main/companion/push-replay-real.test.ts` (PUSH_REPLAY=<json dump of a data_copy>, PUSH_REPLAY_OUT). 2026-12-19 day: 1260 turn ends, old rule 1129 pushes, new 328 (before the open-phone filter, which the replay cannot see).

## The agent decides (2026-12-20)

The person: "Did u do the send notification only when needs u or significant? Like agent should decide what or when to send". The first cut still pushed every Conductor reply. Now `turnMoment` pushes only:
- an actionable question (ask block / needs_you, NEEDS YOU, READY TO CHECK), from the Conductor or a chat on its own;
- the agent's own `notify_person` call of that turn (`main/push-intent.ts`: kept per chat, taken at Stop, dropped on the next user message; the same words from the same chat within 6 h are refused). The text is the push. Workers and routines do not get the tool. The Conductor's prompt rule "Phone pushes" (shared/conductor.ts) says when.
Nothing else: answers, progress, routing receipts, quiet checks. The digest also never re-pushes the same question in the same words within 6 h (`said` in push-digest.ts), even across the person's messages.
Replay 2026-12-20 (data_copy, last 24 h): 1166 turn ends, old rule 987 pushes, 153 now, all questions (no agent had the tool yet).

Review fixes (2026-12-20): READY TO CHECK pushes only when what is left is a person-only step (`personOnlyAction`: a real device, a sign-in or credentials, a payment, an approval, a release / merge / deploy go); "your check", screens, a PR review stay with the Conductor. The repeat check counts only notices a phone actually got: `markDelivered` is called from the digest's send (which now hands over the moments it carries for the first time and returns whether a phone got it); a dropped or undelivered notice never blocks the same news later.

Second review (2026-12-20): the digest advances its ledger (pushed, `said`, lastSig, lastAt) only when `send` returns true (a phone got it); a failed send leaves its moments fresh, so the same notice or question goes out with the next push. `digestSender` (push-digest.ts) is index.ts's send: it marks notices delivered only on success. `personOnlyAction` needs concrete phrasing aimed at the person (PERSON_ACTIONS) and is false when negated; topic words ("card", "approval", "sign-in screen") are not enough. End-to-end test: `companion/push-delivery.test.ts`.

## Options as buttons on the push (2026-12-21)

The person: "also can the option be right away in the push notification?" A push that carries exactly one question with 2-4 single-choice options (`pushAskOf`: not multiple, labels ≤ 60 chars, payload ≤ 1400 bytes) seals `ask {question, options, at}` into `PushContent` (category `ASK`; nothing new in the clear). `at` = the chat-log time of the reply that asked.
- iOS: the notification extension turns it into a category of its own (`Shared/AskActions.swift`, id `ASK.<fnv1a(question+labels)>`), one button per option in the agent's order, Face ID required (`.authenticationRequired`); "Other…"-style options open the app. More than four (never sent by the Mac) = three + "Open options". iOS shows the buttons when the notification is pressed and held, or a banner pulled down; not on the banner itself.
- Categories: the app and the extension both register `NotificationCategory.fixed` (Allow / Deny, Done) + the last 12 questions kept in the app group (`push.recentAsks`), built the same way; neither reads the other's set and writes it back (that dropped a question's buttons when the app launched as a push arrived).
- A tap answers in the background: `asks.answer` with `deliver: true` through the Mac that sent the push only (`machineId`). The Mac refuses (`gone`) when the person wrote in that chat after `at` (`personWroteAfter`) or the ledger already claimed the question (second tap, other phone, answered at the Mac); the phone then shows "Already answered", or "Couldn't reach your Mac" when it could not connect. Nothing is sent in either case.
- Tests: desktop `push-digest.test.ts`, `push.test.ts` (sealed ask round trip, size), `ask-ledger.test.ts` (deliver once); iOS `AskActionsTests` (sealed vector from `sealPush`, buttons, limits, category set, launch keeps a question). Simulator shots: superagent-ios `.superagent/push-ask/`.

Keys and logins (2026-12-27): the push says "asks to use a key / to sign in … Open to read it and answer." only to a phone that has given its signing key (`answersSecurely`); others keep "answer on your Mac". No Allow button on the push: the whole command does not fit there.

A worker's question (2026-12-30): the Conductor no longer repeats an agent's ask block (it stands in the decision card), so `turnMoment` lets a worker's own question with choices push, with the agent's title in front and its buttons; its reports, READY TO CHECK and prose NEEDS YOU stay with the Conductor. The same words waiting from two chats are one line (`note` in push-digest.ts), and a worker whose next turn ends without a question clears its line.
