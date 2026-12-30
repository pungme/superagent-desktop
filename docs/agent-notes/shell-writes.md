# Which shell commands give a chat its own worktree (2026-12-25, audit bug B3)

`main/shell-writes.ts` (words from `main/shell-lex.ts`) says where a command writes, before it runs. `main/copy-on-write.ts`
`reposWritten` then cuts only the linked repos those places are in, links followed.

- **A write that shows but cannot be placed** (`rm "$F"`) cuts the repo it runs in and those it names; from the top folder,
  going through what is there (`for d in */`, `xargs`), all of them.
- **A program the gate does not know** (`make`, `./gradlew test`, `node scripts/check.js`) makes no worktree, as before,
  unless the command shows that it writes: `--write`, `--fix`, `--out api`, a verb such as `generate` or `install`, a script
  called `gen.sh`, or a shell script whose own text writes (followed, or by how it looks when it has functions, `case` or arrays). Most commands read or test; a worktree for each was bug B3.
- **A copy that keeps links** (`cp -R api /tmp/x`, `cp -a .`, `ditto .`, `rsync -a ./`, `tar c`) counts as a write to the
  repos behind the links: in a chat's folder `api` is a link, so that "copy" is the shared checkout itself.
- **A write through a link outside the project** into a repo the chat already has a worktree of is refused, naming the path
  to use. That holds for a link the command makes itself, too. A path into the project folder itself is not refused (landing work needs it).
- `fixtures/everyday-commands.json`: 191 everyday commands; the test fails when another one of them makes a worktree.
- Not seen: what scripts in other languages do, git hooks, hard links.

When an agent's process has ended, `main/copy-shrink.ts` turns worktrees it never touched back into links. `main/chat-copy.ts`
`touched` lists what keeps one (any ignored file but the seeded caches does); it is asked twice, the second time right before
the removal, and anything git cannot say keeps the worktree. While another chat uses the copy, asleep or archived too, none of it
becomes a link (`folderUse`, asked last; tests in `shared-copy-delete.test.ts`). Off in test runs and with COVE_PERF_DATA. Lines
`copy … linked again … kept …` in memory.log.

Tests: `shell-writes.test.ts` (the tables), `chat-copy.test.ts`.
