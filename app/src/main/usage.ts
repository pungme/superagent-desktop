/**
 * How much of an account's allowance is used, in the words Settings shows:
 * "5-hour 48%, resets 6 PM", "Weekly 86%, resets Mon".
 *
 * Read from three places, all of them the CLIs' own numbers:
 *
 *  - Claude reports its windows on every turn (`rate_limit_event`, whose
 *    `unifiedWindows` carry utilization 0–1 per window). Every account, a
 *    setup-token one included, so a chat keeps its account's numbers current.
 *  - Claude's login can also be asked outright, the way `/usage` does
 *    (`/api/oauth/usage`, utilization 0–100) — which is what Settings does on
 *    opening, so the numbers are there before any chat has run.
 *  - Codex answers `account/rateLimits/read`, and sends the same shape as
 *    `account/rateLimits/updated` while a chat runs: a primary and secondary
 *    window, each with its length in minutes and a percent used.
 *
 *  - A Claude account added by token cannot be asked that way, so it is sent
 *    one message of one token and its answer's rate-limit headers are read.
 *
 * Nothing here reaches the network or a CLI; accounts.ts does that.
 */

export interface UsageWindow {
  /** "5-hour", "Weekly", "Weekly Opus". */
  label: string
  /**
   * Set when the window is one model's own allowance ("fable"), not the
   * account's: running it out moves a chat to the next model down, so it is
   * shown but does not make the account full.
   */
  model?: string
  /**
   * Shared model-group quota pool (Antigravity: `'gemini'`, `'3p'`). Models in
   * the same pool share these windows; the account is only out when EVERY pool
   * is exhausted.
   */
  pool?: string
  /** 0–100, rounded. */
  percent: number
  /** Epoch ms when the window starts over, if known. */
  resetsAt: number | null
}

export interface Usage {
  /** Both Codex windows were explicitly reported, including removed (null) windows. */
  complete?: boolean
  windows: UsageWindow[]
  /**
   * Claude's extra usage (credits bought on claude.ai): true when it is on and has credit left,
   * so a full window does not stop the account, the turns are paid from the credits; false when
   * Anthropic said it is off or used up; absent when nothing was said (2026-12-18, the person:
   * "the app should be able to use the model when using credit"; a chat on admin@ at 100% with
   * credits was held until the weekly reset without being tried).
   */
  credits?: boolean
  /** Epoch ms the numbers were read. */
  at: number
}

const CLAUDE_WINDOWS: [key: string, label: string, model?: string][] = [
  ['five_hour', '5-hour'],
  ['seven_day', 'Weekly'],
  ['seven_day_opus', 'Weekly Opus', 'opus'],
  ['seven_day_sonnet', 'Weekly Sonnet', 'sonnet'],
  // Fable's share of the week. Anthropic names it "overage included" (the
  // headers say `7d_oi`); /api/oauth/usage names the model in `limits`.
  ['seven_day_overage_included', 'Weekly Fable', 'fable']
]

/** A Claude window, with its model when it is one model's own. */
const claudeWindow = (
  label: string,
  model: string | undefined,
  percent: number,
  resetsAt: number | null
): UsageWindow => ({ label, percent: clampPercent(percent), resetsAt, ...(model ? { model } : {}) })

/** Seconds, milliseconds or an ISO date → epoch ms. */
function resetTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0)
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  if (typeof value === 'string') {
    const t = Date.parse(value)
    return Number.isFinite(t) ? t : null
  }
  return null
}

const clampPercent = (n: number): number => Math.max(0, Math.min(100, Math.round(n)))

/**
 * What a `rate_limit_info` (or the same words as headers) says about extra usage: on and paying
 * (`isUsingOverage`, or an `overageStatus` of allowed / allowed_warning), off or out (`rejected`),
 * or nothing. Real lines: `"overageStatus":"rejected","overageDisabledReason":"out_of_credits",
 * "isUsingOverage":false`.
 */
export function creditsFrom(overageStatus: unknown, inUse: unknown): boolean | undefined {
  if (inUse === true || inUse === 'true') return true
  if (overageStatus === 'allowed' || overageStatus === 'allowed_warning') return true
  if (overageStatus === 'rejected') return false
  return undefined
}

const withCredits = (u: Usage, credits: boolean | undefined): Usage =>
  credits === undefined ? u : { ...u, credits }

