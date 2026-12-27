# Keys agents use and never see (2026-12-22)

"the agent pops up a text file and then I can safely paste the key there, and the agent cannot see it"

`ask_for_key` puts a box in the chat (`KeyCard.tsx`), plus `keys_list` and `run_with_key`. Every chat but routines, Mac
only: ordinary chats, a Conductor's Main and its agents. `shared/keys.ts` rules and words, `main/keys.ts` tools / IPC /
requests, `main/key-vault.ts` the store, `main/key-files.ts` file destinations, `main/key-run.ts` the command,
`main/key-hide.ts` the scrub. Agents are told in `KEYS_PROMPT` (prompts.ts).

- **Kept (default)**: `<userData>/keys.vault`, sealed like `logins.vault`. Open requests are in it too, without values, so a
  restart brings the boxes back. Keys are per project.
- **A file** (`save_to`, or one `variable` in a .env): any agent can read it, and the card says so. New files are 0600, put in
  place by link/rename, links resolved and shown in full. Replacing something, and a file git tracks, each need their own
  tick; main looks again at Save. Refused: system folders, our own data folder, `.git`, hard links.
- **The value** goes: a variable of the card (never the DOM, never the store) -> `keys:answer` -> vault or file. The clipboard is
  cleared if it still holds it. No log, notice, event or error may carry it.
- **run_with_key**: an argv, no shell. `pipe` = `/dev/fd/3` (kubectl takes it): not on disk, not in `ps`. `file` and `env` can be
  read by any process of the person's while the command runs, and the card says that. Printers, shells and inline code are
  refused. Asked with kind `login`: Mac only, never Auto-allow, never the phone.
- **Who may call** the three tools: only the chat's own agent process (peer-pid, as sign_in), or the real codex directly under
  an npm-installed Codex's node (`npmCodexChild`). A shell of the agent is one step further down and refused.

## After the security review (2026-12-22): keep these

An agent wrote `~/.curlrc` / `~/.kube/kuberc`, and a command the person had allowed sent the key to a second address.

- **Every use asks. There is no "Always"**, and nothing about a yes is stored.
- **The surroundings are built up, not cleaned** (`keyEnv`): a new empty home per command, PATH, a few names. Never pass
  `process.env` on. It runs in an empty folder unless it is a project tool or `in_project`; then the card names the folder and warns.
- **`guardArgs`** (`shared/key-guard.ts`): curl, ssh, scp and psql have a list of ALLOWED switches; all others are refused. A list of
  bad ones let curl's `--expand-trace-ascii` and `--expand-config` through (re-review). Only add a switch that writes no file, reads
  none that is not on the card, starts nothing and names no other address. curl does not follow redirects. They find the real home
  without HOME, so `-q`, `-F /dev/null`, `-X` go first. wget, sftp and mosh get no key. Other programs have no list: the card and a yes.
- **The agent's words** (`what_for`, `agentSays`): quoted on the card as "Claude says:", 160 characters, plain text, its own
  quotation marks made single so it cannot end the quote and speak as Superagent.
- **`templateProblem`** parses an agent's template (js-yaml) and refuses exec, auth-provider and credential helpers.
- **A watchdog** (`/bin/sh` on a pipe only we hold) ends the command and deletes its folder when the app is killed;
  `sweepKeyRuns` does it at the next start after a power cut.
- What this costs: a kubeconfig whose own exec needs `~/.aws` or gcloud's sign-in does not work here, nor does a command that
  should save a sign-in (`docker login`). Proxy and certificate variables are not passed on.

- **Honest limits**: the scrub finds ordinary spellings (raw, URL, JSON, base64, hex, reversed), not `a-b-c` or a piece of a key:
  the card says "tries to hide". A command the person allows can send or re-code the key: their yes is the wall. Before Save the
  clipboard is readable by any program. An agent set on it can watch a `file` / `env` run, or replace a program in a folder
  the person's account can write to before it asks.
- A box waits 4 minutes inside the call; after that the agent is told by a message when it is answered. The Conductor's
  strip, cards and Today offer only Open (`openOnly`). Keys are managed in Settings -> Logins.
- Tests: `shared/keys.test.ts`, `shared/key-guard.test.ts`, `main/key-run.test.ts`, `main/key-files.test.ts`, `main/keys.test.ts` (the review's attacks, with
  the real curl and kubectl); real data `e2e/keys-real.spec.ts` (COVE_PERF_DATA, KEYS_SHOTS: every project folder a scratch
  one, a made-up cluster, new random keys each run, a force quit, searches everything for the key).
