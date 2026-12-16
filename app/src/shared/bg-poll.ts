/**
 * A background task that only waits on something outside: a timed poll ("check Apple every 20
 * minutes", `sleep 1200` in a loop, `gh run watch`). Nothing of the agent's own work runs while it
 * sleeps, so its card says Waiting with what it waits on, never Working (2026-12-16, WD-549: an
 * agent that had submitted to both stores and only polled Apple every 20 min showed "Working",
 * and a Done mark flipped back to Working because of the loop: "it is so stupid here").
 *
 * Pure. Conservative on purpose: a task is a poll only with a timed element (a sleep of a minute
 * or more, "every N min", "again in N min") or a CI watch, and never when its command builds,
 * tests or serves something.
 */

export interface PollInput {
  /** The CLI's task_type: a sub-agent (`local_agent`) is never a poll. */
  kind?: string
  /** The agent's words for the task (the Bash/Monitor description). */
  description?: string
  /** The command, when known. */
  command?: string
}

export interface Poll {
  /** What it waits on, in plain words: "Apple review", "CI", "the deploy". */
  on: string
  /** How often it looks, when known: "every 20 min", "again in 20 min". */
  every?: string
}

/** Real work in a command: a build, tests, a server. A task with any of these is work, not a wait. */
const WORK =
  /\b(?:xcodebuild|gradlew|gradle|electron-builder|electron-vite|fastlane|vitest|jest|playwright|pytest|cargo (?:build|test|run)|go (?:build|test)|make|cmake|docker (?:build|compose up)|webpack|tsc|(?:npm|pnpm|yarn|bun)(?: run)? (?:build|test|dev|start|e2e|typecheck|serve)|next (?:build|dev)|vite|serve|http\.server|rsync|scp|ffmpeg|pod install)\b/i

/** A CI watch: blocks until CI ends, nothing else. */
const CI_WATCH = /\bgh run watch\b|\bgh pr checks\b[^\n]*--watch\b|\bglab ci (?:status|view)\b[^\n]*--live\b/i

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600 }

/** Longest `sleep` in a command, in seconds ("sleep 1200", "sleep 20m", "sleep 1h", "time.sleep(1200)"). */
function longestSleep(command: string): number {
  let best = 0
  for (const m of command.matchAll(/\bsleep\s+(\d+(?:\.\d+)?)([smh])?\b/gi)) {
    const s = Number(m[1]) * UNIT_SECONDS[(m[2] ?? 's').toLowerCase()]
    if (s > best) best = s
  }
  for (const m of command.matchAll(/\btime\.sleep\(\s*(\d+)\s*\)/g)) best = Math.max(best, Number(m[1]))
  return best
}

/** "every 20 min" / "again in 20 minutes" in the agent's words, in seconds. */
function statedInterval(words: string): { s: number; loop: boolean } | null {
  const m =
    /\b(every|each|again in|in|after)\s+(?:~|about\s+)?(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b/i.exec(
      words
    )
  if (!m) return null
  const u = m[3].toLowerCase()[0] as 's' | 'm' | 'h'
  return { s: Number(m[2]) * UNIT_SECONDS[u], loop: /^(?:every|each)$/i.test(m[1]) }
}

function interval(s: number): string {
  if (s >= 3600 && s % 3600 === 0) return `${s / 3600} h`
  return `${Math.round(s / 60)} min`
}

/** What it waits on, from its words first, then its command. */
const TARGETS: [RegExp, string][] = [
  [
    /\b(?:app ?store|apple|asc|app store connect|testflight|WAITING_FOR_REVIEW|IN_REVIEW)\b|\bios\b[^\n]{0,40}\breview\b/i,
    'Apple review'
  ],
  [/\b(?:play console|google play|play store|play review)\b|\bandroid\b[^\n]{0,40}\breview\b/i, 'Google Play review'],
  [/\bnotari[sz]/i, 'notarization'],
  [/\b(?:gh run|gh pr checks|ci|pipelines?|workflows?|github actions|glab ci)\b/i, 'CI'],
  [/\b(?:deploy(?:ment)?s?|roll-?out)\b/i, 'the deploy'],
  [/\b(?:dns|propagat\w*)\b/i, 'DNS'],
  [/\b(?:merge request|pull request|mr|pr)\b/i, 'the merge request'],
  [/\breview\b/i, 'the review'],
  [/\b(?:reply|replies|inbox|mail|email)\b/i, 'a reply']
]

function targetOf(description: string, command: string): string {
  for (const [re, word] of TARGETS) if (re.test(description)) return word
  for (const [re, word] of TARGETS) if (re.test(command)) return word
  const d = description
    .replace(
      /^\s*(?:poll(?:ing)?|check(?:ing)?|watch(?:ing)?|keep checking|wait(?:ing)?(?: for| on| until)?|look(?: again)? at)\s+/i,
      ''
    )
    .replace(/\s+(?:every|each|again|in|after|until|till)\b.*$/i, '')
    .trim()
  return d && d.length <= 50 ? d : 'something outside'
}

/** The poll this task is, or null when it is real work (or not clearly a poll). */
export function pollOf(t: PollInput): Poll | null {
  if (t.kind === 'local_agent') return null
  const description = (t.description ?? '').replace(/\s+/g, ' ').trim()
  const command = t.command ?? ''
  if (command && WORK.test(command)) return null
  const sleep = command ? longestSleep(command) : 0
  const stated = statedInterval(description)
  const ci = CI_WATCH.test(command)
  const timed = sleep >= 60 || (stated != null && stated.s >= 60)
  if (!timed && !ci) return null
  const on = targetOf(description, command)
  const loop =
    !!stated?.loop ||
    /\b(?:for|while|until)\b[^\n]*;\s*do\b/.test(command) ||
    /\bwhile\s+true\b/.test(command) ||
    /\buntil\b[^\n]*\bchanges?\b/i.test(description)
  const s = stated && stated.s >= 60 ? stated.s : sleep
  const every = s >= 60 ? `${loop ? 'every' : 'again in'} ${interval(s)}` : undefined
  return every ? { on, every } : { on }
}

/** The card's reason for a wait on polls: "Apple review, checks every 20 min". */
export function pollWhy(polls: Poll[]): string {
  const p = polls[0]
  const head = p.every ? `${p.on}, checks ${p.every}` : p.on
  return polls.length > 1 ? `${head} (+${polls.length - 1} more)` : head
}

/** A Done card whose poll still runs says so: "still checks Apple review every 20 min". */
export function pollStillWhy(polls: Poll[]): string {
  const p = polls[0]
  return `still checks ${p.on}${p.every ? ` ${p.every}` : ''}`
}
