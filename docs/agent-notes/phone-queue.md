# A phone's queued messages (2026-12-28, review of #716)

`stopAgent` (`main/agent.ts`) says at once that the turn is over (`turn-cancelled`), so nothing reads as working after a switch. The
phone's queue used to go out on that very signal, inside the caller: to the agent being left (the switch was undone), or
under a replacement that then took its place (the message was gone). `main/phone-queue.ts` now decides:

- An end only marks the queue as due; it goes out later, never inside the caller that stopped the agent.
- `hold`: every `sendToChat` holds it, and so do the limit and sign-in recoveries until their own resend is in.
- A window that restarts its own agent gets 3 s (`windowRestarts`).
- `park`: all accounts out, waiting for a sign-in, or the chat is going away (`stopAgent(…, { final: true })`): nothing
  goes out until another turn has run.
- Stop from the phone or the dot: stays queued, goes after the next turn. `busy` is also emitted for background tasks and
  a second time on an exit (reaper.ts), and that second one sent the queue right after a Stop: only a turn that was
  running counts as an end (`turns` in companion/rpc.ts).
- A row is deleted once its agent emitted an event after taking it. Cut before that, it goes to the next agent without a
  second bubble. An agent that dies at start is not started again for it; the row waits for the next turn.

A new caller of `stopAgent` that sends something itself after an `await` must take a `hold` first.
Tests: `main/phone-queue.test.ts`; `e2e/phone-queue-switch.spec.ts` (needs the one-line build named in its header).
