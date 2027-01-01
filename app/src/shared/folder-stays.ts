/** Why a chat's folder is kept when the chat goes: another chat works there, or the Mac could not tell. */
export type FolderUse =
  | { state: 'free' }
  | { state: 'used'; title: string }
  | { state: 'unknown' }

/** For the person, before and after a delete. Undefined when the folder may go. */
export function folderStaysWords(use: FolderUse): string | undefined {
  if (use.state === 'free') return undefined
  return use.state === 'used'
    ? `Its folder stays, with everything in it: “${use.title}” works there too.`
    : "Its folder stays, with everything in it: the Mac couldn't tell whether another chat works there."
}

/** Said to stay before the delete, so it did, though nobody else is in it any more. */
export const FOLDER_STAYED = 'Its folder stays, with everything in it.'

const GIT_REFUSED = 'Its folder stays: git would not remove it.'

/** Nobody else is in it, but git refused (a locked worktree, a broken link to its repo). `gone`: repos that went. */
export function gitRefusedWords(gone: readonly string[] = []): string {
  return gone.length ? `${GIT_REFUSED} Its copy of ${listed(gone)} is gone.` : GIT_REFUSED
}

export const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** Said with it after a merge or a Keep: git cannot tell whose edits they were. */
export const ALL_ADDED = 'Everything changed there was added, whichever chat did it.'

/** Why a folder stays after its work landed. Whose edits they were matters only when another chat is in it. */
export const staysAfterMerge = (stays: string): string =>
  stays.startsWith(GIT_REFUSED) ? stays : `${stays} ${ALL_ADDED}`

/**
 * A chat came while a copy of several repos was going: these had gone already. Each is the project's own
 * again there; what the deleted chat had not kept in them is lost.
 */
export function partlyGoneWords(use: FolderUse, repos: readonly string[]): string {
  const names = listed(repos)
  const why =
    use.state === 'used'
      ? `“${use.title}” came to work there`
      : "the Mac couldn't tell whether another chat works there"
  return `Its folder was removed only in part: ${why} meanwhile. Its copy of ${names} is gone, with what was not kept in it; the rest stays.`
}

/** What asking to remove a folder came to. `stays`: it was kept, and why. */
export interface RemoveResult {
  removed: boolean
  stays?: string
}
