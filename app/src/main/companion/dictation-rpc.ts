import { z } from 'zod'
import type { CleanupInput, CleanupResult } from '../../shared/dictation-cleanup'

/**
 * `dictation.cleanup` (companion `conductor: 8`): the phone sends what it heard,
 * the Mac tidies it with Claude Haiku on its own Claude accounts
 * (shared/dictation-cleanup.ts) and answers the text. The phone has no Claude
 * token of its own; only text crosses, never audio. Kept apart from rpc.ts so it
 * is tested on its own (the companion e2e needs a relay).
 */
export const dictationCleanupParams = z.object({
  raw: z.string().max(20_000),
  words: z.array(z.string().max(120)).max(200).optional(),
  before: z.string().max(4000).optional(),
  context: z.string().max(4000).optional()
})

export interface DictationRpcDeps {
  /** The Mac's setting "Clean up what I say" (kv `cove.dictation.cleanup`), '0' = off. */
  setting: () => string | undefined
  cleanup: (input: CleanupInput) => Promise<CleanupResult>
}

export type DictationRpcResult =
  | { ok: true; result: { text: string; cleaned: boolean } }
  | { ok: false; code: 'bad-params'; message: string }

export async function dictationCleanupRpc(
  params: unknown,
  deps: DictationRpcDeps
): Promise<DictationRpcResult> {
  const p = dictationCleanupParams.safeParse(params)
  if (!p.success) return { ok: false, code: 'bad-params', message: p.error.message }
  // Off on the Mac: the words come back as heard, and nothing is sent to Claude.
  if (deps.setting() === '0') return { ok: true, result: { text: p.data.raw, cleaned: false } }
  const r = await deps.cleanup(p.data)
  return { ok: true, result: { text: r.text, cleaned: r.cleaned } }
}
