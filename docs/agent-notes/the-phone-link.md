# The phone link (companion)

`src/main/companion/` (relay client, one `ClientConn` per phone, `log.ts` events), iOS `Connection.swift`.

- **A link of ours replaced under a phone** (2026-12-01, "sometimes the iPhone doesn't connect"): sleep,
  a network change and `kick()` on wake / unlock redial the relay while it may still hold our old link;
  the relay keeps the phones and announces them (`open`) right after our `ok`. They pinned the old
  link's salt and drop every frame of the new one, so they sat on "Live" with nothing answered for up
  to a minute, while what they sent still ran here. Now: opens within `RESUMED_WINDOW_MS` (300 ms) of
  `ok` are `resumed`; one that speaks with anything but `hello` is closed at once, one silent for
  3 s too (index.ts), so the phone reconnects (old builds too). A fresh phone may send its presence
  `req` before `hello`: only resumed ones get the rule. The phone also reconnects at once on a sealed
  frame it cannot open while connected (iOS `framesFromAnotherLinkOfTheMacReconnectAtOnce`).
- One device row whose key will not open no longer blocks every phone (`allDeviceKeys` skips it), and
  a throw while handling a frame closes that connection instead of leaving the phone waiting.
- `<userData>/companion.log`: relay up/down and why, wake/unlock redials, phones attached, welcomed,
  refused, asked to reconnect, left. Never a token, secret or message.
- Tests: `companion/e2e.test.ts` (a stand-in Mac takes the link, ours takes it back), `devices.test.ts`.
  Real phone by hand: `e2e/phone-relink-real.spec.ts` (COVE_PERF_DATA, RELINK_DIR; a local relay and
  a proxy that keeps the Mac's old socket open as a sleeping Mac leaves it; commands wake / restart /
  cut / quit in RELINK_DIR/cmd; pair the simulator with RELINK_DIR/link.txt via `simctl pbcopy`).
- A test instance (COVE_USER_DATA) never shuts simulators down on quit: on a copy of the real stores
  it carried the live agents' simulator owners and turned their devices off (`shutDownSimulatorsOnQuit`).