/** The windows of a Claude `rate_limit_event`, or null for any other event. */
export function usageFromClaudeEvent(
  event: Record<string, unknown>,
  now = Date.now()
): Usage | null {
  if (event.type !== 'rate_limit_event') return null
  const info = event.rate_limit_info as
    | {
        unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number } | undefined>
        utilization?: number
        resetsAt?: number
        rateLimitType?: string
        overageStatus?: string
        isUsingOverage?: boolean
      }
    | undefined
  if (!info) return null
  const credits = creditsFrom(info.overageStatus, info.isUsingOverage)
  const windows: UsageWindow[] = []
  for (const [key, label, model] of CLAUDE_WINDOWS) {
    const w = info.unifiedWindows?.[key]
    if (w && typeof w.utilization === 'number')
      windows.push(claudeWindow(label, model, w.utilization * 100, resetTime(w.resetsAt)))
  }
  // An older CLI names only the window it is warning about.
  if (!windows.length && typeof info.utilization === 'number') {
    const known = CLAUDE_WINDOWS.find(([k]) => k === info.rateLimitType)
    if (known)
      windows.push(
        claudeWindow(known[1], known[2], info.utilization * 100, resetTime(info.resetsAt))
      )
  }
  if (!windows.length && credits === undefined) return null
  return withCredits({ windows, at: now }, credits)
}

/** The answer of Claude's `/api/oauth/usage`. */
export function usageFromClaudeApi(body: unknown, now = Date.now()): Usage | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<
    string,
    { utilization?: number | null; resets_at?: string | null } | null
  >
  const windows: UsageWindow[] = []
  for (const [key, label, model] of CLAUDE_WINDOWS) {
    const w = b[key]
    if (w && typeof w.utilization === 'number')
      windows.push(claudeWindow(label, model, w.utilization, resetTime(w.resets_at)))
  }
  // A model's own week (Fable's, October 2026) is only in `limits`.
  const limits = (body as { limits?: unknown }).limits
  if (Array.isArray(limits))
    for (const l of limits as {
      kind?: string
      percent?: number
      resets_at?: string | null
      scope?: { model?: { display_name?: string | null } | null } | null
    }[]) {
      const name = l?.scope?.model?.display_name
      if (l?.kind !== 'weekly_scoped' || !name || typeof l.percent !== 'number') continue
      const label = `Weekly ${name}`
      if (windows.some((w) => w.label === label)) continue
      windows.push(claudeWindow(label, name.toLowerCase(), l.percent, resetTime(l.resets_at)))
    }
  // `extra_usage: { is_enabled, monthly_limit, used_credits, utilization }`: on, and not at
  // its monthly cap, means a full window is paid from the credits.
  const extra = (body as { extra_usage?: unknown }).extra_usage as
    { is_enabled?: boolean; utilization?: number | null } | null | undefined
  const credits =
    extra && typeof extra.is_enabled === 'boolean'
      ? extra.is_enabled && !(typeof extra.utilization === 'number' && extra.utilization >= 100)
      : undefined
  if (!windows.length && credits === undefined) return null
  return withCredits({ windows, at: now }, credits)
}

/**
 * The rate-limit headers Anthropic sends back with any message: the same
 * windows a `rate_limit_event` carries, as `anthropic-ratelimit-unified-5h-*`
 * and `-7d-*`. This is how a setup-token account is read without a chat
 * having run on it — `/api/oauth/usage` will not answer for such a token.
 */
export function usageFromClaudeHeaders(
  header: (name: string) => string | null | undefined,
  now = Date.now()
): Usage | null {
  const windows: UsageWindow[] = []
  // `7d_oi` only comes back on a Fable request.
  const keys: [key: string, label: string, model?: string][] = [
    ['5h', '5-hour'],
    ['7d', 'Weekly'],
    ['7d_oi', 'Weekly Fable', 'fable']
  ]
  for (const [key, label, model] of keys) {
    const used = Number(header(`anthropic-ratelimit-unified-${key}-utilization`))
    if (!header(`anthropic-ratelimit-unified-${key}-utilization`) || !Number.isFinite(used))
      continue
    windows.push(
      claudeWindow(
        label,
        model,
        used * 100,
        resetTime(Number(header(`anthropic-ratelimit-unified-${key}-reset`)))
      )
    )
  }
  const credits = creditsFrom(
    header('anthropic-ratelimit-unified-overage-status'),
    header('anthropic-ratelimit-unified-overage-in-use')
  )
  if (!windows.length && credits === undefined) return null
  return withCredits({ windows, at: now }, credits)
}

