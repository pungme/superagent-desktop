# Keys agents use and never see (2026-12-22)

"the agent pops up a text file and then I can safely paste the key there, and the agent cannot see it"

`ask_for_key` puts a box in the chat (`KeyCard.tsx`), plus `keys_list` and `run_with_key`. Every chat but routines, Mac
only: ordinary chats, a Conductor's Main and its agents. `shared/keys.ts` rules and words, `main/keys.ts` tools / IPC /
requests, `main/key-vault.ts` the store, `main/key-files.ts` file destinations, `main/key-run.ts` the command,
`main/key-hide.ts` the scrub. Agents are told in `KEYS_PROMPT` (prompts.ts).

- **Kept (default)**: `<userData>/keys.vault`, sealed like `logins.vault` with its own rollback count. Open requests are in
  it too, without values, so a restart brings the boxes back. Keys are per project.
- **A file** (`save_to`, or one `variable` in a .env): any agent can read it, and the card says so. New files are 0600, put in
  place by link/rename, links resolved and shown in full. Replacing something, and a file git tracks, each need their own
  tick; main looks again at Save. Refused: system folders, our own data folder, `.git`, hard links.
- **The value** goes: a variable of the card (never the DOM, never the store) -> `keys:answer` -> vault or file. The clipboard is
  cleared if it still holds it. No log, notice, event or error may carry it.
- **run_with_key**: an argv, no shell. `pipe` = `/dev/fd/3` (kubectl takes it): not on disk, not in `ps`. `file` and `env` can be
  read by any process of the person's while the command runs, and the card says that. Printers, shells and inline code are
  refused; project code and interpreters are never "Always". "Always" binds argv, way, template, folder and the program's
  bytes. Only the chat's own agent process may call it (peer-pid, as sign_in). Asked with kind `login`: Mac only, never
  Auto-allow, never the phone.
- **Honest limits**: the scrub finds ordinary spellings (raw, URL, JSON, base64, hex, reversed), not `a-b-c`. A command the
  person allows can send or re-code the key: their yes is the wall. Before Save the clipboard is readable by any program.
  An agent set on it can watch a `file` / `env` run.
- A box waits 4 minutes inside the call; after that the agent is told by a message when it is answered. The Conductor's
  strip, cards and Today offer only Open (`openOnly`). Keys are managed in Settings -> Logins.
- Tests: `shared/keys.test.ts`, `main/key-run.test.ts`, `main/key-files.test.ts`, `main/keys.test.ts`; real data
  `e2e/keys-real.spec.ts` (COVE_PERF_DATA, KEYS_SHOTS: real kubectl, a made-up cluster, searches everything for the key).
