/**
 * Claims Main makes without checking (wepush 2026-12-10: "#222 (the TikTok video fix) is done.
 * It's on main as 4d40f5c68 … I couldn't read git for it myself" and then "why is it not
 * working????"; "The dialog fix is on main and live" with the tool still saying 1 commit missing).
 * Pure: finds the sentences of Main's message that say an agent's work is done / fixed / live / on
 * main, so the turn prefix can ask Main to verify and correct before the next message.
 */

const AGENT_SRC = '(?:#\\d{2,}|\\b[A-Z]{2,6}-\\d+\\b)'
const agentRefs = (s: string): string[] => s.match(new RegExp(AGENT_SRC, 'g')) ?? []

/** A statement that something is finished, shipped or working. */
const CLAIM =
  /\b(?:is|are|was|were|now|already|has been|have been|got)\s+(?:\w+\s+){0,3}?(?:done|fixed|live|shipped|deployed|merged|released|resolved|finished|on (?:main|prod)|in prod|on production)\b|\b(?:fixed|shipped|deployed|merged)\s+(?:to|on|in|and)\b|\bworks now\b|\bfix(?:es)? (?:is|are) (?:on|in|live)\b/i

/** Words that make the sentence honest: not done, not checked, or only the agent's word. */
const HEDGE =
  /\b(?:not|isn['’]t|aren['’]t|wasn['’]t|hasn['’]t|haven['’]t|can['’]t|cannot|couldn['’]t|never|yet|unverified|not verified|per #?\d+['’]s own word|own word|according to|reports?|says?|claims?|if|once|when|until|before|after it|will|would|should|needs your go|waiting|still|partly|partially|almost|half|because|so it could|\d+ of \d+|(?:one|two|three|four|five|six|seven|eight|nine|ten) of|first (?:half|part|step))\b/i

export interface Claim {
  /** The agent the sentence names. */
  ref: string
  sentence: string
}

function sentences(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** The unhedged "X is done / fixed / live / on main" sentences that name an agent. */
export function claimsIn(text: string): Claim[] {
  const out: Claim[] = []
  for (const s of sentences(text)) {
    if (!CLAIM.test(s) || HEDGE.test(s)) continue
    const refs = agentRefs(s)
    if (!refs.length) continue
    for (const ref of new Set(refs)) out.push({ ref: ref.toLowerCase(), sentence: s.slice(0, 220) })
  }
  return out
}

/** A strong claim with no agent named ("The fix is live on prod."): unverified unless any check ran. */
export function bareClaimIn(text: string): string | null {
  for (const s of sentences(text)) {
    if (CLAIM.test(s) && !HEDGE.test(s) && !agentRefs(s).length) return s.slice(0, 220)
  }
  return null
}

/** `#109` or `WD-79`, in the form `claimsIn` uses. */
export const refKey = (ticket: number | null, key?: string | null): string[] => [
  ...(ticket != null ? [`#${ticket}`] : []),
  ...(key ? [key.toLowerCase()] : [])
]

/**
 * The note for Main's next turn about the claims it made without conductor_verify (`verified`: the
 * refs verified since its turn began). Empty when every claim was checked.
 */
export function unverifiedNote(
  text: string,
  verified: ReadonlySet<string>,
  anyVerifyRan: boolean
): string {
  const lines: string[] = []
  for (const c of claimsIn(text)) if (!verified.has(c.ref)) lines.push(`- ${c.ref}: "${c.sentence}"`)
  const bare = !anyVerifyRan ? bareClaimIn(text) : null
  if (bare) lines.push(`- (no agent named, no conductor_verify call): "${bare}"`)
  if (!lines.length) return ''
  return (
    'CHECK YOUR LAST MESSAGE: it said work was done, fixed, live or on main without a conductor_verify call for it in that turn:\n' +
    [...new Set(lines)].slice(0, 5).join('\n') +
    '\nCall conductor_verify now. If what it says differs from what you told the person, correct it to them in one line first ("I said #N was live; it is not: …"). When you report something verified, name what you verified in plain words ("I checked git", "the done check passed", the count, the screenshot), never a tool name; when you did not verify it, say "not verified".'
  )
}

/** Tool names are internals: `conductor_verify`, `inspect`-style calls never belong in a message to the person. */
const TOOL_NAME = /\bconductor_[a-z][a-z_]*\b/g

export function toolNamesIn(text: string): string[] {
  return [...new Set(text.match(TOOL_NAME) ?? [])]
}

/** A correction for Main when its message to the person named a tool; '' when clean. */
export function toolNameNote(text: string): string {
  const names = toolNamesIn(text)
  if (!names.length) return ''
  return (
    `CHECK YOUR LAST MESSAGE: it named an internal tool (${names.join(', ')}) to the person. They never see tool names. ` +
    'Say the same thing in plain words ("the done check", "I checked git"), and do not repeat the tool name.'
  )
}

const PLAIN: Record<string, string> = {
  conductor_verify: 'the done check',
  conductor_inspect_session: "the agent's report",
  conductor_recall: 'the earlier messages',
  conductor_send_to_session: 'a message to the agent',
  conductor_spawn_session: 'a new agent',
  conductor_promise: 'a reminder',
  conductor_watch: 'a watch',
  conductor_tidy: 'the clean-up'
}

/**
 * Last line of defence for text shown to the person: a tool name (in code formatting or not) is
 * replaced by what it means. The prompts say never to write one; this catches the slip.
 */
export function plainToolWords(text: string): string {
  if (!text.includes('conductor_')) return text
  return text.replace(/`?\bconductor_[a-z][a-z_]*\b`?/g, (m) => {
    const name = m.replace(/`/g, '')
    return PLAIN[name] ?? 'an internal check'
  })
}
