/**
 * The words a dictation is likely to contain that a speech model would spell
 * wrong: the projects, the agents (with their #numbers), the titles of the
 * project's chats, and a few names Superagent itself uses. Given to the cleanup
 * pass as its vocabulary and to the speech engine as context. An incognito chat
 * is never named: the cleanup goes to Claude.
 */

const BUILT_IN = [
  'Superagent',
  'Conductor',
  'Claude',
  'Codex',
  'TestFlight',
  'iOS',
  'macOS',
  'Xcode'
]

export interface WordSource {
  projects: string[]
  chats: Array<{ title: string | null; ticketNumber?: number | null; incognito?: number | null }>
}

export function dictationWords(src: WordSource, max = 120): string[] {
  const out: string[] = [...BUILT_IN]
  for (const p of src.projects) out.push(p)
  for (const c of src.chats) {
    if (c.incognito) continue
    const title = (c.title ?? '').trim()
    if (!title) continue
    out.push(c.ticketNumber ? `#${c.ticketNumber} ${title}` : title)
  }
  const seen = new Set<string>()
  return out
    .map((w) => w.replace(/\s+/g, ' ').trim().slice(0, 80))
    .filter((w) => {
      const k = w.toLowerCase()
      if (!w || seen.has(k)) return false
      seen.add(k)
      return true
    })
    .slice(0, max)
}
