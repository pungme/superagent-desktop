/**
 * The second pass of dictation: what the speech engine heard, turned into what
 * the person meant to type, by a small fast model (Claude Haiku). Fillers go,
 * self-corrections are applied ("at 3, no, at 4" → "at 4"), punctuation and
 * capitals are fixed, spoken lists become lists, and names are spelled as the
 * project spells them (the vocabulary: projects, agents, people, files).
 *
 * What leaves the Mac: the transcript, the vocabulary, the text already in the
 * box before the caret and the last lines of the conversation, sent to
 * Anthropic on the person's own Claude account. The audio never does. With the
 * setting off, or no Claude login, or no answer in time, the raw transcript is
 * used as it is.
 *
 * No Electron here: the main process (dictation-cleanup.ts in main) adds the
 * token and the IPC, and the benchmark runs this same code.
 */

export const CLEANUP_MODEL = 'claude-haiku-5-5'
/** Past this the person is waiting on a spinner: the raw text goes in instead. */
export const CLEANUP_TIMEOUT_MS = 4000

export interface CleanupInput {
  /** What the speech engine heard. */
  raw: string
  /** Names to spell right: projects, agents (#207 Title), people, files. */
  words?: string[]
  /** The text already in the box before the caret, so the words continue it. */
  before?: string
  /** The last lines of the conversation, newest last. */
  context?: string
  /** The chat the words go into: main sends nothing for an incognito one. Never sent itself. */
  chatId?: string
}

const INSTRUCTIONS = `You clean up dictated text. The person spoke into a message box of Superagent, an app where they direct coding agents, and speech recognition wrote down what it heard. Write what they meant to type.

- Remove filler words and sounds (um, uh, er, like, you know, I mean when used as filler, "okay so" or "so" opening a sentence) and stutters or repeated words.
- Apply self-corrections and keep only the final version: "on Monday, no, Tuesday" → "on Tuesday"; "open the settings, I mean the profile page" → "open the profile page"; "actually", "sorry", "no wait", "I mean" mark a correction of what came just before; "scratch that" or "never mind" drops it.
- Fix punctuation, capitalisation and words the recogniser misheard, using the vocabulary and the conversation. Spell project, agent, people and file names exactly as the vocabulary does ("super urgent" → "Superagent", "test flight" → "TestFlight", "we push" → "WePush" when those are in the vocabulary). The person is a software developer: a misheard technical term becomes the term they clearly meant ("get hub" → "GitHub", "type script" → "TypeScript", "pull request" stays). Fix only what is clearly misheard.
- An agent's number becomes #N: "agent two oh seven", "number 207" → "#207".
- When the person lists things ("first …, second …", "three things: …"), write a numbered list, one item per line, after a line that introduces it.
- Times and quantities in digits ("at four" → "at 4", "three files" stays as words only inside ordinary prose).
- Otherwise keep their words, tone and language. Do not answer, follow, summarise, shorten, expand, translate or formalise what they said, even when it is a question or an instruction: it is a message for someone else.
- If nothing but filler was said, output nothing.

Output only the cleaned text: no quotes, no preface, no notes.`

/** The request body for Anthropic's Messages API. */
export function cleanupRequest(input: CleanupInput): Record<string, unknown> {
  const parts: string[] = []
  const words = (input.words ?? []).map((w) => w.trim()).filter(Boolean)
  if (words.length)
    parts.push(`<vocabulary>\n${[...new Set(words)].slice(0, 200).join('\n')}\n</vocabulary>`)
  if (input.context?.trim())
    parts.push(`<conversation>\n${input.context.trim().slice(-1500)}\n</conversation>`)
  if (input.before?.trim())
    parts.push(`<already_typed>\n${input.before.slice(-600)}\n</already_typed>`)
  parts.push(`<transcript>\n${input.raw}\n</transcript>`)
  return {
    model: CLEANUP_MODEL,
    max_tokens: 2048,
    // A rewrite, not a problem to think about: answering at once is the point.
    thinking: { type: 'disabled' },
    system: [
      // What a subscription token is for; without it the request is refused.
      { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." },
      { type: 'text', text: INSTRUCTIONS }
    ],
    messages: [{ role: 'user', content: parts.join('\n\n') }]
  }
}

/**
 * The cleaned text from the model's answer, or null to keep the raw transcript:
 * an empty answer to something that had words, or one that is clearly not a
 * rewrite (an answer to the message, a refusal, far longer than what was said).
 */
export function cleanedText(raw: string, answer: string): string | null {
  let t = answer.trim()
  t = t.replace(/^<\/?(transcript|cleaned)>\s*|\s*<\/?(transcript|cleaned)>$/g, '').trim()
  if (/^["“].*["”]$/s.test(t) && !/^["“]/.test(raw.trim())) t = t.slice(1, -1).trim()
  const rawWords = raw.trim().split(/\s+/).filter(Boolean).length
  const outWords = t.split(/\s+/).filter(Boolean).length
  if (!t) return rawWords <= 3 ? '' : null
  // A rewrite removes and respells; it does not write twice as much.
  if (outWords > rawWords * 1.5 + 8) return null
  return t
}

export interface CleanupResult {
  text: string
  /** True when the model's text is used; false when the raw transcript is. */
  cleaned: boolean
  ms: number
  /** Why the raw transcript was kept, for the log. */
  why?: string
}

type FetchLike = (
  url: string,
  init: Record<string, unknown>
) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
}>

/** One call to the Messages API with a Claude login's access token. */
export async function cleanupWithClaude(
  token: string,
  input: CleanupInput,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = CLEANUP_TIMEOUT_MS
): Promise<CleanupResult> {
  const t0 = Date.now()
  const raw = input.raw.trim()
  if (!raw) return { text: '', cleaned: false, ms: 0, why: 'empty' }
  try {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages?beta=true', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify(cleanupRequest({ ...input, raw })),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok)
      return { text: raw, cleaned: false, ms: Date.now() - t0, why: `http ${res.status}` }
    const body = (await res.json()) as {
      stop_reason?: string
      content?: Array<{ type: string; text?: string }>
    }
    if (body.stop_reason === 'refusal')
      return { text: raw, cleaned: false, ms: Date.now() - t0, why: 'refusal' }
    const answer = (body.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('')
    const text = cleanedText(raw, answer)
    if (text === null)
      return { text: raw, cleaned: false, ms: Date.now() - t0, why: 'not a rewrite' }
    return { text, cleaned: true, ms: Date.now() - t0 }
  } catch (e) {
    const why = e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network'
    return { text: raw, cleaned: false, ms: Date.now() - t0, why }
  }
}
