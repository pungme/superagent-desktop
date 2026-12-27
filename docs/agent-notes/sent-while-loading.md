# Sent while the chat loads (2026-12-22, "i sent something and the text is gone??")

A long conversation takes seconds to load (the wepush Conductor: 23,468 items, 95 MB, on a swapping Mac); its last items are
drawn first and the message box already works. The saved copy then replaced the state (`setItems(saved)`), so a message sent
in those seconds left the screen and was never saved. The agent and main's event log (what the phone reads) had it.

- `EasyChat.tsx`: the load merges (`withEarly`, `shared/lost-sends.ts`): saved, then what this window made meanwhile, once by
  key. Never `setItems(<loaded copy>)` outright. While it loads the screen shows the tail plus the new message.
- Messages made before the load lands are stored at once (`chat:append-early`, `main/store.ts`), so a reload, switch or quit then keeps them.
- `adoptStored` merges into the state (`setItems(merge)`), not into `itemsRef`, which is a render behind a send.
- Lost before the fix: once per chat (`cove.lostSends:<chatId>`), the person's own messages in `chat_events` with no trace in
  the last 5,000 items go back where they were sent, picture included, only when the items right before and after are there,
  the words are nowhere in the whole conversation and the log has them once. The app resends by itself and logs that under a
  new id and time: going by time put back 7 copies for 1 real loss (2026-12-23). `shared/lost-sends-real.test.ts` lists what
  every chat of a data_copy would get (COVE_PERF_DATA, LOST_EXPECT, LOST_OUT).

Tests: `shared/lost-sends.test.ts`, `e2e/sent-while-loading.spec.ts` (loads held back; COVE_PERF_DATA for the person's path).
