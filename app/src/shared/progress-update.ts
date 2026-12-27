/**
 * What Claude says between two steps. On Opus 5.6 and its siblings a note longer than a sentence or
 * two comes back as a `thinking` block with text (a "progress update", platform docs
 * thinking/progress-updates); only shorter ones stay `text`. Drawn as grey thinking, an answer given
 * mid-work was not seen: the person waited 70 s for words that had been there after 8 (2026-12-25,
 * "bro answer me"). The CLI marks them on the whole `assistant` event: `narration_block_indexes`, or
 * `thinking_display: "updates"`, with which every thinking block that has text is one.
 */
const CUT_OFF = 'This part of the response was interrupted before it finished.'

export function isProgressUpdate(event: Record<string, unknown>, index: number): boolean {
  const content = (event.message as { content?: unknown } | undefined)?.content
  const block = Array.isArray(content) ? (content[index] as Record<string, unknown> | undefined) : undefined
  if (block?.type !== 'thinking' || typeof block.thinking !== 'string') return false
  const text = block.thinking.trim()
  if (!text || text === CUT_OFF) return false
  const marked = event.narration_block_indexes
  return Array.isArray(marked) ? marked.includes(index) : event.thinking_display === 'updates'
}

/** The updates in an `assistant` event, in order. */
export function progressUpdates(event: Record<string, unknown>): string[] {
  const content = (event.message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return []
  return content.flatMap((b, i) => (isProgressUpdate(event, i) ? [(b as { thinking: string }).thinking.trim()] : []))
}

/**
 * Main puts this on an event whose updates come while a message of the person has no answer yet
 * (main/owed-answer.ts): those are drawn as messages, in the window, the saved log and the phone. Every
 * other update stays the small grey text it was. One mark, so the three cannot disagree.
 */
const ANSWERS = 'superagent_answers'
export const markAnswers = (event: Record<string, unknown>): void => void (event[ANSWERS] = true)
export const answersPerson = (event: Record<string, unknown>): boolean => event[ANSWERS] === true
