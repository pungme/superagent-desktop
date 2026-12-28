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

/** What asking to remove a folder came to. `stays`: it was kept, and why. */
export interface RemoveResult {
  removed: boolean
  stays?: string
}
