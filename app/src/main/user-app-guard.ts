import { app } from 'electron'
import { join } from 'node:path'
import { appDataVerdict } from '../shared/user-app-guard'
import { appRowByChat } from './user-apps-store'
import { getDb } from './store'

/** Before an agent's file tool or shell command: does it reach into an app that is not its own? */
export function userAppBeforeTool(
  tool: string,
  input: unknown,
  chatId: string | null | undefined,
  cwd: unknown
): string | null {
  try {
    const root = join(app.getPath('userData'), 'apps')
    const own = chatId ? appRowByChat(getDb(), chatId) : undefined
    return appDataVerdict(tool, input, {
      root,
      ...(own ? { own: join(root, own.id, 'files') } : {}),
      ...(typeof cwd === 'string' ? { cwd } : {})
    })
  } catch {
    return null // fail open, like every other gate in the hook
  }
}
