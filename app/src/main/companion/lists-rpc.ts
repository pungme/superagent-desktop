import { z } from 'zod'
import type {
  ListsMethod,
  RpcErrorCode,
  WireArchive,
  WireChatChanges
} from '../../shared/companion-protocol'
import {
  archiveProject,
  clearChat,
  DESKTOP_GROUP_ID,
  DESKTOP_WORKSPACE_ID,
  getChat,
  getDb,
  getFullTree,
  getWorkspace,
  isIncognitoChat,
  kvGet,
  kvSet,
  listAllChats,
  moveGroupTo,
  moveWorkspaceToGroup
} from '../store'
import { gitAheadBehind, gitBranch } from '../files'
import { agentPidsOf, findSessionByChat, stopAgent } from '../agent'
import { stopAndWait, whileDeleting } from '../chat-stop'
import { broadcastToWindows } from '../util'
import { inWorktree } from '../../shared/worktree-path'
import { isGenerating, turnStopped } from './log'
import { backgroundOfChat, subAgentsOfChat } from './reaper'
import {
  branchLoss,
  chatChanges,
  deleteBranch,
  keepChanges,
  mergeBranch,
  throwChanges
} from './chat-changes'
import { runsIn, sharesFolder } from './chat-folders'
import { mergeTiles } from '../../shared/split-merge'
import type { RpcResult } from './rpc'

/**
 * Phone work package C. Lists and branches: tidy projects and chats from the phone (rows 6, 9, 28 to 31).
 * rpc.ts asks here first, so a new method needs no change there: add its name to `ListsMethod` in
 * shared/companion-protocol.ts and a case below.
 *
 * `LISTS_LEVEL` is `WireMachine.packages.lists`: 0 = not told to the phone, which then shows nothing of it.
 * 1 = every method of `ListsMethod` (2026-12-27).
 */
export const LISTS_LEVEL: number = 1

const id = z.string().min(1).max(200)
const chatParam = z.object({ chatId: id })
const projectArchive = z.object({ workspaceId: id, archived: z.boolean() })
const throwParams = z.object({ chatId: id, rev: z.string().min(1).max(100) })
const moveProject = z.object({ workspaceId: id, groupId: id, before: id.nullable() })
const moveGroup = z.object({ groupId: id, before: id.nullable() })
const branchParam = z.object({ workspaceId: id, branch: z.string().min(1).max(300) })
const branchMerge = branchParam.extend({ into: z.string().max(300).optional() })
const branchDelete = branchParam.extend({ rev: z.string().min(1).max(100) })
const splitSave = z.object({
  id: id.optional(),
  chatIds: z.array(id).min(2).max(8),
  /** The windows it had when the phone last heard of them: what else it has now was added on the Mac. */
  was: z.array(id).max(8).optional()
})
const splitRemove = z.object({ id, was: z.array(id).max(8).optional() })

const ok = (result: unknown = {}): RpcResult => ({ ok: true, result })
const fail = (code: RpcErrorCode, message: string): RpcResult => ({
  ok: false,
  error: { code, message }
})

const WORKING = 'This chat is working. Wait until it is done, or stop it first.'
const busy = (chatId: string): boolean =>
  isGenerating(chatId) || backgroundOfChat(chatId) > 0 || subAgentsOfChat(chatId) > 0

/** Tell the windows and every phone that the lists changed. */
async function changed(): Promise<void> {
  broadcastToWindows('projects:changed', {})
  // Loaded when used: the companion's index pulls in Electron's window code.
  const { pushChats, pushTree } = await import('./index')
  pushTree()
  pushChats()
}

function archive(): WireArchive {
  const db = getDb()
  return {
    chats: db
      .prepare(
        `SELECT id, archivedAt FROM chats
          WHERE archivedAt IS NOT NULL AND COALESCE(incognito, 0) = 0 ORDER BY archivedAt DESC`
      )
      .all() as WireArchive['chats'],
    projects: db
      .prepare(
        `SELECT id, archivedAt,
                (SELECT COUNT(*) FROM chats c
                  WHERE c.workspaceId = w.id AND COALESCE(c.incognito, 0) = 0) AS chats
           FROM workspaces w WHERE archivedAt IS NOT NULL ORDER BY archivedAt DESC`
      )
      .all() as WireArchive['projects']
  }
}

/** The projects with an upstream, a few at a time: each is a git process. */
async function aheadBehind(): Promise<Record<string, { ahead: number; behind: number }>> {
  const left = getFullTree()
    .flatMap((g) => g.workspaces)
    .filter((w) => w.kind === 'app' && w.archivedAt == null && gitBranch(w.path))
  const out: Record<string, { ahead: number; behind: number }> = {}
  const next = async (): Promise<void> => {
    for (let w = left.shift(); w; w = left.shift()) {
      const n = await gitAheadBehind(w.path)
      if (n) out[w.id] = n
    }
  }
  await Promise.all(Array.from({ length: 6 }, next))
  return out
}

