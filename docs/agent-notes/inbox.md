# Inbox, the ready app Superagent draws itself (2026-12-30)

One press reads the new mail, shows who needs an answer, one card at a time, each with a finished draft.

**It does not use the shared start.** In the catalog it is `self: true` (`runsItself`): no job ever goes to its chat's agent,
which has every tool that chat has. A mail is a stranger's text, so what reads it has none. Do not "simplify" it back.

- **Fetch**: `main/inbox/mail-script.ts`, fixed JXA, only reading, through `mailForInbox` (mail.ts) and its connection gate.
- **Reader**: `main/inbox/agent.ts`. Claude or Codex, one mail per question, no tools, MCP servers, settings or files, an empty
  folder. Claude is ended when its start names a tool; Codex when it tries one. Antigravity is never used.
- **Rules**: `shared/inbox-read.ts`, pure. What the reader says is checked here: form, proof, links, secrets, bills. The answer
  goes to the sender, never to an address from the text.
- **Work**: `main/inbox/engine.ts` (rounds of 60, Stop, carry on, learning, look-up in chosen projects with `lookup.ts`).
- **Save and send** are the existing mail tools. Send shows its card every time, also after "Allow for this turn".
- **Window**: `components/inbox/InboxView.tsx`; `AppPane` shows it instead of a page. Mail is plain text, never HTML.
- **Numbers**: the headline counts people, the cards also bills and warnings; `besides` says the difference, so they add up.
  A reading stopped and carried on, or done in rounds, is counted as one.

Tests: `main/inbox/*.test.ts`, `shared/inbox-read.test.ts`, `e2e/inbox.spec.ts` (made-up Mail `_fake-mail.cjs`, stand-in agent;
INBOX_SHOTS, INBOX_PICTURE for the store's pictures, COVE_PERF_DATA for 5,000 mails on a data_copy). No test starts a real
Claude, Codex or Apple Mail.
