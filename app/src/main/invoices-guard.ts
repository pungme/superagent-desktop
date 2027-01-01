import { app } from 'electron'
import { realpathSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { INVOICES_ID, invoicesToolRefusal } from '../shared/invoices'
import { getDb } from './store'
import { appRowByChat } from './user-apps-store'

/** The app of this conversation when it is "Get my invoices"; undefined for every other chat. Light: asked for every tool. */
export function invoicesAppId(chatId: string | null | undefined): string | undefined {
  if (!chatId) return undefined
  try {
    const a = appRowByChat(getDb(), chatId)
    return a?.origin === 'ours' && a.catalogId === INVOICES_ID ? a.id : undefined
  } catch {
    return undefined
  }
}

/** Links followed as far as the path exists. */
function real(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    const up = dirname(path)
    return up === path ? path : join(real(up), path.slice(up.length).replace(/^\//, ''))
  }
}

/** Every tool its agent calls comes by here: its own (from the hook) and Superagent's (from mcp.ts). */
export function invoicesBeforeTool(chatId: string | null | undefined, tool: string, input: unknown): string | null {
  const id = invoicesAppId(chatId)
  if (!id) return null
  const files = real(join(app.getPath('userData'), 'apps', id, 'files'))
  const inApp = (p: string): boolean => {
    const at = real(resolve(files, p))
    return !!p && !p.startsWith('~') && (at === files || at.startsWith(files + sep))
  }
  return invoicesToolRefusal(tool, (input ?? {}) as Record<string, unknown>, inApp)
}
