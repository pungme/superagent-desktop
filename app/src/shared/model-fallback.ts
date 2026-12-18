/**
 * What a chat falls back to when its model's allowance runs out (or the model
 * is overloaded, retired, blocked): the next one down on the same account,
 * which costs nothing to move to — no second subscription, no re-read of the
 * conversation. Only when the whole account is out does the chat change
 * accounts (main/accounts.ts).
 *
 * The CLI does the falling back itself, per turn, and tries the first choice
 * again on the next one. Each switch re-writes the whole conversation into the
 * other model's cache (token audit 2026-12-18: 340 switches a week in the Mains,
 * ~$1 a switch), so Superagent pins a session to the model it fell back to for
 * an hour (`FALLBACK_PIN_MS`, the CLI's `set_model`), then tries the first choice
 * again once. A restart or the person's pick starts on the first choice at once.
 *
 * Shared between main and renderer, so no Electron or Node imports.
 */

/** The `--fallback-model` for a chat's model; null where there is nothing sensible below it. */
export function fallbackModelFor(model: string | null | undefined): string | null {
  const m = (model ?? '').toLowerCase()
  // Default: the CLI picks (Fable, where the account has it), Opus behind it.
  if (!m || m === 'default') return 'opus'
  if (m.includes('opus')) return 'sonnet'
  // Below Sonnet the step down is too far to take without being asked.
  if (m.includes('sonnet') || m.includes('haiku')) return null
  return 'opus'
}

/** "claude-fable-5-1[1m]" → "fable"; null for Default or a model that is not Claude's. */
export function modelFamily(id: string | null | undefined): string | null {
  return /(fable|mythos|opus|sonnet|haiku)/i.exec(id ?? '')?.[1].toLowerCase() ?? null
}