/** Where `item` goes among its siblings to stand before `before`; last for null, null when that one is gone. */
export function placeBefore(
  siblings: readonly string[],
  item: string,
  before: string | null
): number | null {
  const rest = siblings.filter((s) => s !== item)
  if (before === null) return rest.length
  const at = rest.indexOf(before)
  return at < 0 ? null : at
}

/** The conversation that works in this folder or in one that holds it. An incognito one is there, but not named. */
const chatIn = (path: string): { title: string | null } | undefined => {
  const c = listAllChats().find((x) => x.cwd && sharesFolder(x.cwd, path))
  return c && { title: c.incognito === 1 ? 'A chat on the Mac' : c.title }
}
/**
 * Why a copy that another conversation is in too stays as it is, or null: its files are not this chat's alone,
 * and nobody can tell them apart, whether that one works right now or not.
 */
const beside = (chatId: string, cwd: string): string | null => {
  const x = listAllChats().find((c) => c.id !== chatId && c.cwd && sharesFolder(c.cwd, cwd))
  if (!x) return null
  const name = x.incognito === 1 ? 'Another chat on the Mac' : `“${x.title || 'New chat'}”`
  return `${name} is in the same copy, so its changes would go along. Nothing was changed. Ask the agent to commit or undo only its own part instead.`
}

const SPLITS = 'cove.splits'
interface SavedSplit {
  id: string
  tiles: { ws: string; chat: string }[]
  [more: string]: unknown
}
function savedSplits(): SavedSplit[] {
  try {
    const list = JSON.parse(kvGet(SPLITS) || '[]') as SavedSplit[]
    return Array.isArray(list)
      ? list.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.tiles))
      : []
  } catch {
    return []
  }
}
/** The windows keep the splits; they take this list over and save it as their own. */
async function putSplits(list: SavedSplit[]): Promise<void> {
  const raw = JSON.stringify(list)
  kvSet(SPLITS, raw)
  broadcastToWindows('splits:changed', { raw })
  const { pushChats } = await import('./index')
  pushChats()
}

