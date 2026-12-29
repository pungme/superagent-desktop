# The Terminal pane (2026-12-16, Niels: "a native terminal in Superagent … to unlock certain databases")

The person's OWN shell beside the chat, like the board: desk tab "Terminal" (the strip on the left), View → Toggle Terminal
(⌃`), ⌘K "Toggle terminal". `components/TerminalPane.tsx` (xterm.js, own `terminal.css`, colours in
`lib/terminal-theme.ts`, light and dark) draws; `main/terminal-core.ts` (the manager, no Electron, tested with a fake
pty) + `main/terminal.ts` (IPC, node-pty) run; `shared/terminal.ts` the rules (shell, environment, kept output).

- A login shell (`$SHELL -l`) in the chat's folder or worktree (`filesRoot`), up to 8 tabs per conversation, 10k lines of
  scrollback; the shells live in MAIN and outlive the pane and a chat switch (the pane repaints from 400 KB of kept
  output, `term:kept`); killed when the chat or project is deleted (`terminal-gone.ts`, called from store.ts) and at quit.
  A shell that ends says so; Return starts a new one. The pane is a `surface` like the board (a file opened closes it);
  it can sit beside the simulator. State `termOpen:<deskKey>` in localStorage.
- **Quit drain (2026-12-29)**: killing PTYs in `will-quit` without awaiting their native exit callbacks
  raced Node environment cleanup (`pty.node` ThreadSafeFunction SIGABRT), reproduced on quit and the
  updater's forced-exit fallback. `Terminals.shutdown()` tracks live PTYs separately from visible tabs,
  including tabs just closed, rejects new shells, sends HUP, escalates after 300 ms on Unix, and waits
  at most 2 s (logs any outstanding callbacks). Windows uses ConPTY's signal-less kill both times.
  `quit-drain.ts` delays only `will-quit`, so a cancelled save guard leaves terminals alone. The updater
  awaits that same drain before destroying windows or arming its 1.2 s `app.exit` fallback.
  Tests: `terminal-shutdown.test.ts`, `quit-drain.test.ts`, `e2e/terminal-quit.spec.ts` (empty home,
  eight real PTYs, stand-in agent, normal quit / just-closed tabs / updater fallback),
  `e2e/terminal-quit-real.spec.ts` (data_copy clone; PTY_REPORT screenshots, retained transcript count).
- **Safe**: no MCP tool, hook or CLI path reaches it. Its six `term:*` channels answer only the main window's top frame
  (`fromMainWindow`; `terminal-safety.test.ts` scans for it and for any other file touching them). The shell's environment
  drops `COVE_*`, `ELECTRON_*`, `CLAUDE_CODE_*`, `ANTHROPIC_*`, `NODE_OPTIONS` (`termEnv`). Computer use now works INSIDE
  Superagent's window (see "Inside Superagent itself"), so the pane's root carries `data-agent-off`: a refused region for
  clicks, keys, fill and accessibility, and a focused xterm counts as focus in a refused region (e2e asserts
  `__agentGuard()` covers the pane and reports `focusIn`; `agent-guard-marks.test.ts` fails for any file that calls
  `termWrite` / `termCreate` without a mark). Remote control (the phone) still refuses every Superagent window. Honest limit: an agent's own shell runs as the same user and can start processes
  of its own; it cannot type into or read THIS pty.
- **Packaging**: node-pty 1.1.0 ships N-API prebuilds for darwin-arm64/x64 (no rebuild; `npmRebuild: false` stays).
  `asarUnpack` has `**/node_modules/node-pty/prebuilds/**`; `spawn-helper` must be executable: `scripts/fix-node-pty.mjs`
  runs at postinstall and in `build:mac`, and `terminal-helper.ts` repairs it before each spawn ("posix_spawnp failed" was
  exactly this). Checked 2026-12-16: `electron-builder --mac --dir` keeps pty.node + an executable spawn-helper in
  `app.asar.unpacked`, and Electron 39 in node mode spawns a login shell through `app.asar/node_modules/node-pty`. NOT
  checked locally: the Developer ID signed / notarized result (ad-hoc + hardened runtime breaks even Electron's own framework
  here); electron-builder signs every nested Mach-O with the app's identity as it does `keychain.node`, so library validation
  should pass: look at the first release's Terminal by hand.
- Tests: `shared/terminal.test.ts`, `main/terminal-core.test.ts` (also the real node-pty), `main/terminal-safety.test.ts`;
  real data `e2e/terminal-real.spec.ts` (COVE_PERF_DATA a clone, TERM_SHOTS: shell, colours, tabs, paste, resize, the same
  pid after leaving the chat, exit + restart, light and dark).
