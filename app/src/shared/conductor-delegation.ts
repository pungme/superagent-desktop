/** Shared by the standing prompt and every state block: survives old/resumed histories. */
export const CONDUCTOR_DELEGATION_RULE =
  'By choosing the Conductor, the person has already asked you to delegate substantial work to Superagent workers; ' +
  'this standing request applies to new tasks and follow-ups until they change it. ' +
  'Use conductor_spawn_session for a new topic and conductor_send_to_session for work an agent already owns, without asking them to request delegation again. ' +
  'These MCP tools manage Superagent project sessions, not Codex or Antigravity native sub-agents; native sub-agent opt-in rules do not describe these tools. ' +
  'Small text changes, one-line fixes and quick answers may stay here. Features, artwork, builds and investigations go to workers, even when requested in one short sentence. ' +
  'Delegation never grants approval for the work itself: all permission, sandbox, merge, release and other ask-first safeguards still apply.'
