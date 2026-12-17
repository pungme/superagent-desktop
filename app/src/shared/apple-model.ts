/**
 * Apple's own language models for the small, fast jobs: chat and agent titles, the Dot's first
 * words. Pure rules (prompts, cuts, reading the answers); main/apple-model.ts runs the helper
 * (native/fm.swift). Measured on an M-series Mac, macOS 27.2, 2026-12-17: on-device first words
 * in ~400-490 ms warm (1.7 s for the first call of the process); the CLI one-shot it replaces
 * takes 7-9 s and spends the person's subscription.
 */

/** Which model a request wants. 'pcc' falls back to on-device by itself (the helper says why). */
export type AppleModelKind = 'on-device' | 'pcc'

export interface AppleStatus {
  /** 'available', or why not: deviceNotEligible, appleIntelligenceNotEnabled, modelNotReady. */
  onDevice: string
  /** 'available', or why not: deviceNotEligible, systemNotReady, osTooOld. */
  pcc: string
  quota: 'below' | 'approaching' | 'reached' | 'unknown' | null
}

export interface AppleAnswer {
  text: string
  model: AppleModelKind
  firstMs: number
  ms: number
  /** Set when 'pcc' was asked and on-device answered: why. */
  fallback?: string
}

/**
 * The on-device model has a 4-8K token context shared by instructions, prompt and answer. A title
 * needs the gist, not the transcript: keep the start (what was asked) and the end (where it is).
 */
export const ON_DEVICE_PROMPT_MAX = 6000

export function clipForOnDevice(text: string, max = ON_DEVICE_PROMPT_MAX): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.6)
  const tail = max - head - 5
  return text.slice(0, head) + '\n[…]\n' + text.slice(text.length - tail)
}

export const TITLE_INSTRUCTIONS =
  'You name conversations between a person and a coding agent. Answer with the title only: at most 6 words, ' +
  'no quotes, no trailing punctuation, no preamble.'

/** A title answer as the chat shows it, or null when it is not one (empty, an apology, too long). */
export function cleanAppleTitle(raw: string | null | undefined): string | null {
  if (!raw) return null
  const line =
    raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)[0] ?? ''
  const t = line
    .replace(/^(?:title|name)\s*:\s*/i, '')
    .replace(/^[\s"'“”‘’`*#_]+|[\s"'“”‘’`*_.!?:;,…]+$/g, '')
    .trim()
  if (!t || t.length > 80) return null
  if (
    /^(?:error|⚠|warning)\b|i can'?t|i cannot|i'm sorry|sorry|as an ai|i am unable|unable to/i.test(
      t
    )
  )
    return null
  if (t.split(/\s+/).length > 10) return null
  return t
}

/**
 * The Dot's first words. The on-device model either answers a simple, self-contained question
 * outright, or says in a few words what the agent is about to do. It never sees the screen, files,
 * the web or the date, so anything that needs those is the agent's.
 */
export const QUICK_INSTRUCTIONS =
  'You are the instant voice of a desktop assistant. A full agent with the screen, files, web and tools is ' +
  'already starting on the request. Decide:\n' +
  '- If the request is a simple, self-contained question you can answer correctly in one or two short sentences ' +
  'with general knowledge alone, answer with "ANSWER: " followed by the answer.\n' +
  '- Otherwise (it needs the screen, "this" or "here", files, code, the web, today\'s date or news, the person\'s ' +
  'accounts, or doing something), answer with "DOING: " followed by what the agent is about to do, in under ' +
  '9 words, starting with a verb in -ing form (e.g. "DOING: Looking at the header overlap").\n' +
  'Answer with that one line only.'

/** When the request is about the person's own things, the small model may only say what the agent does. */
export const DOING_INSTRUCTIONS =
  'You are the instant voice of a desktop assistant. A full agent with the screen, files, web and tools is already ' +
  'starting on the request. Say what the agent is about to do: answer with "DOING: " followed by under 9 words, ' +
  'starting with a verb in -ing form (e.g. "DOING: Looking at the header overlap"). Never answer the request ' +
  'yourself. Answer with that one line only.'

/**
 * Whether the small model may answer the request outright. It cannot see the screen, files, mail, the calendar
 * or the date, and it does not know it cannot (measured: "Why is this build failing?" got "a missing
 * dependency"). So only a general question with nothing of the person's in it: a fixed rule, not its judgement.
 */
export function mayAnswerDirectly(request: string): boolean {
  const t = request.toLowerCase()
  if (t.length > 240) return false
  // About this, here, mine or ours: the screen and the person's things.
  if (/\b(this|that|these|those|here|it|its|my|mine|me|i|i'm|we|our|us|you|your)\b/.test(t))
    return false
  // Things only the agent can look at, or that change with time.
  if (
    /\b(screen|window|tab|page|file|folder|repo|code|build|test|error|bug|crash|fail\w*|branch|commit|deploy|ticket|pr|issue|log|mail|email|inbox|calendar|meeting|message|slack|chat|agent|project|download\w*|desktop|today|tonight|tomorrow|yesterday|now|current\w*|latest|news|weather|price|stock|score)\b/.test(
      t
    )
  )
    return false
  // A request to act, not a question.
  if (
    /^(please\s+)?(open|fix|make|create|write|send|reply|delete|remove|tidy|clean|move|run|start|stop|check|find|show|add|update|install|book|order|buy|summari[sz]e)\b/.test(
      t
    )
  )
    return false
  return true
}

export interface QuickReply {
  kind: 'answer' | 'doing'
  text: string
}

export function parseQuick(raw: string | null | undefined): QuickReply | null {
  if (!raw) return null
  const line = raw
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ')
  const m = /^\**\s*(ANSWER|DOING)\s*\**\s*:\s*(.+)$/i.exec(line)
  if (!m) return null
  let text = m[2]
    .trim()
    .replace(/^["“]|["”]$/g, '')
    .trim()
  if (!text) return null
  const kind = m[1].toLowerCase() === 'answer' ? 'answer' : 'doing'
  if (kind === 'doing') {
    text = text.replace(/[.!…\s]+$/, '')
    if (text.split(/\s+/).length > 14) return null
    text = text[0].toUpperCase() + text.slice(1) + '…'
  } else if (
    text.length > 400 ||
    /i can'?t|i cannot|i'm not sure|as an ai|i don'?t know/i.test(text)
  ) {
    // An answer the model is not sure of is no answer: the agent's will follow.
    return null
  }
  return { kind, text }
}
