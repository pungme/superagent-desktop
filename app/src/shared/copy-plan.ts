/**
 * When a new Conductor agent gets its own git worktree (`now`: on its first message, as always) or
 * starts read-only in the project's own checkout and gets one only when it is about to write
 * (`lazy`: copy-on-write.ts cuts it then). A worktree is cheap for git but each one starts cold
 * (a first typecheck, test run or iOS build compiles everything), and most research, measurement and
 * review agents never change a file.
 *
 * Lazy only for agents the Conductor marked research or test (verify, review, QA) whose brief does
 * not ask for a change; any word of changing, fixing, committing or releasing keeps the old rule.
 * The fallback is safe either way: a lazy agent that writes gets its worktree right before the write.
 * Only for a project that is one repo (a folder of repos already starts as links, repo-set.ts).
 */

export type CopyPlan = 'now' | 'lazy'

const READ_ONLY_TOPICS = new Set(['research', 'test'])
const SAYS_READ_ONLY =
  /\b(read[- ]only|(do not|don't|never) (change|edit|modify|touch|commit)|no code changes?|without changing)\b/i
const ASKS_TO_WRITE =
  /\b(fix\w*|implement\w*|add|adds|adding|chang\w*|edit\w*|updat\w*|refactor\w*|commit\w*|push\w*|merg\w*|bump\w*|releas\w*|rewrit\w*|writ\w*|creat\w*|remov\w*|delet\w*|renam\w*|migrat\w*|patch\w*|ship\w*|land\w*|deploy\w*|install\w*|upgrad\w*)\b/i

export function spawnCopyPlan(i: { icon?: string | null; brief: string }): CopyPlan {
  if (!i.icon || !READ_ONLY_TOPICS.has(i.icon)) return 'now'
  if (SAYS_READ_ONLY.test(i.brief)) return 'lazy'
  return ASKS_TO_WRITE.test(i.brief) ? 'now' : 'lazy'
}
