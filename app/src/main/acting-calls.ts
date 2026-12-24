/**
 * Which of a Conductor's calls on its agents really ran. Superagent does them itself (mcp.ts) and
 * finishes one even when the Claude that asked is cut, while Claude then reads "rejected". So when a
 * turn is cut, main tells the Conductor from here what went out and what never started (cutStepNote),
 * and an order is neither lost nor sent twice. Kept by the tool call's id, which Claude sends along.
 */
import { isActingStep } from '../shared/queued-interrupt'

interface Acting {
  answer?: string
}
const calls = new Map<string, Acting>()
const KEEP = 300

/** The id Claude gave this call, from the request's `_meta`. */
function callId(extra: unknown): string | undefined {
  const id = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta?.['claudecode/toolUseId']
  return typeof id === 'string' && id ? id : undefined
}

/** Run a tool's handler and remember that it began and what it answered. `h`: the handler's arguments. */
export async function noteActing<T>(tool: string, h: unknown[], run: () => Promise<T>): Promise<T> {
  const id = isActingStep(tool) ? callId(h[h.length - 1]) : undefined
  if (!id) return run()
  const call: Acting = {}
  calls.set(id, call)
  if (calls.size > KEEP) calls.delete(calls.keys().next().value as string)
  try {
    const out = await run()
    const parts = (out as { content?: { text?: string }[] } | undefined)?.content
    call.answer = (Array.isArray(parts) ? parts.map((p) => p.text ?? '').join(' ') : '').slice(0, 300) || 'done'
    return out
  } catch (e) {
    call.answer = `failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300)
    throw e
  }
}

export const actingCall = (id: string): Acting | undefined => calls.get(id)
