import { app } from 'electron'
import { join, resolve, sep } from 'node:path'
import { FROM_AGENT } from '../shared/app-catalog'
import { SHIP_PAGE_ASK, SHIP_PAGE_TOOL } from '../shared/approval-words'
import { SHIP_CHECK_ID, shipAgentVerdict, type AgentVerdict } from '../shared/ship-check'
import { NO, isSecret } from '../shared/ship-limits'
import { inside, realPath, shipCommand } from './ship-shell'
import { shipState } from './ship-state'
import { getDb } from './store'
import { appRowByChat } from './user-apps-store'

/** The app of Ship check's own conversation; undefined for every other chat. Light: the hook asks for every tool. */
export function shipAppId(chatId: string | null | undefined): string | undefined {
  if (!chatId) return undefined
  try {
    const a = appRowByChat(getDb(), chatId)
    return a?.origin === 'ours' && a.catalogId === SHIP_CHECK_ID ? a.id : undefined
  } catch {
    return undefined
  }
}

/** Its limits hold in Claude alone (AppAgent.only): that conversation runs on nothing else. */
export const onlyClaude = (chatId: string | null | undefined): boolean => !!shipAppId(chatId)

/** What a command it started in the background said, as Claude Code keeps it. */
const OUTPUT = /^(\/private)?\/tmp\/claude-\d+\/[^/]+\/[^/]+\/tasks\/[\w-]+\.output$/

/**
 * The agent's own tools (its shell, its files, other servers), from the hook of Claude and Antigravity, and
 * from Codex when it asks (codex/session.ts). Null for every other conversation, and for what goes ahead.
 */
export function shipBeforeAgent(chatId: string | null | undefined, tool: string, input: unknown, cwd?: string): AgentVerdict {
  const id = shipAppId(chatId)
  if (!id || !chatId) return null
  const files = join(app.getPath('userData'), 'apps', id, 'files')
  const s = shipState(chatId)
  const from = cwd || files
  return shipAgentVerdict(tool, (input ?? {}) as Record<string, unknown>, {
    read: (path) => {
      if (!path) return `${NO}: say which file.`
      const p = resolve(from, path)
      if (OUTPUT.test(p) && realPath(p).endsWith(p.replace(/^\/private/, ''))) return null
      if (isSecret(p) || isSecret(realPath(p))) return `${NO}: it reads no files with keys or passwords.`
      return inside(p, files) || (s?.folder && inside(p, s.folder)) ? null : `${NO}: it reads the project it checks and nothing else on this Mac.`
    },
    edit: (path) => {
      const p = realPath(resolve(files, path))
      if (!path || !p.startsWith(realPath(files) + sep)) return `${NO}: it changes nothing in your project. “Fix this” starts an agent for that.`
      // The page works out the verdict: it stays as it is while a check goes on, and what comes in comes by apps_hand_in.
      if (p.toLowerCase().endsWith(sep + FROM_AGENT)) return `${NO}: hand entries in with apps_hand_in.`
      if (p !== join(realPath(files), 'index.html')) return `${NO}: of its own files only the app's page, index.html, can be changed.`
      // Later the person may want it changed, and hears that it is the page the results stand on.
      return s?.running ? `${NO}: its own page is not changed while a check goes on.` : { ask: SHIP_PAGE_ASK, as: SHIP_PAGE_TOOL }
    },
    command: (cmd) => (s?.live ? { no: `${NO}: of a live app there is nothing to run.` } : shipCommand(cmd, { folder: s?.folder, at: s?.at, run: s?.run, asksRun: s?.asksRun, runs: s?.runs, secrets: s?.secrets, cwd: from }))
  })
}
