/** A clash is with the project as it is now, and that can be this chat's own work, landed by an earlier Keep. */
export const clashWords = (place: string): string =>
  `These changes clash with ${place} as it is now: the same lines were changed there, by other work or by an earlier Keep from this chat.`

/** A repository in the copy that git cannot answer for (main/repo-set.ts `lostRepos`). */
export const UNREAD_REPO = 'its copy could not be read, so nothing was merged.'

/**
 * A Conductor's merge that did not go through, where the reason alone would mislead: 'late' did land, and
 * 'nested' names the folder. Null for the others.
 */
export function mergeWords(r: {
  reason: string
  detail?: string
  repo?: string
  kept?: string[]
}): string | null {
  if (r.reason === 'late')
    return "Its changes are in the project, but more was written in the agent's folder meanwhile, and that part is still only there. Merge again to add it."
  return r.reason === 'nested' || r.detail === UNREAD_REPO ? keepErrorText(r.reason, r.detail, r) : null
}

export function keepErrorText(
  reason: string,
  detail?: string,
  /** In a folder of repos: the one that refused, and any already kept. */
  where: { repo?: string; kept?: string[] } = {}
): string {
  // "The project" is several repos there, and the answer is always in one of
  // them — so name it, or the user is left to go and look in each.
  const place = where.repo ?? 'the project'
  const map: Record<string, string> = {
    // Only when the unsaved work cannot be kept as well: the same lines
    // changed both ways, or a new file of yours where the chat adds one.
    // Nothing was changed; the file is named so there is somewhere to look.
    'base-dirty': `Your unsaved edits to ${detail || 'a file'} in ${place} clash with what this chat changed there. Nothing was changed. Save or set aside those edits, or ask the agent in this chat to take them into account, then keep again.`,
    conflict: `${clashWords(place)} Ask the agent in this chat to resolve it, then keep again. Nothing was changed.`,
    // Git keeps only a pointer to a repository inside another one (files.ts strandedRepos).
    nested: `${detail || 'A folder'} in ${where.repo ?? 'this chat'} is a git repository of its own, with work that is nowhere else. Keep would add only a pointer to it and lose its files. Nothing was changed. Move it out of the chat's copy, or push it if it is a submodule, then keep again.`,
    late: `More was written in this chat's copy while its changes were being added to ${place}. What was there before is in ${place}; the rest is still in the chat. Keep again to add it.`,
    nothing: "Nothing to keep — this chat didn't change anything.",
    'not-worktree': "This chat doesn't have its own copy of the project.",
    error: where.repo ? `${where.repo}: ${detail || 'git failed.'}` : detail || 'git failed.'
  }
  const text = map[reason] ?? "Couldn't keep the changes."
  // Every repo is checked before any is written to, so this is rare: a commit
  // hook, or a repo changing in between. What landed stays landed.
  return where.kept?.length
    ? `${text}\n\nAlready kept: ${where.kept.join(', ')}. Keep again once this is sorted and the rest will follow.`
    : text
}
