/**
 * A technical question in plain words (2027-01-01, "Summarise the decision to be made if its technical please").
 * The agent that asks writes it itself, as `plain` in its ask block: it knows what the choice means. The decision
 * card shows it first and ALWAYS the question as it was written under it. It is the agent's text, never
 * Superagent's, and information only: nothing reads it to answer, sort or name a question. The risk checks read it
 * too, and it can only add a risk: a harmless summary never makes a risky question harmless.
 */
import type { ChoiceSpec } from './ask-block'

export const PLAIN_MAX = 400

const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' })

/** At most `max` UTF-16 units with the "…", never cut inside an emoji or a letter with its accents. */
function cutWhole(t: string, max: number): string {
  if (t.length <= max) return t
  let end = 0
  for (const g of GRAPHEMES.segment(t.slice(0, max * 2))) {
    if (g.index + g.segment.length > max - 1) break
    end = g.index + g.segment.length
  }
  return t.slice(0, end).trimEnd() + '…'
}

/**
 * The summary as it may be shown: one run of plain text with no control, invisible or direction-turning characters, and
 * at most PLAIN_MAX long; undefined when there is none. `textSpec` and the card both read it with this.
 */
export function plainOf(spec: { plain?: unknown; question?: unknown } | null | undefined): string | undefined {
  if (typeof spec?.plain !== 'string') return undefined
  const t = spec.plain
    .slice(0, 4000)
    // U+2800 is a blank that counts as a sign; U+FE0F only colours the emoji before it.
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s\u2800]+/gu, ' ')
    .replace(/[\p{Cf}\p{Cs}]|(?!\uFE0F)\p{DI}/gu, '')
    // Two accents on a letter are writing, hundreds are a smear over the card.
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/`+|\*\*+/g, '')
    .replace(/ {2,}/g, ' ')
    .trim()
  // Without a question there is nothing it would say in plain words; the same words twice help nobody.
  const q = typeof spec.question === 'string' ? spec.question.replace(/\s+/g, ' ').trim() : ''
  if (!/[\p{L}\p{N}]/u.test(t) || !q || t.toLowerCase() === q.toLowerCase()) return undefined
  return cutWhole(t, PLAIN_MAX)
}

/** How an agent writes it: a part of every rule that tells one how to ask. */
export const PLAIN_RULE =
  'When a question is technical (code, git, servers, databases, build tools), add "plain" to the ask: ' +
  'one to three short sentences (400 characters at most) for somebody who does not read code: what is decided, what each choice means for them, which one you recommend, what cannot be undone. ' +
  'No code names, commands, files, ids or links in it. It replaces nothing: question and choices still say exactly what you will do.'

/** Things only somebody who reads code knows: a command or name in backticks, a path, a commit, a flag, a code name, git's own words. */
const TECHNICAL = [
  /`[^`]+`/,
  /(?:^|\s)(?:(?:~|\.{1,2})?\/|(?:src|app|lib|api|tests?|packages|docs|scripts|feat|fix|origin)\/)[\w.-]+/,
  /\b[\w-]+\.(?:tsx?|jsx?|mjs|cjs|swift|py|go|rs|sql|ya?ml|json|css|sh|toml|kt|java)\b/,
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/,
  /(?:^|\s)--[a-z][\w-]+/,
  /\b[a-z]+[A-Z]\w+\(|\b[a-z]+_[a-z]+_?\w*\b/,
  /\b(?:rebase|cherry-?pick|force-?push|squash (?:and |the )?(?:merge|commits?)|schema|migration|endpoint|refactor|mutex|idempotent|websocket|middleware|webhook|foreign key|race condition|cron ?job|kubernetes|docker|nginx|redis|postgres|sqlite)\b/i
]

/** Whether a question likely needs its summary: only to remind the agent that asks, never to change what is shown. */
export function looksTechnical(spec: Pick<ChoiceSpec, 'question' | 'options' | 'next'>): boolean {
  const all = [spec.question ?? '', spec.next ?? '', ...spec.options.flatMap((o) => [o.label, o.hint ?? ''])]
    .join('\n')
    .replace(/https?:\/\/\S+/g, ' ')
  return TECHNICAL.some((re) => re.test(all))
}

/** What agent_status answers, once for a question, when it looks technical and has no summary. */
export const PLAIN_MISSING =
  'Recorded. This question looks technical and has no "plain": the person may not read code. If that is so, call agent_status once more with the same ask, word for word, plus "plain" ' +
  '(one to three short sentences: what is decided, what each choice means for them, which one you recommend, what cannot be undone). If the question is clear to anyone as it is, end your turn now.'
