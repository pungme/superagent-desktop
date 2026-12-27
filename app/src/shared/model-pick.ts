/**
 * The Conductor's `conductor_set_model`: a model named loosely ("fable", "opus",
 * "sonnet 5.5", "gemini neon high", "default") → the exact id the agent's header
 * picker offers for it. The list is the picker's own (the CLI's line-up), so the
 * tool can never set a model the picker would not show.
 */
export interface PickableModel {
  /** What the picker stores; '' is Default (no --model, the CLI picks). */
  id: string
  label: string
  hint: string
  older?: boolean
}

export type ModelPick =
  | { ok: true; id: string; label: string }
  | { ok: false; error: string; valid: string[] }

const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const isEffort = (hint: string): boolean => EFFORTS.includes(hint.trim().toLowerCase())

/** "Sonnet 5.5" / "sonnet-5-5" / "claude-sonnet-5-5" → "sonnet 5 5". */
function words(s: string): string {
  return s
    .toLowerCase()
    .replace(/\[1m\]/g, ' 1m ')
    .replace(/\bclaude\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** How the list of valid models names an option. */
export function pickLabel(m: PickableModel): string {
  if (!m.id) return 'default'
  const effort = isEffort(m.hint) ? ` ${m.hint.trim().toLowerCase()}` : ''
  return `${m.label}${effort} (${m.id})`
}

function labelOf(o: PickableModel): string {
  return isEffort(o.hint) ? `${o.label} · ${o.hint.trim()}` : o.label
}

/**
 * Resolve `wanted` against `options`. Order: Default; the exact id; the exact label
 * (with an effort for a line-up that lists one model per effort); then every word
 * of the ask found in the option's label or id, current versions before older ones.
 * An ask that fits two different current models is refused with the matches.
 */
export function resolveModel(wanted: string, options: readonly PickableModel[]): ModelPick {
  const valid = options.map(pickLabel)
  const w = wanted.trim()
  const fail = (error: string): ModelPick => ({ ok: false, error, valid })
  if (!w) return fail('Name a model.')
  // Superagent's own Auto, where the list has it (Claude); elsewhere "auto" means Default.
  const auto = /^auto(matic)?$/i.test(w) ? options.find((o) => o.id === 'auto') : undefined
  if (auto) return { ok: true, id: auto.id, label: auto.label }
  if (/^(default|auto|recommended|the default)$/i.test(w)) {
    return options.some((o) => o.id === '')
      ? { ok: true, id: '', label: 'Default' }
      : fail('This agent has no Default entry.')
  }
  const exact = options.find((o) => o.id && o.id.toLowerCase() === w.toLowerCase())
  if (exact) return { ok: true, id: exact.id, label: labelOf(exact) }

  // An effort at the end ("gemini neon high") picks that row of a per-effort line-up.
  let ask = words(w)
  let effort: string | null = null
  const lastWord = ask.split(' ').pop() ?? ''
  if (EFFORTS.includes(lastWord) && ask.includes(' ')) {
    effort = lastWord
    ask = ask.slice(0, -lastWord.length).trim()
  }
  const real = options.filter(
    (o) => o.id && (effort === null || (isEffort(o.hint) && o.hint.trim().toLowerCase() === effort))
  )
  const askWords = ask.split(' ').filter(Boolean)
  const byLabel = real.filter((o) => words(o.label) === ask)
  const byWords = real.filter((o) => {
    const h = `${words(o.label)} ${words(o.id)}`.split(' ')
    return askWords.every((a) => h.includes(a))
  })
  const pool = byLabel.length ? byLabel : byWords
  if (!pool.length) return fail(`No model "${wanted}" for this agent.`)
  // Current versions first: "opus" is today's Opus, not Opus 4.6.
  const current = pool.filter((o) => !o.older)
  const chosen = current.length ? current : pool
  const distinct = [...new Set(chosen.map((o) => o.label))]
  if (distinct.length > 1) return fail(`"${wanted}" fits ${distinct.join(', ')}; say which.`)
  if (chosen.length > 1 && effort === null && chosen.some((o) => isEffort(o.hint)))
    return fail(
      `${chosen[0].label} comes in ${chosen.map((o) => o.hint.trim().toLowerCase()).join(', ')}; say which effort.`
    )
  // The short alias ("opus") over a dated id for the same model.
  const pick = [...chosen].sort((a, b) => a.id.length - b.id.length)[0]
  return { ok: true, id: pick.id, label: labelOf(pick) }
}
