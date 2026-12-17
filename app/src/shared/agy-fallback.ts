/**
 * Antigravity's quotas are pooled by model family (`agy -p /usage`):
 *
 *  - `gemini`: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator
 *    (Neon / Carbon) all share one weekly + 5-hour quota pool.
 *  - `3p`: Claude Opus 5.5, Claude Sonnet 5.5, and GPT-OSS models all share a
 *    second weekly + 5-hour quota pool.
 *
 * When the current pool is exhausted, Superagent jumps straight to an available
 * model in another pool on the same account (preserving the conversation and
 * matching effort where possible) instead of burning retries inside the same
 * exhausted pool or prematurely evicting the chat to another provider.
 *
 * Pure: no Electron, no Node.
 */
const EFFORT = /-(minimal|low|medium|high|xhigh|max)$/i

/** Upper bound on same-provider fallback hops per turn chain so routing can never cycle. */
export const MAX_AGY_FALLBACK_HOPS = 3

/** "gemini-4-neon-high" → "gemini-4-neon". */
export function agyGroup(id: string): string {
  return id.replace(EFFORT, '')
}

/**
 * The shared quota pool a model draws from, matching `agy -p /usage`:
 * Gemini + Orchestrator share `'gemini'`; Claude + GPT share `'3p'`.
 * Any future unknown vendor falls back to its own `agyGroup`.
 */
export function agyQuotaPool(id: string): string {
  const s = id.trim().toLowerCase()
  if (/^gemini(?:$|-)/.test(s) || s.includes('orchestrator')) return 'gemini'
  if (/^(?:claude|gpt)(?:$|-)/.test(s)) return '3p'
  return agyGroup(s)
}

function effortOf(id: string): string {
  return EFFORT.exec(id)?.[1]?.toLowerCase() ?? ''
}

/**
 * The model to move to when `current`'s quota pool is out: the first model in
 * the account's `lineUp` from a DIFFERENT quota pool that is not out itself,
 * matching `current`'s effort tier where that model offers it. Null when every
 * other pool in `lineUp` is out too (or `lineUp` has no other pool).
 */
export function agyFallback(
  current: string,
  lineUp: string[],
  isPoolOut: (pool: string) => boolean
): string | null {
  const fromPool = agyQuotaPool(current)
  const effort = effortOf(current)
  let targetGroup: string | null = null
  for (const id of lineUp) {
    const pool = agyQuotaPool(id)
    if (pool !== fromPool && !isPoolOut(pool)) {
      targetGroup = agyGroup(id)
      break
    }
  }
  if (!targetGroup) return null
  const inGroup = lineUp.filter((id) => agyGroup(id) === targetGroup)
  return inGroup.find((id) => effortOf(id) === effort) ?? inGroup[0]
}

/**
 * The model an Antigravity session starts on: what the chat picked, unless its
 * quota pool is out — then the first available model in another pool.
 *
 * `picked` undefined means Default. Because `agy`'s `init` event omits `model`,
 * `defaultModel` is often undefined; `lineUp[0]` stands in as the account's
 * default so Default chats actually switch to an explicit `--model` fallback
 * instead of restarting on the same exhausted default.
 */
export function agyRunModel(
  picked: string | undefined,
  defaultModel: string | undefined,
  lineUp: string[],
  isPoolOut: (pool: string) => boolean
): string | undefined {
  const actual = picked ?? defaultModel ?? lineUp[0]
  if (!actual || !isPoolOut(agyQuotaPool(actual))) return picked
  return agyFallback(actual, lineUp, isPoolOut) ?? picked
}

/**
 * Whether an Antigravity chat is running on a fallback model rather than what
 * was picked (or Default), for the composer's Model pill.
 */
export function agyModelShift(
  picked: string | null | undefined,
  running: string | null | undefined,
  defaultModel: string | null | undefined,
  labelOf: (id: string) => string
): { picked: string; running: string } | null {
  if (!running) return null
  if (picked) {
    if (agyGroup(picked) === agyGroup(running)) return null
    return { picked: labelOf(picked), running: labelOf(running) }
  }
  if (defaultModel && agyQuotaPool(defaultModel) !== agyQuotaPool(running)) {
    return { picked: 'Default', running: labelOf(running) }
  }
  return null
}
