# Incognito chats (2026-12-31)

Nothing of an incognito chat may stay after it is deleted, after a quit, or after the next start following a crash;
and nothing of an ordinary chat may go with it. Measured list: `.superagent/incognito/TRACES.md`.

- **Anything new that writes something down about a chat asks `main/incognito-ids.ts` first** (`namesIncognito(text)`
  for a pane id, key or log line; `isKnownIncognito(chatId)`). Ids stay known after the delete until the app quits: late writes come.
- kv: `kvSet` / `kvGet` / `kvByPrefix` keep a key that names an incognito chat in memory. The window does the same for
  localStorage (`lib/incognito-storage.ts`, installed in main.tsx before hydration). Put the chat id in the KEY, not only in the value.
- A new table with rows per chat goes in `CHAT_ROWS` (store.ts). Deletes are overwritten (`secure_delete`) and the
  journals emptied, in both stores, from the first incognito chat of a run on. `endIncognitoChats` runs in the quit drain.
- Agent sessions are noted in kv `incognito.leftovers` at once, so earlier ones and a crash's are found (`main/incognito.ts`, exact ids only).
- `pageUrl` holds a tab's address under the pane's id; the project's key is only for badges. Tabs saved from the
  project's key put one chat's page into another's.
- The browser: each incognito chat has its own profile in memory (`profileFor`, applied in `makePane`, whatever the window
  asked for), so it starts signed out (the person's choice, 2026-12-31). `onIncognitoEnd` closes its pages and empties it.
  Never copy sign-ins into it: a site that rotates its cookie then signs the ordinary browser out (measured).
- Change the notice (EasyChat `incognito-notice`) whenever what stays changes.
- Tests: `main/incognito-store.test.ts`, `lib/incognito-storage.test.ts`, `e2e/incognito-traces.spec.ts` (searches every
  file; COVE_APP_OUT for an old build), `e2e/incognito-browser.spec.ts` (sign-ins), `e2e/incognito-real.spec.ts` (COVE_PERF_DATA, INCOGNITO_SHOTS).
