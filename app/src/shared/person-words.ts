import { matchMemory, matchWords, type MemoryRow } from './conductor-state-block'

/**
 * What a brief to an agent must carry so the agent hears the PERSON, not Main's paraphrase
 * (2026-12-10, wepush transcripts: "put ticket number for creator discovery session!!!!!!",
 * "i want it for test ingenia for fuck sake", "I siad creator discovery and wrapped only!",
 * "FIX IT DO NOT MAKE THIS KIND OF MISTAE AGAIN": each time the brief Main wrote had softened,
 * reordered or widened what was said). Pure; conductor-tools applies it in `guardDelegation`.
 */

const MAX_EACH = 1200
const MAX_ALL = 2400

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()

/** Words with no content of their own: a bare yes/ok/go carries nothing to quote. */
const BARE = /^(?:yes+|yep|yeah|ok(?:ay)?|go|go ahead|do it|sure|alright|thanks?|please|continue|no|nope)[\s.!?]*$/i

/**
 * Which of the person's pending messages this brief serves: those sharing a word (or a ticket id)
 * with it; else the latest. Bare acknowledgements are never quoted. Oldest first.
 */
export function pickPersonWords(messages: string[], brief: string): string[] {
  const real = messages.map((m) => m.trim()).filter((m) => m && !BARE.test(m))
  if (!real.length) return []
  if (real.length === 1) return real
  const bw = new Set(matchWords(brief))
  const related = real.filter((m) => matchWords(m).some((w) => bw.has(w)))
  return related.length ? related : [real[real.length - 1]]
}

/**
 * A priority change in the person's own words: "PRIORITY", "drop X", "do this first", "stop doing
 * X", "instead", "right now", "before anything else". Returns the matching words, or null.
 */
export function priorityChange(words: string): string | null {
  const m =
    /\b(priority|drop (?:the |that |this |everything|all)|drop it|stop (?:doing|working|the)|forget (?:about )?(?:the|that|this)|do (?:this|that|it) first|first of all|before anything|right now|urgent(?:ly)?|asap|instead of|not now)\b/i.exec(
      words
    )
  return m ? m[0] : null
}

/** One message's words, trimmed to a block quote. */
function quoted(m: string): string {
  const t = m.length > MAX_EACH ? `${m.slice(0, MAX_EACH)}…` : m
  return t
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')
}

/**
 * The brief with the person's own words at the top (verbatim, block-quoted), and a priority change
 * as its very first line. Nothing is added when the person's words are already in the brief
 * (quoted whole), or when they wrote nothing this turn (a notice, a heartbeat).
 */
export function withPersonWords(brief: string, personMessages: string[]): string {
  const picked = pickPersonWords(personMessages, brief)
  if (!picked.length) return brief
  const have = norm(brief)
  const fresh = picked.filter((m) => m.length < 12 || !have.includes(norm(m).slice(0, 200)))
  if (!fresh.length) return withPriority(brief, picked)
  let used = 0
  const blocks: string[] = []
  for (const m of fresh) {
    if (used >= MAX_ALL) break
    blocks.push(quoted(m))
    used += Math.min(m.length, MAX_EACH)
  }
  const head =
    "The person's own words (verbatim). If this brief and their words differ, their words win:\n" +
    blocks.join('\n')
  return withPriority(`${head}\n\n${brief}`, picked)
}

/** A priority change goes first: "PRIORITY from the person: …. Do this before anything else." */
function withPriority(text: string, picked: string[]): string {
  const hit = picked.map((m) => ({ m, p: priorityChange(m) })).find((x) => x.p)
  if (!hit) return text
  const first = hit.m.replace(/\s+/g, ' ').trim()
  const line = `PRIORITY CHANGE from the person: "${first.length > 300 ? first.slice(0, 300) + '…' : first}". Do this first: set aside whatever else you were doing, and say in your first reply what you set aside.`
  return text.startsWith('PRIORITY CHANGE from the person') ? text : `${line}\n\n${text}`
}

// ---- the acceptance check ----------------------------------------------------------------------

