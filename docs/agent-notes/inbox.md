# Inbox: who needs an answer, and the draft (2026-12-30)

A ready app that Superagent runs itself (`self: true` in the catalog): one press reads the new mail in Apple Mail, shows
the few people who wait, one card at a time with a draft, and the rest as a count. The person sends.

**Why it does not use the shared start** (`app-start.md`): that hands the job to the app's chat, whose agent has all its
tools. A mail is a stranger's text, so what reads it may have none. Never move the reading into a chat, never give the
app's chat the mails, and never let a tool, a page or the phone reach `inbox:*` (only this window's own preload does).

## Four parts, each with one power

| Part | Sees | Can |
|---|---|---|
| Reader (`main/inbox/agent.ts`) | one mail | answer in a fixed form. No tools; the run is ended if it reports any |
| Rules (`shared/inbox-read.ts`) | mail and answer | overrule the answer: form, dates, recipient, passwords, bills |
| Look-up (`lookup.ts`, then a second reader) | the question, never the mail | read text files of the folder the person picked, after a press |
| Send, save (`main/inbox/index.ts`) | the draft on screen | `mail_draft`; `mail_send` with its card, every time |

- One mail per question, between random marks. Another mail is never in reach, so there is nothing to leak.
- The recipient comes from the mail's own sender, in code; never from the answer or the draft.
- A mail that asks for a password, code or key becomes "Careful", without a draft, whatever the reader said.
- A bill or a deadline is never in "Nothing to do", also when it looks like a newsletter.
- What the draft could not know is `[?]`; Send and Save stay off until it is filled. A found fact waits for "Use it".
- The view shows mail as plain text: no link, no picture, no HTML.
- "For this turn" on a send card covers nothing here: the next send asks again (in the spec).
- A round lists at most 400 mails and reads at most 60 with the model; what is left is said, and "All answered" is
  never shown before everything is read.
- State: `<userData>/apps/<id>/inbox/state.json`. It goes with the app.

## Tests

`npx vitest run src/main/inbox src/shared/inbox-read.test.ts`; `npx playwright test e2e/inbox.spec.ts` (INBOX_SHOTS=<dir>;
COVE_PERF_DATA=<data_copy> adds 5,000 mails on real data). `_fake-mail.cjs` stands in for osascript through
`COVE_E2E_MAIL`, `_inbox-box.cjs` holds the made-up mails. Never run a test against the person's Mail.
A real model and the real Apple Mail are not covered by any of them.
