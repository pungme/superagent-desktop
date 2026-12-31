# Inbox, the ready app Superagent draws itself (2026-12-30)

To people it is an agent on the Agents page (words: `user-apps.md`); what reads for it is named, Claude or Codex, never "your agent".

One press reads the new mail, shows who needs an answer, one card at a time, each with a finished draft.

**It does not use the shared start.** In the catalog it is `self: true` (`runsItself`): no job ever goes to its chat's agent,
which has every tool that chat has. A mail is a stranger's text, so what reads it is started without any. Do not "simplify" it back:
never move the reading into a chat, never give the app's chat the mails, never let a tool, a page or the phone reach `inbox:*`.

- **Fetch**: `main/inbox/mail-script.ts`, fixed JXA, only reading, through `mailForInbox` (mail.ts) and its connection gate.
- **Reader**: `main/inbox/agent.ts`. Claude or Codex, one mail per question, started without tools, MCP servers, settings or
  files, in an empty folder. Claude is ended when its start names a tool or it uses one; Codex when it tries one (a quick read-only
  command can have run by then: 0.155.1 keeps `unified_exec` on). Such an answer is thrown away, but **the command has run**: say so wherever the reader's
  limits are described. Antigravity is never used.
- **Rules**: `shared/inbox-read.ts`, pure. What the reader says is checked here: form, proof, links, secrets, bills. The answer
  goes to the sender. Every other Reply-To, same domain or not, is said (`replyNote`: card and send question); only the person's
  press (`answerThere`) sends it there. `joined` folds a card only when nothing is hidden by it and keeps it whole in `also`.
  **Automatic mail goes to the reader too**: words cannot tell a harmless notice from a failed payment (31 December review). Only a
  bare sign-in code skips it (`isLoginCode`: every sentence must be a known one, a name in it only the sender's domain or the person's). A mail that
  the reader did not see whole, from anybody, is a card (`seenWhole`: over 20,000 characters without its links, or `cut` by the Mail
  script). "Nothing" without a word on `owed` is no answer. Do not add words instead; `alarmOf` is only a
  net under the reader and says who is read first. "Paid" cancels a bill only with the reader's `owed: false`. A learned sign-off comes from `ownPart` alone, with the account's own name.
- **Work**: `main/inbox/engine.ts` (a round: 60 mails of people, then 60 automatic ones; what is left is said, in the morning summary too: `notRead`; Stop, carry on, learning, look-up in chosen projects with `lookup.ts`).
- **Shared by window and main**: `shared/inbox.ts`: the cards, the calls, and every sentence both say (`headline`, `notRead`, `replyNote`,
  `unprovenNote`: also when the sender's address has letters that may only look like plain ones).
- **Deleted**: `closeInbox` before the folder moves: reading, rewrite and look-up stop, an open send question closes, nothing is saved or
  sent any more. The engine stays until the move is over; when it fails, `reopen` goes on with everything it had. `delete.test.ts`
  does it through the real `deleteUserApp` in every busy state: add a state there when Inbox can be busy in a new way.
- **Computer use**: all of Inbox's view is `data-agent-off`: an agent working Superagent's window cannot press, fill or list anything in
  it. A screenshot it was allowed to take still shows what is on the screen.
- **Kept**: `apps/<id>/inbox/cards.sealed`, sealed with the logins' cipher (never in the open; without a key, only in memory).
  A file that cannot be opened is said on the page and never written over (`cards-file.ts`). It is tried again at every look: when
  only the key was away, `back` puts the old cards and the new together. Else it is moved aside at the next save, and goes after 45 days.
  Open cards go after 45 days (`prune`, also when nobody opens the app). After "Use it" (`looked`) no prompt holds the mail again.
- **Save and send** are the existing mail tools. Send asks every time with `send-card.ts`: `ApprovalCard.once` opens all of the text
  and takes "for this turn" away, in hooks.ts too. Only Inbox sets it; a phone and Today show their usual card.
- **Window**: `components/inbox/InboxView.tsx`; `AppPane` shows it instead of a page. Mail is plain text, never HTML.
- **Numbers**: the headline counts people, the cards also bills and warnings; `besides` says the difference, so they add up.
  A reading stopped and carried on, or done in rounds, is counted as one.

Tests: `main/inbox/*.test.ts` (`review.test.ts`: the security review's four findings, each fails on b5dbd718;
`review-2.test.ts`, `review-3.test.ts`: the second and third review's examples), `shared/inbox-read.test.ts`, `e2e/inbox.spec.ts` (made-up Mail `_fake-mail.cjs`, stand-in agent;
INBOX_SHOTS, INBOX_PICTURE for the store's pictures, COVE_PERF_DATA for 5,000 mails on a data_copy). No test starts a real
Claude, Codex or Apple Mail.

Files: `shared/inbox.ts` (shapes, words, calls), `shared/inbox-read.ts` (what is believed), `main/inbox/`, `components/inbox/InboxView.tsx`.
