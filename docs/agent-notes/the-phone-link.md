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
- **The relay throws away what comes too fast** (2026-12-24): one Mac and its phones share 100 messages a second (200
  at once) and 2 MB a second, and neither end is told. 600 events sent at once: 211 arrived. `relay-pacer.ts` keeps
  the Mac under it (80 a second, at most 60 on their way, 20 a second left for the phones); everything after `auth`
  goes through it, so never `ws.send` past it. A catch-up hands over events only while fewer than 20 wait, so an answer
  is not stuck behind it. Price: 600 events take about 6 s. Faster needs several events in one frame, which the phone
  must learn first (a hello cap). Tests: `relay-pacer.test.ts`, `relay-catch-up.test.ts` (no relay repo needed).
  Streaming text goes out joined, a chat's every 100 ms and all chats and phones together at most 30 frames a second
  (one frame per piece starved a catch-up beside it); it waits rather than being dropped, goes out before the next
  live event, and is held while its own chat is caught up. How far the relay
  is, the pacer asks with WebSocket's own numbered ping (`ws.ping`), never with `{"t":"ping"}`: that one's answer has
  no number, and the self-hosted relay throws it away like any message. Lost ones left the Mac slow until it redialled,
  and cleared ones let too much out after long stalls. Both relay hosts return the number (tried locally).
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
- **Approving a phone** (2026-12-22): the question is "Is this the code on your phone?", the code is the biggest
  thing beside it (Settings and setting up), the button says "The codes match", and in setting up Return does not
  press it (`clickOnly`). The six digits come from the QR's secret, so every phone that read that QR shows the SAME
  code: comparing cannot tell two phones apart. So a second, different device id on one code pairs neither
  (`offerPairing`, `state().conflict`, "Two phones used that code…"); before, it silently replaced the first on
  screen. A phone whose connection goes takes its offer back. Limit: someone who read the QR and is the ONLY phone to
  answer shows the right code; the name and your own phone not pairing are the only signs.
- The token check is `timingSafeEqual` on the hashes; a damaged hash is no match, never a throw (`devices-token.test.ts`).
- **Rotation is half built**: the Mac side (`beginRekey` / `commitRekey`) runs only for a phone whose hello has the
  `rekey` cap, and no iOS build sends it. An unused phone stays paired until removed: the 90-day sign-out (`9b5b2938`, in stable 2.1.25 on) was switched
  off on 2026-12-22 (the person: "Switch it off for now"); do not bring it back before iOS has rotation. Before iOS sends `rekey`:
  `beginRekey` must drop `nextKeyCache` (a second offer is stored but the first one's keys stay cached, which would
  lock the phone out), and pushes are sealed with the current secret only.
- Settings → Phone on real stores: `e2e/phone-pairing-real.spec.ts` (COVE_PERF_DATA, PAIR_SHOTS).
