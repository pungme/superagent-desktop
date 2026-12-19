# The dot

`src/main/dot.ts` is a second window: a frameless, transparent, always-on-top
panel with a tile in its corner, loaded from the same page with `#dot`
(`src/renderer/src/dot/`). Two things follow for anything that counts windows:

- It is not the app's window. Use `isDotWindow()` rather than assuming
  `BrowserWindow.getAllWindows()` is one window, or that an empty list means the
  app is closed.
- It is not created in a test run unless `COVE_E2E_DOT=1`, because a second
  window would be "the first window" to other specs. `e2e/dot.spec.ts` sets it;
  `e2e/dot-live.spec.ts` (`CLAUDE_LIVE=1`) asks a real agent.

### Superagent Control lives in the menu bar (2026-12-17, "dot can live inside the top toolbar", "can it also speak back")

The menu-bar icon (`main/tray.ts`, glyphs in `tray-glyph.ts`) IS Superagent Control: four states (idle, listening, working,
needs you; `shared/dot-bar.ts` `barState`). A click opens the panel (`#dot-bar` window, `barWin` in dot.ts, anchored under
the icon by `panelBounds`); press and hold talks, release sends (`HOLD_MS`, `holdTalkStart/End`; a click right behind a
hold is ignored); right-click = menu (Let Superagent Control use this Mac = the on/off switch, Mute spoken replies, Stop, Settings…).
The corner tile is the optional "Also float on screen" (`dot.float`; `migrateDotSettings` keeps it on for anyone who had
the Dot, and turns the Dot on for anyone who had Computer use on). Settings → General has ONE group "Superagent Control"
(`#settings-dot-group`, inside the AgentFence). `dotWindowNumbers()` covers both windows, so the stream leaves the panel
out too. **Menu events reach the window only as `menu:<action>` channels** (preload `onMenu` list): `broadcastToWindows('menu',
…)` goes nowhere. Spoken replies: renderer decides (`shared/speak.ts` `shouldSpeak`: spoken request = spoken answer, typed
= silent, mute), main speaks with `say` (`main/dot-speak.ts`, `COVE_E2E_SAY_LOG`), the mic stays off meanwhile, a click on
the icon / Esc / Stop cuts it. Test hooks (`COVE_E2E_DOT=1`): `globalThis.trayTest`, `globalThis.dotNumbers`. e2e
`dot-bar.spec.ts` (SHOTS=<dir>). Not verified without a real Mac: Electron's `mouse-down`/`mouse-up` on a real tray icon.
