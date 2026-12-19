# Phone pushes: which project needs you (2026-12-19)

The person, with a lock screen of three "Claude is done · wepush — Tap to see what it did." in a minute: "lets do a smarter push notification like this is pointless. More like which project needs you etc. not just for every reply."

- Rules: `shared/push-digest.ts` (`turnMoment`, `digestPush`). Ledger and timers: `main/companion/push-digest.ts`. Wiring: `companion/index.ts` (`noteTurnEnd` on Stop, `answered` on the person's message, `notePhoneSeen` from session.ts on `device.presence` active).
- A worker under a Conductor never pushes (its Conductor relays). The Conductor pushes when it asks or reports; a chat on its own when it asks, waits on the person, is ready to check, or finishes with a real result (`finishKind`). An answer to what the person typed at the Mac pushes only if it asks. Quiet wake-ups never.
- The Notification hook no longer pushes: both its callers (Antigravity gate, Codex) are followed by `requestApproval`, which pushes with Approve / Deny. Approvals stay their own push (collapse id = approval id).
- One push per project: gathered 6 s, at most one per 45 s, each says everything unseen ("Needs you · 2 questions", questions oldest first, "Also: …"). `thread-id` = workspace id (iOS groups per project and keys the project picture on it), collapse id `project:<ws>` (opaque-hashed in `sealPushFor`, so APNs replaces the project's previous push). The phone puts the project name first (iOS `PushAvatar.title`), so desktop titles are only "Needs you", "Update", "2 updates" or a solo chat's title.
- Encryption untouched: all of it is inside the sealed `PushContent`.
- Real-data replay: `main/companion/push-replay-real.test.ts` (PUSH_REPLAY=<json dump of a data_copy>, PUSH_REPLAY_OUT). 2026-12-19 day: 1260 turn ends, old rule 1129 pushes, new 328 (before the open-phone filter, which the replay cannot see).
