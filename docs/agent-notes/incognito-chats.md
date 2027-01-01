# Incognito chats (2026-12-31)

Nothing of an incognito chat may stay after it is deleted, after a quit, or after the next start following a crash;
and nothing of an ordinary chat may go with it. Measured list: `.superagent/incognito/TRACES.md`.

- **Anything new that writes something down about a chat asks `main/incognito-ids.ts` first** (`namesIncognito(text)`
  for a pane id, key or log line; `isKnownIncognito(chatId)`). Ids stay known after the delete until the app quits: late writes come.
- kv (`main/store.ts`): `kvSet` / `kvGet` / `kvByPrefix` keep a key that names an incognito chat in memory. The window does the same for
  localStorage (`lib/incognito-storage.ts`, installed in main.tsx before hydration). Put the chat id in the KEY, not only in the value.
- A new table with rows per chat goes in `INCOGNITO_ROWS` (incognito-ids.ts), which the data copies use too. Deletes are overwritten (`secure_delete`) and the
  journals emptied, in both stores, from the first incognito chat of a run on. `endIncognitoChats` runs in the quit drain.
- Agent sessions are noted in kv `incognito.leftovers` at once, so earlier ones and a crash's are found (`main/incognito.ts`, exact ids only).
- `pageUrl` holds a tab's address under the pane's id; the project's key is only for badges. Tabs saved from the
  project's key put one chat's page into another's.
- The browser: each incognito chat has its own profile in memory (`profileFor`, applied in `makePane`, whatever the window
  asked for), so it starts signed out (the person's choice, 2026-12-31). `onIncognitoEnd` closes its pages and empties it.
  Never copy sign-ins into it: a site that rotates its cookie then signs the ordinary browser out (measured).
- **Its words are never written to a file** (the person's choice, 2026-12-31): events, draft, queued messages and saved transcript
  live in `main/incognito-memory.ts`, a database in memory with the same tables. In store.ts ask `wordsDb(chatId)`, never `db`, for
  `chat_events`, `drafts` and `queued_sends`; `transcriptRequest` and the two readers in transcripts.ts choose by themselves.
  A file keeps scraps of deleted rows whatever `secure_delete` says. Its row in cove.db says "Incognito chat"; a name the
  person gives is in memory (`keepTitle` / `titled`). Queries over all chats do not see its words: that is meant.
- The agent's start prompt is saved as a file that stays (`claude/prompt-file.ts`): nothing private to one chat may go into
  `buildAppendedPrompt`. `incognito-prompt.test.ts` checks that two incognito chats get the same text.
- Reset keeps `incognito.leftovers`: an agent still ending writes its log once more, and the next start removes it.
- Chats is the Computer's workspace, whose agents drive the Computer's tabs (`dtab-…`, no chat in the id, the ordinary sign-ins). An
  incognito chat there does not: `drivesComputer` (mcp.ts) gives it its own pane and none of the Computer's tools, and `prompts.ts`
  tells it so. Ask `drivesComputer`, never the workspace id alone.
- After the delete `mcp.ts` refuses its agent's browser tools and `makePane` makes it no page (`namesEndedIncognito`): nothing would close one.
- BrowserPane saves a browser project's address (`browserUrl`) from its pane: not from an incognito one.
- A data copy is always rewritten (VACUUM on the copy), for scraps that older versions left.
- It never uses the person's browser (`browserFor`, `switchBrowser`), whatever was picked or set. Say its name to others
  only through `nameForOthers`; notifications ask `isIncognitoSession`, which still knows a session after the delete.
- Its downloads end with the chat, waiting for a yes or running, also those from a tab closed before (`madeIn` in page-downloads.ts);
  a finished one is the person's file and stays. Held ones are swept at app start. Find words, zoom and tab memory end with it too.
- A record that lists chats by id under one key (`sim.owners`, `sim.line`, `sim.joined`, `sim.appOwners`) goes through `hideIncognito` when saved:
  kvSet looks at the key only. `healthLog` does the same with the start of an id. The live lists keep the id.
- A key's "Always allow" is not offered or kept there (`keys.ts`): it saves the command's words. One given in an ordinary chat still counts.
- Its name is usually the person's first words, and `getChat` / `listAllChats` give the real one (memory only). Text for a Conductor, another
  agent, git or the phone uses `nameForOthers` / `chatForOthers`; plain SQL reads only "Incognito chat". `connectChat` refuses one:
  a Conductor's memory keeps its agents' names and tasks.
- A saved login's "Always for this project" is not offered or kept there either (`logins.ts`).
  Nor is "Save this login?" asked there (`captureLogin`); saved logins can still be used.
- Dictating in one is never cleaned up by Claude (`asHeard` in lib/dictation.ts; main refuses its chat id too), so the words go in as heard;
  and `dictationWords` leaves its name out of what another chat's cleanup is told.
- `agentLog` and `paneLog` write only that something happened for an incognito chat: details quote messages and addresses.
- The browser sign-in window (http-auth-guard.ts) shuts every chat's computer use and says which page it is: `heldWhere` leaves an
  incognito chat's name and site out. Its sign-ins live in the chat's own profile. The Live Activity never counts one.
- Change the notice (EasyChat `incognito-notice`) whenever what stays changes.
- Tests: `main/incognito-names.test.ts`, `main/incognito-login-always.test.ts`, `main/incognito-dictation.test.ts`, `e2e/incognito-dictation.spec.ts`, `main/agent-log.test.ts`, `main/incognito-sim-records.test.ts`, `main/incognito-store.test.ts`, `main/incognito-memory.test.ts`, `main/incognito-prompt.test.ts`, `main/incognito-notify.test.ts`, `main/app-tools-incognito.test.ts`, `lib/incognito-storage.test.ts`, `e2e/incognito-traces.spec.ts` (searches every
  file; COVE_APP_OUT for an old build), `e2e/incognito-browser.spec.ts` (sign-ins), `e2e/incognito-agent-browser.spec.ts` (what its agent drives, by its real tools), `e2e/incognito-real.spec.ts` (COVE_PERF_DATA, INCOGNITO_SHOTS).
