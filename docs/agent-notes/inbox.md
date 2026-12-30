# Inbox, the ready app Superagent draws itself (2026-12-30)

One press reads the new mail, shows who needs an answer, one card at a time, each with a finished draft.

**It does not use the shared start.** In the catalog it is `self: true` (`runsItself`): no job ever goes to its chat's agent,
which has every tool that chat has. A mail is a stranger's text, so what reads it is started without any. Do not "simplify" it back:
never move the reading into a chat, never give the app's chat the mails, never let a tool, a page or the phone reach `inbox:*`.

- **Fetch**: `main/inbox/mail-script.ts`, fixed JXA, only reading, through `mailForInbox` (mail.ts) and its connection gate.
- **Reader**: `main/inbox/agent.ts`. Claude or Codex, one mail per question, started without tools, MCP servers, settings or
  files, in an empty folder. Claude is ended when its start names a tool or it uses one; Codex when it tries one (a quick read-only
  command can have run by then: 0.155.1 keeps `unified_exec` on). Such an answer is thrown away. Antigravity is never used.
- **Rules**: `shared/inbox-read.ts`, pure. What the reader says is checked here: form, proof, links, secrets, bills. The answer
  goes to the sender. Every other Reply-To, same domain or not, is said (`replyNote`: card and send question); only the person's
  press (`answerThere`) sends it there. `joined` folds a card only when nothing is hidden by it and keeps it whole in `also`.
  `isLoginCode` never wins over a bill or a request for a password. A learned sign-off comes from `ownPart` alone, with the account's own name.
- **Work**: `main/inbox/engine.ts` (rounds of 60, Stop, carry on, learning, look-up in chosen projects with `lookup.ts`).
- **Kept**: `apps/<id>/inbox/cards.sealed`, sealed with the logins' cipher (never in the open; without a key, only in memory).
  Open cards go after 45 days (`prune`, also when nobody opens the app). After "Use it" (`looked`) no prompt holds the mail again.
- **Save and send** are the existing mail tools. Send asks every time with `send-card.ts`: `ApprovalCard.once` opens all of the text
  and takes "for this turn" away, in hooks.ts too. Only Inbox sets it; a phone and Today show their usual card.
- **Window**: `components/inbox/InboxView.tsx`; `AppPane` shows it instead of a page. Mail is plain text, never HTML.
- **Numbers**: the headline counts people, the cards also bills and warnings; `besides` says the difference, so they add up.
  A reading stopped and carried on, or done in rounds, is counted as one.

Tests: `main/inbox/*.test.ts` (`review.test.ts`: the security review's four findings, each fails on b5dbd718), `shared/inbox-read.test.ts`, `e2e/inbox.spec.ts` (made-up Mail `_fake-mail.cjs`, stand-in agent;
INBOX_SHOTS, INBOX_PICTURE for the store's pictures, COVE_PERF_DATA for 5,000 mails on a data_copy). No test starts a real
Claude, Codex or Apple Mail.