/** "claude-fable-5-1[1m]" → "Fable 5.1", "opus" → "Opus". */
export function prettyModel(id: string): string {
  const m = /(fable|mythos|opus|sonnet|haiku)(?:-(\d+)(?:-(\d{1,2}))?(?!\d))?/i.exec(id)
  if (!m) return id
  const family = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()
  if (!m[2]) return family
  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

/** The CLI's `system`/`model_fallback` event, if this is one. */
export function modelFallbackFrom(
  event: Record<string, unknown>
): { original: string; fallback: string; trigger: string } | null {
  if (event.type !== 'system' || event.subtype !== 'model_fallback') return null
  const original = typeof event.original_model === 'string' ? event.original_model : ''
  const fallback = typeof event.fallback_model === 'string' ? event.fallback_model : ''
  if (!fallback) return null
  return { original, fallback, trigger: typeof event.trigger === 'string' ? event.trigger : '' }
}

/**
 * A chat on Default restarts a lot: its process stops when idle, and a Conductor's Main restarts on
 * whichever account has the most room, where Default may be Opus on one and Sonnet on the other.
 * Each change of model re-writes the whole conversation into the other model's cache (real data,
 * 11-18 Dec: the first turn after a 5-60 min pause costs $0.18 on the same model and $1.09 on
 * another; 306 switches in the Mains in a week). So a chat on Default starts on the model its last
 * run used while that cache is warm (`MODEL_HOLD_IDLE_MS` since its last turn), for at most
 * `MODEL_HOLD_MAX_MS`; then its pick decides again. An app restart or the person's pick of a model
 * ends it at once. Replay on the same week: 306 switches → 77.
 */
export const MODEL_HOLD_IDLE_MS = 60 * 60_000
export const MODEL_HOLD_MAX_MS = 3 * 3_600_000

export interface ModelHold {
  /** The model its last run used (system/init's id). */
  model: string
  /** When it started on that model. */
  since: number
  /** When its last turn ended (or it started). */
  lastTurn: number
}

/** The model to start a chat on Default with, or null: its pick (Default) decides. */
export function heldModel(h: ModelHold | null | undefined, now: number): string | null {
  if (!h || !modelFamily(h.model)) return null
  if (now - h.lastTurn >= MODEL_HOLD_IDLE_MS) return null
  if (now - h.since >= MODEL_HOLD_MAX_MS) return null
  return h.model
}

/** A run of a chat on Default reported its model: the hold it leaves behind. */
export function holdAfterInit(
  h: ModelHold | null | undefined,
  model: string,
  now: number
): ModelHold | null {
  if (!modelFamily(model)) return null
  if (h && h.model === model && heldModel(h, now)) return { ...h, lastTurn: now }
  return { model, since: now, lastTurn: now }
}

/** How long a session stays on the model it fell back to before trying its first choice again. */
export const FALLBACK_PIN_MS = 60 * 60_000

/** A session held on its fallback model: what it runs, what it started on, until when. */
export interface FallbackPin {
  model: string
  original: string
  until: number
}

/**
 * The CLI fell back mid-session: the pin to set (send `set_model` with its
 * model), or null when the session is already held there (the same family,
 * e.g. "opus" fell back to "opus" because the pin made it both) and nothing
 * should be sent. `startedWith` is the --model the session was started on.
 */
export function pinAfterFallback(
  cur: FallbackPin | null | undefined,
  f: { original: string; fallback: string; trigger?: string },
  startedWith: string,
  now: number
): FallbackPin | null {
  const to = modelFamily(f.fallback)
  if (!f.fallback || !to) return null
  if (cur && modelFamily(cur.model) === to) return null
  // Nothing to hold when it "fell back" to the model it already asked for.
  if (!cur && to === modelFamily(f.original) && to === modelFamily(startedWith)) return null
  return { model: f.fallback, original: cur?.original ?? startedWith, until: now + FALLBACK_PIN_MS }
}

/**
 * Before a message goes in between turns: the pin is over, so the session goes
 * back to the model it started on (`set_model`; "default" = no model named).
 * Never mid-turn: a switch inside a turn is one more cache re-write.
 */
export function pinOver(
  pin: FallbackPin | null | undefined,
  now: number,
  inTurn: boolean
): boolean {
  return !!pin && !inTurn && now >= pin.until
}

/** One line for the chat: what happened and what it is running on now. */
export function fallbackNotice(
  f: { original: string; fallback: string; trigger: string },
  pinnedMs?: number
): string {
  const from = f.original ? prettyModel(f.original) : 'The model'
  const to = prettyModel(f.fallback)
  const why =
    f.trigger === 'usage_limit'
      ? 'has used up its allowance for now'
      : f.trigger === 'overloaded' || f.trigger === 'server_error'
        ? 'is overloaded right now'
        : f.trigger === 'model_not_found' || f.trigger === 'model_blocked'
          ? "isn't available"
          : f.trigger === 'permission_denied'
            ? "isn't on this account"
            : "isn't available right now (its allowance may be used up)"
  if (pinnedMs && pinnedMs > 0) {
    const mins = Math.round(pinnedMs / 60_000)
    const span =
      mins >= 60 && mins % 60 === 0
        ? mins === 60
          ? 'the next hour'
          : `${mins / 60} hours`
        : `${mins} minutes`
    return `↻ ${from} ${why} — continuing on ${to}. It stays on ${to} for ${span}, then tries ${from} again (or now, if you pick it).`
  }
  return `↻ ${from} ${why} — continuing on ${to}. It goes back to ${from} as soon as it can.`
}

/**
 * The model a chat runs on is not the one picked: its allowance ran out, or it
 * was overloaded, and a lower one took over. Compared by family (Fable, Opus…):
 * "opus[1m]" and "claude-opus-5-5" are the same pick. null when they agree, or
 * when either is not one of Claude's (Default, Codex's models).
 */
export function modelShift(
  picked: string | null | undefined,
  running: string | null | undefined
): { picked: string; running: string } | null {
  const a = modelFamily(picked)
  const b = modelFamily(running)
  if (!a || !b || a === b) return null
  return { picked: prettyModel(picked as string), running: prettyModel(running as string) }
}