/** A release, deploy, submit or merge to a live branch: the brief must carry how success is read. */
export function isReleaseWork(text: string): boolean {
  return /\b(release|releas(?:e|ing)d?|deploy(?:ed|ing|ment)?|ship(?:ped|ping)?|go live|goes live|rollout|roll out|testflight|app store|submit(?:ted)? (?:to|for)|tag(?:ged)?\b.*\b(?:rc|v\d)|\brc\d+\b|merge (?:it |this |that )?(?:to|into) main|prod(?:uction)?\b)/i.test(
    text
  )
}

export const ACCEPTANCE_BRIEF =
  "Acceptance check (required before you report success): from the person's own words above, name the observable result they expect (a count, a number on the live page, a screen, a flow), run that check on the environment you changed, and put its actual result FIRST in your report as \"Check: <what> = <result>\". If the result does not match what the person said they expect, do not release further: report the gap. If you cannot derive a check from their words, ask before releasing. Before a release or submission, list what it carries beyond the scope the person named (commits since the last release, other features in the build) and ask about every extra; never ship something they did not ask for."

// ---- saved decisions on the topic --------------------------------------------------------------

const when = (t: number): string => {
  try {
    return new Date(t).toISOString().slice(0, 10)
  } catch {
    return ''
  }
}

/**
 * The person's saved decisions and preferences on the brief's topic, newest first, for the agent:
 * "re-read before acting". Two decisions that disagree are both shown with their dates, so the
 * agent (and Main) see the conflict instead of acting on whichever was found first.
 */
export function decisionsOnTopic(rows: MemoryRow[], brief: string, max = 4): string {
  const decisions = rows.filter((r) => r.kind === 'decision' || r.kind === 'preference')
  const hit = matchMemory(decisions, brief, max + 2)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max)
  if (!hit.length) return ''
  const lines = hit.map(
    (r) => `- ${when(r.updatedAt)} ${r.key}: ${r.text.replace(/\s+/g, ' ').trim().slice(0, 420)}`
  )
  return (
    "Saved decisions of the person on this topic (newest first). Follow them. If this brief or your plan contradicts one, or two of them disagree, say so in your first reply instead of picking:\n" +
    lines.join('\n')
  )
}

/**
 * When Main saves a decision, the older entries of the topic it may overlap (a shared key word, or
 * 3+ shared content words): the answer to `conductor_remember` names them so a contradiction is
 * seen the moment it is written (wepush 2026-12-07 "list only creators with covers" vs 2026-12-04
 * "show all Harvester creators": both stood, and v8.13.16 shipped the older reading).
 */
export function overlappingDecisions(
  rows: MemoryRow[],
  key: string,
  text: string,
  max = 3
): MemoryRow[] {
  const mine = new Set(matchWords(`${key} ${text}`))
  const keyWords = new Set(matchWords(key))
  const scored: { r: MemoryRow; n: number }[] = []
  for (const r of rows) {
    if (r.key.toLowerCase() === key.toLowerCase()) continue
    if (r.kind !== 'decision' && r.kind !== 'preference') continue
    const theirs = matchWords(`${r.key} ${r.text}`)
    const n = theirs.filter((w) => mine.has(w)).length
    const shareKey = matchWords(r.key).some((w) => keyWords.has(w))
    if (n >= 3 || (shareKey && n >= 2)) scored.push({ r, n })
  }
  return scored
    .sort((a, b) => b.n - a.n || b.r.updatedAt - a.r.updatedAt)
    .slice(0, max)
    .map((s) => s.r)
}

export function overlapNote(rows: MemoryRow[]): string {
  if (!rows.length) return ''
  return (
    ' Check these saved decisions on the same topic. If the new one contradicts an older one, conductor_forget the older one or write down how they fit (the newest word of the person wins), and never let both stand:\n' +
    rows.map((r) => `- ${when(r.updatedAt)} ${r.key}: ${r.text.replace(/\s+/g, ' ').slice(0, 240)}`).join('\n')
  )
}
