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

/** Said with it after a merge or a Keep: git cannot tell whose edits they were. */
export const ALL_ADDED = 'Everything changed there was added, whichever chat did it.'

/**
 * A chat came while a copy of several repos was going: these had gone already. Each is the project's own
 * again there; what the deleted chat had not kept in them is lost.
 */
export function partlyGoneWords(use: FolderUse, repos: readonly string[]): string {
  const names =
    repos.length < 2 ? repos.join('') : `${repos.slice(0, -1).join(', ')} and ${repos.at(-1)}`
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