/** "5-hour" for 300 minutes, "Weekly" for 10080, "2-day" for 2880. */
function windowLabel(mins: unknown): string | null {
  if (typeof mins !== 'number' || mins <= 0) return null
  if (mins === 10080) return 'Weekly'
  if (mins % 1440 === 0) return `${mins / 1440}-day`
  if (mins % 60 === 0) return `${mins / 60}-hour`
  return `${mins}-minute`
}

/**
 * Codex's rate limits — the `rateLimits` of `account/rateLimits/read` or of an
 * `account/rateLimits/updated` notification.
 */
export function usageFromCodex(rateLimits: unknown, now = Date.now()): Usage | null {
  if (!rateLimits || typeof rateLimits !== 'object') return null
  const r = rateLimits as Record<
    string,
    { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null | undefined
  >
  const windows: UsageWindow[] = []
  for (const [key, fallback] of [
    ['primary', '5-hour'],
    ['secondary', 'Weekly']
  ] as const) {
    const w = r[key]
    if (w && typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent))
      windows.push({
        label: windowLabel(w.windowDurationMins) ?? fallback,
        percent: clampPercent(w.usedPercent),
        resetsAt: resetTime(w.resetsAt)
      })
  }
  const complete = ['primary', 'secondary'].every((key) => {
    const w = r[key]
    return w === null || (typeof w?.usedPercent === 'number' && Number.isFinite(w.usedPercent))
  })
  return windows.length || complete
    ? { windows, at: now, ...(complete ? { complete: true } : {}) }
    : null
}

/**
 * What the Claude/GPT group's limit covers, from the models agy lists in it
 * ("Models within this group: Claude Opus 5.5, Claude Sonnet 5.5" →
 * "Claude Opus & Sonnet"). Sonnet and Opus share one bucket; naming them
 * says so. "Claude/GPT" when agy lists nothing readable.
 */
function thirdPartyLabel(description: string | undefined): string {
  const list = /models within this group:\s*(.+)/i.exec(description ?? '')?.[1] ?? ''
  const kinds: string[] = []
  for (const m of list.matchAll(/claude\s+([a-z]+)/gi)) {
    const k = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()
    if (!kinds.includes(k)) kinds.push(k)
  }
  const gpt = /\bgpt/i.test(list)
  if (!kinds.length) return /claude/i.test(list) && !gpt ? 'Claude' : 'Claude/GPT'
  const claude =
    'Claude ' +
    (kinds.length === 1
      ? kinds[0]
      : `${kinds.slice(0, -1).join(', ')} & ${kinds[kinds.length - 1]}`)
  return gpt ? `${claude} / GPT` : claude
}

/**
 * Antigravity's `agy -p /usage --output-format json`: groups of models that
 * share a limit (Gemini; Claude and GPT), each with buckets that say how much
 * is left and when it refreshes. Answered from Google's quota service with no
 * model call, so it costs nothing to ask.
 */
export function usageFromAntigravity(out: unknown, now = Date.now()): Usage | null {
  const groups = (out as { command?: { data?: { groups?: unknown } } } | null)?.command?.data
    ?.groups
  if (!Array.isArray(groups)) return null
  const windows: UsageWindow[] = []
  for (const g of groups as { name?: string; description?: string; buckets?: unknown }[]) {
    if (!Array.isArray(g.buckets)) continue
    for (const b of g.buckets as {
      window?: string
      remaining_fraction?: number
      reset_time?: string
    }[]) {
      if (typeof b.remaining_fraction !== 'number') continue
      const isGemini = /gemini/i.test(g.name ?? '')
      const is3p = /claude|gpt/i.test(g.name ?? '')
      const who = isGemini ? 'Gemini' : is3p ? thirdPartyLabel(g.description) : (g.name ?? 'Models')
      const pool = isGemini
        ? 'gemini'
        : is3p
          ? '3p'
          : (g.name ?? 'models')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
      const span =
        b.window === 'weekly' ? 'weekly' : b.window === 'daily' ? 'daily' : (b.window ?? '')
      windows.push({
        label: span ? `${who} ${span}` : who,
        pool,
        percent: clampPercent((1 - b.remaining_fraction) * 100),
        resetsAt: resetTime(b.reset_time)
      })
    }
  }
  return windows.length ? { windows, at: now } : null
}
