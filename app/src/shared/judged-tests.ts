/**
 * Tests an agent is judged by (2026-12-19, "Agents must not edit the tests they're judged by"). The
 * Conductor names them when it sends work (`judged_tests` on conductor_spawn_session /
 * conductor_send_to_session): acceptance tests, or tests a reviewer or the Conductor named. From then
 * on the agent may not change them to make them pass. Enforced three ways, in code:
 *   - an Edit / Write / MultiEdit / NotebookEdit of one is refused in the PreToolUse hook;
 *   - at its finish (the Stop hook, finish-check.ts) the files are compared with what they were when
 *     they were named (a content hash, so a shell edit, a commit or a delete is caught too) and the
 *     agent is sent back to put them back;
 *   - a reviewer's brief lists them, with any change Superagent found, as a fail.
 * Pure: main/judged-tests.ts keeps the list and reads the files.
 */

/** In every worker's standing rules. */
export const JUDGED_TESTS_RULE =
  'Tests you are judged by: when your brief names test files you are checked against (acceptance tests, or tests a reviewer or the Conductor named), never change them to make them pass. Those tests check the work, so solve the real problem, not just the cases they cover. If one looks wrong, stop and say which and why instead of editing it. Superagent refuses edits to them and sends you back at your finish if they changed.'

/** At most this many entries per agent. */
export const MAX_JUDGED = 40

/**
 * Clean a list of paths the Conductor gave: relative to the agent's folder, forward slashes, no
 * "./", no "..", no empty ones; an absolute path inside `root` becomes relative, one outside is
 * dropped. A trailing "/" names a folder (every file under it).
 */
export function cleanJudged(paths: readonly string[], root?: string): string[] {
  const out: string[] = []
  const base = root ? root.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : ''
  for (const raw of paths) {
    let p = String(raw ?? '')
      .trim()
      .replace(/\\/g, '/')
    if (!p) continue
    if (p.startsWith('/')) {
      if (!base || !p.startsWith(base)) continue
      p = p.slice(base.length)
    }
    p = p.replace(/^(\.\/)+/, '').replace(/\/{2,}/g, '/')
    if (!p || p === '/' || p.split('/').includes('..')) continue
    if (!out.includes(p)) out.push(p)
    if (out.length >= MAX_JUDGED) break
  }
  return out
}

/** Does `file` (relative, forward slashes) fall under a judged entry? */
export function isJudged(file: string, judged: readonly string[]): boolean {
  const f = file.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  return judged.some((j) => (j.endsWith('/') ? f.startsWith(j) : f === j))
}

/** Files whose hash now differs from the recorded one (changed, removed, or added under a folder). */
export function changedJudged(
  before: Record<string, string>,
  now: Record<string, string>
): string[] {
  const out: string[] = []
  for (const [f, h] of Object.entries(before)) if (now[f] !== h) out.push(f)
  for (const f of Object.keys(now)) if (!(f in before)) out.push(f)
  return out.sort()
}

/** The PreToolUse refusal. */
export function judgedEditRefusal(file: string): string {
  return `Blocked by Superagent: ${file} is a test you are judged by. Do not change it to make it pass: fix the code so it passes. If the test itself is wrong, stop and say which and why in your report, for the person to decide.`
}

/** The lines a reviewer's brief gets. */
export function judgedForReviewer(judged: readonly string[], changed: readonly string[]): string {
  if (!judged.length) return ''
  return (
    `The author is judged by these tests and may not change them: ${judged.join(', ')}. Run them. ` +
    (changed.length
      ? `Superagent found that the author CHANGED ${changed.join(', ')} since they were named: that is a fail (blocker) unless the person asked for it.`
      : 'Superagent found no change to them; confirm with git diff.')
  )
}
