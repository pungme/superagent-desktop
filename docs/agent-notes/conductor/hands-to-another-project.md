# Hands a message to another project's Conductor (2026-12-19)

"should be smart enough to send to conductor". The person asked the superagent Conductor about opencrew's landing
page (a URL, then "why is this not centered" with a screenshot). Main tried `app_new_chat` in opencrew, which sat
silent on an approval card until Claude Code aborted the call ("sent no response or progress for 300s"), then
`app_send_message`, a card the person declined.

Now:
- `conductor_hand_to_project` (main/conductor-tools.ts; rules in shared/project-handover.ts): project by name,
  loosely (`findProject`), the person's words and their pictures. Lands in that project's Main as the person's own
  message, first line `[From the <project> Conductor]` (the window draws it as a quiet "↪ From the superagent
  Conductor" line in their bubble; the phone shows the line as text). Pictures are real attachments; only the
  person's own (`isPastedImagePath`) travel. Returns at once (a sleeping Main: "it is starting up" after 15 s).
  Refuses: no such project / several fit / this project / no Conductor there / no message of the person in the last
  30 min (a watch or report turn cannot start one) / the person's latest message was itself handed over (no ping-pong).
- No card, on purpose: it carries only the person's own recent words between their own Conductors, marked as handed
  over. `app_send_message` / `app_new_chat` with a message keep their card: they put any text Main writes into any
  chat, which is the deliberate gate.
- Main's prompt, routing step (0): a message about another project goes there at once, one line to the person. The
  state block lists the other projects with a Conductor (`otherConductors`).
- The hang: a card raised inside one of our MCP tool calls (`insideToolCall` in hooks.ts) now waits at most
  `TOOL_WAIT_MS` (240 s, under the CLI's 300 s; Claude Code sends no progress token, checked 2026-12-19) and comes
  back `expired`; app_new_chat / app_send_message / browser_ask_user say plainly nobody answered and that it waits
  for the person's OK.

Tests: shared/project-handover.test.ts, main/conductor-handover.test.ts, main/approval-routing.test.ts. Real data:
e2e/conductor-handover-real.spec.ts (COVE_PERF_DATA, HANDOVER_IMAGE, HANDOVER_SHOTS; HANDOVER_FROM/TO/SPACE).
