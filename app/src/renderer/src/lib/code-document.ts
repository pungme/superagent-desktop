/** What the editor needs to know about a file's text before it shows it. */

/** Above either of these a file is shown as plain text, unwrapped: colouring it would stall the window. */
export const HEAVY_CHARS = 1_500_000
export const HEAVY_LINE = 10_000

export function isHeavy(text: string): boolean {
  if (text.length > HEAVY_CHARS) return true
  let from = 0
  while (from < text.length) {
    let end = text.indexOf('\n', from)
    if (end === -1) end = text.length
    if (end - from > HEAVY_LINE) return true
    from = end + 1
  }
  return false
}

/** CRLF only when every line ends that way, so saving writes back what the file used. */
export function lineBreakOf(text: string): '\n' | '\r\n' {
  const crlf = text.split('\r\n').length - 1
  return crlf > 0 && crlf === text.split('\n').length - 1 ? '\r\n' : '\n'
}

/** One indent as this file does it (tab, or its smallest run of spaces), else `fallback`. */
export function indentOf(text: string, fallback: string): string {
  let spaces = 0
  for (const line of text.slice(0, 100_000).split('\n', 2000)) {
    if (line[0] === '\t') return '\t'
    const n = /^( +)\S/.exec(line)?.[1].length ?? 0
    // One space is a comment's continuation (" * …"), not an indent.
    if (n >= 2 && (spaces === 0 || n < spaces)) spaces = n
  }
  return spaces ? ' '.repeat(Math.min(spaces, 8)) : fallback
}

/** The smallest single replacement that turns `before` into `after`. */
export function changeBetween(
  before: string,
  after: string
): { from: number; to: number; insert: string } {
  const max = Math.min(before.length, after.length)
  let start = 0
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++
  let end = 0
  while (
    end < max - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  )
    end++
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) }
}
