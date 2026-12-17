/**
 * Spoken replies from the Dot: the rules, with no Electron and no timers, so
 * they can be tested. main/dot-speak.ts does the speaking (the Mac's own voice,
 * through `say`); the Dot's page decides WHEN with these.
 *
 * Rules, from "can it also speak back to u as well?":
 *  - The agent's FINAL answer is read aloud, never its steps or tool calls.
 *  - Only when the request was spoken (hold to talk, the talk shortcut, a
 *    voice session, the dictation button). A typed request gets a silent
 *    answer. The person can mute spoken replies altogether.
 *  - The microphone is paused while it speaks, so it does not hear itself.
 *  - "stop" (said, or a click on the icon) cuts it off at once.
 */

/** How a request reached the Dot. */
export type AskedBy = 'spoken' | 'typed'

/** Longest reading: a long answer is read in part and the rest is on screen. */
export const MAX_SPOKEN_CHARS = 700

export interface SpeakInput {
  askedBy: AskedBy
  muted: boolean
  /** The answer as the agent wrote it (markdown). */
  answer: string
}

/** Whether this finished answer is read aloud. */
export function shouldSpeak(i: SpeakInput): boolean {
  if (i.muted) return false
  if (i.askedBy !== 'spoken') return false
  return speakable(i.answer).length > 0
}

/**
 * The answer as it should sound: no code blocks, no ask blocks (the buttons
 * are for the screen), no link addresses, no markdown marks. Cut at a
 * sentence end near MAX_SPOKEN_CHARS.
 */
export function speakable(markdown: string): string {
  let t = String(markdown ?? '')
  // Fenced blocks: code, and the ```ask choices.
  t = t.replace(/```[\s\S]*?(```|$)/g, ' ')
  // Pictures vanish, links keep their words.
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  t = t.replace(/https?:\/\/\S+/g, ' ')
  // Inline code keeps its words; headings, quotes, lists, emphasis lose their marks.
  t = t.replace(/`([^`]*)`/g, '$1')
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  t = t.replace(/^\s*>\s?/gm, '')
  t = t.replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
  t = t.replace(/(\*\*|__|\*|_|~~)/g, '')
  // A table row or rule is not something to read.
  t = t.replace(/^\s*\|.*\|\s*$/gm, ' ')
  t = t.replace(/^\s*[-=_*]{3,}\s*$/gm, ' ')
  t = t.replace(/\s+/g, ' ').trim()
  if (t.length <= MAX_SPOKEN_CHARS) return t
  const head = t.slice(0, MAX_SPOKEN_CHARS)
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '))
  return end > MAX_SPOKEN_CHARS * 0.5 ? head.slice(0, end + 1) : `${head.replace(/\s+\S*$/, '')}…`
}

/** Whether the microphone may listen: never while the Mac is speaking. */
export function micMayListen(speaking: boolean): boolean {
  return !speaking
}

/**
 * What a click on the menu-bar icon does while something is being said:
 * the first click only cuts the voice off, it does not also open the panel.
 */
export function clickWhileSpeaking(speaking: boolean): 'cut-off' | 'normal' {
  return speaking ? 'cut-off' : 'normal'
}

/** The arguments of the Mac's `say` for a text: the text itself goes last, after `--`, so it can never be read as a flag. */
export function sayArgs(text: string, voice?: string | null): string[] {
  const args: string[] = []
  if (voice && /^[\p{L}\p{N} ._()-]{1,60}$/u.test(voice)) args.push('-v', voice)
  args.push('--', text)
  return args
}
