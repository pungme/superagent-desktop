# Decides nothing for you by default (2026-12-21)

- **Every agent question reaches the person unless they let the Conductor answer the obvious ones** (2026-12-21, a user
  complained the Conductor decided things too fast without them knowing; the person: "let's not decide by default, and the
  user can turn on that Conductor decides for you, but only the obvious stuff, like we have right now"). One switch,
  Settings → Conductor → Questions → "Let the Conductor answer obvious questions for you" (`main/self-answer-setting.ts`,
  kv `conductor.selfAnswer`, main-owned). ON only for '1', which only the switch writes (`conductor:self-answer-set`), so
  every existing user who never touched it is OFF; an old '0' stays off.
  - **Off (default)**: `conductor_answer_ask` is built per MCP request with `mode: z.enum(['relay'])` and a description with
    no self mode; a `self` call is refused before any agent or decision is looked at (`SELF_OFF`, also first in
    `ask-answerer.ts` `self()`). Main's system prompt (`conductorPrompt(routing, { selfAnswer })`, `judgementPrompt`) says
    every open agent question is the person's, relays it with the recommendation first, and settles only facts and wrong
    premises, never the choice. The after-turn nudges no longer push back on a relayed question (`relayOnlyNote`,
    `settleFirstNote` take `selfAnswer`), and the idle wake (`conductor-keepgoing.ts`, `deps.selfAnswer`) no longer says
    "answer it when obvious". Relaying the person's own words as a click (mode relay) is unchanged.
  - **On**: exactly the behaviour before (obvious, low-risk, reversible asks; one line each in Main's chat).
  - Both: the safety floor (`SAFETY_FLOOR`, `askRisk`) is the same: releases, deploys, merges, destructive steps, mail,
    tickets, payments, credentials, settings and permissions are never self-answered.
  - The system prompt is fixed when Main's conversation starts; the tool and its refusal follow the switch at once.
  - Tests `shared/conductor-decides-off.test.ts`, `main/conductor-rules.test.ts` (the real tool and probe, switch off),
    `main/ask-answerer.test.ts`, `shared/boss-gate.test.ts`, `shared/settle-first.test.ts`; real data
    `e2e/conductor-self-answer-real.spec.ts` (COVE_PERF_DATA, SELF_SHOTS: off on the copy, on, reload, off; light and dark).
    `e2e/conductor-answer-ask-real.spec.ts` turns the switch on before its self steps; it already failed at its relay step
    on origin/main (2026-12-21), before reaching them.