/** The answer to one of this package's methods, or null when the method is not one it answers. */
export async function listsRpc(method: string, params: unknown): Promise<RpcResult | null> {
  switch (method as ListsMethod) {
    case 'lists.archived':
      return ok(archive())
    case 'lists.archiveProject': {
      const p = projectArchive.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      if (!getWorkspace(p.data.workspaceId) || p.data.workspaceId === DESKTOP_WORKSPACE_ID)
        return fail('not-found', 'no such project')
      if (p.data.archived) {
        const { archiveProjectChecked } = await import('../chat-actions')
        const r = archiveProjectChecked(p.data.workspaceId)
        if (r.why) return fail('unavailable', r.why)
      } else archiveProject(p.data.workspaceId, false)
      return ok()
    }
    case 'lists.changes':
    case 'lists.keepChanges': {
      const p = chatParam.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const chat = getChat(p.data.chatId)
      if (!chat) return fail('not-found', 'no such chat')
      const own = chat.cwd && inWorktree(chat.cwd) ? chat.cwd : null
      if (method === 'lists.changes') {
        const none: WireChatChanges = {
          state: 'none',
          base: null,
          commits: 0,
          files: [],
          total: 0,
          rev: ''
        }
        const found = own ? await chatChanges(own) : none
        return ok(busy(chat.id) ? { ...found, working: true } : found)
      }
      if (!own)
        return ok({ kept: false, why: "This chat doesn't have its own copy of the project." })
      if (busy(chat.id)) return ok({ kept: false, why: WORKING })
      const shared = beside(chat.id, own)
      if (shared) return ok({ kept: false, why: shared })
      const r = await keepChanges(chat.id, own, chat.title)
      await changed()
      return ok(r)
    }
    case 'lists.throwChanges': {
      const p = throwParams.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const chat = getChat(p.data.chatId)
      if (!chat) return fail('not-found', 'no such chat')
      if (!chat.cwd || !inWorktree(chat.cwd))
        return ok({ thrown: false, why: "This chat doesn't have its own copy of the project." })
      if (busy(chat.id)) return ok({ thrown: false, why: WORKING })
      const shared = beside(chat.id, chat.cwd)
      if (shared) return ok({ thrown: false, why: shared })
      const r = await throwChanges(chat.id, chat.cwd, p.data.rev)
      await changed()
      return ok(r)
    }
    case 'lists.moveProject': {
      const p = moveProject.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const group = getFullTree().find((g) => g.id === p.data.groupId)
      if (
        !group ||
        !getWorkspace(p.data.workspaceId) ||
        p.data.workspaceId === DESKTOP_WORKSPACE_ID
      )
        return fail('not-found', 'no such project')
      const at = placeBefore(
        group.workspaces.map((w) => w.id),
        p.data.workspaceId,
        p.data.before
      )
      if (at === null) return fail('gone', 'The list changed on the Mac. Try again.')
      moveWorkspaceToGroup(p.data.workspaceId, group.id, at)
      await changed()
      return ok()
    }
    case 'lists.moveGroup': {
      const p = moveGroup.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      // The hidden group of the Computer row counts for the place, though it is in no list.
      const ids = (
        getDb().prepare('SELECT id FROM groups ORDER BY position').all() as { id: string }[]
      ).map((g) => g.id)
      if (!ids.includes(p.data.groupId) || p.data.groupId === DESKTOP_GROUP_ID)
        return fail('not-found', 'no such group')
      const at = placeBefore(ids, p.data.groupId, p.data.before)
      if (at === null) return fail('gone', 'The list changed on the Mac. Try again.')
      moveGroupTo(p.data.groupId, at)
      await changed()
      return ok()
    }
    case 'lists.aheadBehind':
      return ok(await aheadBehind())
    case 'lists.clearChat': {
      const p = chatParam.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const chat = getChat(p.data.chatId)
      if (!chat) return fail('not-found', 'no such chat')
      // What is sent meanwhile waits, and starts the cleared chat.
      const gone = await whileDeleting(chat.id, async () => {
        // Gone before the messages are, or its last line would be the first of the cleared chat.
        const stopped = await stopAndWait(chat.id, agentPidsOf(chat.id), () => {
          const s = findSessionByChat(chat.id)
          if (s) stopAgent(s.id, 'phone: chat cleared', { quiet: true })
        })
        if (stopped) {
          clearChat(chat.id)
          turnStopped(chat.id, chat.workspaceId)
        }
        return stopped
      })
      if (gone === null)
        return fail('unavailable', 'This chat is being changed right now. Nothing was cleared.')
      if (!gone)
        return fail('unavailable', 'Its agent did not stop. Nothing was cleared. Try again.')
      broadcastToWindows('chat:cleared', { chatId: chat.id, workspaceId: chat.workspaceId })
      await changed()
      return ok()
    }
    case 'lists.branchInfo':
    case 'lists.mergeBranch':
    case 'lists.deleteBranch': {
      const p =
        method === 'lists.deleteBranch'
          ? branchDelete.safeParse(params)
          : branchMerge.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const root = getWorkspace(p.data.workspaceId)?.path
      if (!root) return fail('not-found', 'no such project')
      if (method === 'lists.branchInfo') {
        const found = await branchLoss(root, p.data.branch, chatIn)
        return found ? ok(found) : fail('not-found', `${p.data.branch} is no longer there.`)
      }
      const r =
        method === 'lists.mergeBranch'
          ? await mergeBranch(
              root,
              p.data.branch,
              chatIn,
              runsIn,
              (p.data as z.infer<typeof branchMerge>).into
            )
          : await deleteBranch(
              root,
              p.data.branch,
              (p.data as z.infer<typeof branchDelete>).rev,
              chatIn,
              runsIn
            )
      await changed()
      return ok(r)
    }
    case 'lists.saveSplit': {
      const p = splitSave.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const tiles: SavedSplit['tiles'] = []
      for (const chatId of new Set(p.data.chatIds)) {
        const c = getChat(chatId)
        if (!c || isIncognitoChat(chatId)) return fail('not-found', 'no such chat')
        tiles.push({ ws: c.workspaceId, chat: chatId })
      }
      if (tiles.length < 2) return fail('bad-params', 'a split is two chats or more')
      const list = savedSplits()
      const was = p.data.id ? list.find((s) => s.id === p.data.id) : undefined
      // Taken apart on the Mac meanwhile: said, never quietly made again.
      if (p.data.id && !was) return ok({ gone: true })
      if (was) {
        const now = mergeTiles(was, tiles, p.data.was)
        // Together they are one window, or more than eight: the Mac's stays, and the phone takes that over.
        if (!now) return fail('unavailable', 'The split changed on the Mac meanwhile.')
        await putSplits(list.map((s) => (s === was ? { ...was, ...now } : s)))
        return ok({ id: was.id, chatIds: now.tiles.map((t) => t.chat) })
      }
      const next: SavedSplit = {
        id: `split-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        tiles,
        focus: 0,
        orient: 'row',
        fr: null,
        zoom: null
      }
      await putSplits([next, ...list])
      return ok({ id: next.id, chatIds: tiles.map((t) => t.chat) })
    }
    case 'lists.removeSplit': {
      const p = splitRemove.safeParse(params)
      if (!p.success) return fail('bad-params', p.error.message)
      const list = savedSplits()
      // A window opened on the Mac meanwhile: the phone took apart another split than this.
      const known = (s: SavedSplit): boolean =>
        !p.data.was || s.tiles.every((t) => p.data.was!.includes(t.chat))
      const left = list.filter((s) => s.id !== p.data.id || !known(s))
      if (left.length !== list.length) await putSplits(left)
      return ok()
    }
    default:
      return null
  }
}
