/**
 * Which of a Conductor's calls on its agents really ran. Superagent does them itself (mcp.ts) and
 * finishes one even when the agent that asked is cut, while Claude then reads "rejected". So when a
 * turn is cut, main tells the Conductor from here what went out and what never started (cutStepNote),
 * and an order is neither lost nor sent twice. Kept by the tool call's id, which Claude sends along.
 * Codex and Antigravity send none: a call of theirs that has no record here may well have run.
 */
import { isActingStep, type CutCall } from '../shared/queued-interrupt'

type Outcome = Pick<CutCall, 'ran' | 'answer'>
const calls = new Map<string, Outcome>()
const KEEP = 300
/** Per chat: whether every one of its run's calls came with an id. One without, and "no record" proves nothing. */
const allWithId = new Map<string, boolean>()

/** The id Claude gave this call, from the request's `_meta`. */
function callId(extra: unknown): string | undefined {
  const id = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta?.['claudecode/toolUseId']
  return typeof id === 'string' && id ? id : undefined
}

/** Run a tool's handler and remember that it began and what it answered. `h`: the handler's arguments. */
export async function noteActing<T>(
  chatId: string | null,
  tool: string,
  h: unknown[],
  run: () => Promise<T>
): Promise<T> {
  const id = callId(h[h.length - 1])
  // Claude itself makes this one, not the agent: it says nothing about the agent's calls.
  if (chatId && tool !== 'permission_prompt') allWithId.set(chatId, !!id && allWithId.get(chatId) !== false)
  if (!id || !isActingStep(tool)) return run()
  const call: Outcome = { ran: 'began' }
  calls.set(id, call)
  if (calls.size > KEEP) calls.delete(calls.keys().next().value as string)
  try {
    const out = await run()
    const said = out as { isError?: boolean; content?: { text?: string }[] } | undefined
    call.answer = (Array.isArray(said?.content) ? said.content.map((p) => p.text ?? '').join(' ') : '').slice(0, 300) || 'done'
    call.ran = said?.isError ? 'failed' : 'done'
    return out
  } catch (e) {
    call.answer = (e instanceof Error ? e.message : String(e)).slice(0, 300)
    call.ran = 'failed'
    throw e
  }
}

/** A new run may be another agent's (a chat moved from Codex to Claude): nothing is known of its calls yet. */
export const forgetCallIds = (chatId: string): void => void allWithId.delete(chatId)

/** What became of this chat's call `id`. "Never ran" is said only when its calls are known to bring their id. */
export const actingCall = (chatId: string | undefined, id: string): Outcome =>
  calls.get(id) ?? { ran: chatId && allWithId.get(chatId) ? 'never' : 'unknown' }
