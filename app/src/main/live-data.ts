import { app } from 'electron'
import { homedir } from 'os'
import { join } from 'path'
import { copyStores, describeCopy } from './data-copy'
import { DATA_COPY_HINT, liveDataVerdict } from '../shared/live-data-guard'

/**
 * The app's side of "agents never open the live stores" (shared/live-data-guard.ts): the copy they
 * get instead (the `data_copy` tool and `POST $COVE_HOOK_URL/DataCopy`), and the shell guard.
 */

/** Where copies go: a cache folder on the same disk (so clones are free), never the data folder. */
export function copyRoot(): string {
  return process.env.COVE_DATA_COPY_ROOT && !app.isPackaged
    ? process.env.COVE_DATA_COPY_ROOT
    : join(homedir(), 'Library', 'Caches', 'SuperAgent', 'data-copies')
}

/** A fresh (or < 1 h old, shared) copy of the live stores; the text the agent gets. */
export async function dataCopyText(fresh = false, owner?: string): Promise<string> {
  const copy = await copyStores(app.getPath('userData'), copyRoot(), { fresh, owner })
  return describeCopy(copy)
}

/** The PreToolUse verdict for a shell command that would open the live stores. */
export function liveDataBeforeShell(toolName: string, input: unknown): string | null {
  if (!/^(Bash|run_command|run_terminal_command|shell)$/i.test(toolName)) return null
  const command = (input as { command?: unknown } | null)?.command
  if (typeof command !== 'string' || !command) return null
  try {
    return liveDataVerdict(command, [app.getPath('userData')], DATA_COPY_HINT)
  } catch {
    return null // fail open, like every other gate in the hook
  }
}
