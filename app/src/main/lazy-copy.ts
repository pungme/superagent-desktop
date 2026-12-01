import { kvDel, kvGet, kvSet } from './store'

/**
 * A chat that starts read-only in the project's own checkout and gets its worktree when it is about
 * to write (shared/copy-plan.ts says which; copy-on-write.ts `lazyCopyBeforeWrite` cuts it). The
 * flag in kv:
 *  - `wait`: no copy yet. Its messages run in the project folder; its pending-branch flag stays set,
 *    so the sidebar still shows it as a chat that will get a branch, not as the folder's own chat.
 *  - `cut`: it got its copy mid-conversation. Its running agent still started in the project folder,
 *    so writes into the shared checkout are sent to the copy until the agent restarts there.
 */

const key = (chatId: string): string => `lazyCopy:${chatId}`
export type LazyState = 'wait' | 'cut'

export function lazyState(chatId: string): LazyState | null {
  const v = kvGet(key(chatId))
  return v === 'wait' || v === 'cut' ? v : null
}
export function markLazyCopy(chatId: string): void {
  kvSet(key(chatId), 'wait')
}
/** Called when a lazy chat's copy is cut, by whichever path cut it. */
export function noteLazyCut(chatId: string): void {
  if (lazyState(chatId)) kvSet(key(chatId), 'cut')
}
export function clearLazyCopy(chatId: string): void {
  kvDel(key(chatId))
}

/**
 * Before a read-only chat's first run in the project folder: note which files there are already
 * uncommitted (path + mtime), so deleting the agent later judges only what IT changed, never edits
 * that were there before it (conductor-cleanup-core `sharedEditsOfAgent`). Taken once per chat;
 * never throws, never changes a file.
 */
export async function snapshotSharedFolder(chatId: string, projectPath: string): Promise<void> {
  const k = `sharedSnap:${chatId}`
  if (kvGet(k)) return
  try {
    const { takeSharedSnapshot } = await import('./shared-folder')
    const snap = await takeSharedSnapshot(projectPath)
    if (snap) kvSet(k, JSON.stringify(snap))
  } catch {
    // best effort: without it, the agent's transcript decides
  }
}
