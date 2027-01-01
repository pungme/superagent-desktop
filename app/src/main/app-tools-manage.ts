import { chatForOthers } from './incognito-ids'
import { OWN_TIME_WORDS } from '../shared/app-schedule'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { existsSync, statSync } from 'fs'
import { basename, isAbsolute, resolve } from 'path'
import { homedir } from 'os'
import { z } from 'zod'
import { requestApproval } from './hooks'
import { watchYes } from './watch-ask'
import { WATCH_DENY_REASON } from './watch-turn'
import { broadcastToWindows } from './util'
import {
  addProjectWorkspace,
  createGroupFirst,
  deleteGroup,
  DESKTOP_WORKSPACE_ID,
  FLAT_GROUP,
  getChat,
  getFullTree,
  getWorkspace,
  moveGroupTo,
  moveWorkspaceToGroup,
  TABS_GROUP,
  updateGroup
} from './store'
import { allProjects } from './dot-projects'
import { findProject } from '../shared/find-project'

/**
 * Batch 2 of "every function in superagent should be able to have tool call or mcp" (see
 * app-tools-more.ts and `.superagent/tool-coverage/GAPS.md`): sidebar groups, adding and removing a
 * project, editing a routine, split view, unread marks, and Clean now. Each calls what the
 * window's own handler calls; adding and removing a project ask the person.
 */

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }
const said = (text: string, isError = false): Result => ({
  ...(isError ? { isError } : {}),
  content: [{ type: 'text', text }]
})

export interface ManageToolsContext {
  workspaceId: string
  sessionId: string
  chatId: string | null
}

/** Folders that are never a project: the whole disk, the home folder itself, system places. */
export function refusedProjectFolder(path: string, home = homedir()): string | null {
  const p = resolve(path)
  if (p === '/' || p === home) return 'That is the whole disk or the whole home folder, not a project.'
  if (/^\/(System|Library|usr|bin|sbin|etc|private|var|dev|Volumes)(\/|$)/.test(p) && !p.startsWith(home))
    return 'That is a system folder, not a project.'
  if (p === resolve(home, 'Library') || p.startsWith(resolve(home, 'Library') + '/'))
    return 'The Library folder holds app data, not a project.'
  return null
}

export function registerManageTools(server: McpServer, ctx: ManageToolsContext): void {
  const ask = (tool: string, preview: string): Promise<boolean> =>
    requestApproval(ctx.workspaceId, ctx.sessionId, `mcp__cove-browser__${tool}`, preview, 'permission')

  const project = (name: string): { id: string; name: string } | Result => {
    const { match, candidates } = findProject(
      allProjects().filter((p) => p.id !== DESKTOP_WORKSPACE_ID),
      name
    )
    return (
      match ??
      said(
        candidates.length
          ? `More than one project fits "${name}": ${candidates.map((p) => p.name).join(', ')}. Ask the user which.`
          : `No project is called "${name}".`,
        true
      )
    )
  }
  const told = (): void => broadcastToWindows('projects:changed', {})

  // ── Sidebar groups ────────────────────────────────────────────────────────

  const userGroups = (): ReturnType<typeof getFullTree> =>
    getFullTree().filter((g) => g.name !== FLAT_GROUP && g.name !== TABS_GROUP)
  const groupNamed = (name: string): ReturnType<typeof getFullTree>[number] | Result => {
    const n = name.trim().toLowerCase()
    const all = userGroups()
    const hits = all.filter((g) => g.id === name || g.name.toLowerCase() === n)
    const found = hits.length ? hits : all.filter((g) => g.name.toLowerCase().startsWith(n))
    if (found.length === 1) return found[0]
    return said(
      found.length
        ? `More than one group fits "${name}": ${found.map((g) => g.name).join(', ')}.`
        : `No group is called "${name}". The groups are: ${all.map((g) => g.name).join(', ') || 'none'}.`,
      true
    )
  }

  server.registerTool(
    'app_group',
    {
      description:
        'The sidebar\'s project groups, as its menus do: "list" (each group with its projects), "create" (name; it goes first), "rename" (group, name), "color" (group, color as #hex), "collapse" / "expand" (group), "move" (group, position: 0 = first), "file" (project, group, optional position: put a project in a group; leave `group` out to take it out into the loose list), "delete" (group: its projects stay and become loose, the user is asked to confirm). Names match case-insensitively; a unique start is enough.',
      inputSchema: {
        action: z.enum(['list', 'create', 'rename', 'color', 'collapse', 'expand', 'move', 'file', 'delete']),
        group: z.string().max(200).optional(),
        name: z.string().max(120).optional(),
        color: z.string().max(20).optional(),
        project: z.string().max(200).optional(),
        position: z.number().int().min(0).max(500).optional()
      }
    },
    async ({ action, group, name, color, project: proj, position }) => {
      if (action === 'list') {
        const lines = userGroups().map(
          (g) =>
            `${g.name}  ·  ${g.color}${g.collapsed ? '  ·  collapsed' : ''}  ·  ${g.workspaces.filter((w) => w.archivedAt == null).length} project${g.workspaces.length === 1 ? '' : 's'}: ${
              g.workspaces
                .filter((w) => w.archivedAt == null && w.kind !== 'browser')
                .map((w) => w.name)
                .slice(0, 25)
                .join(', ') || 'none'
            }`
        )
        return said(lines.join('\n') || 'There are no groups: every project is in the loose list.')
      }
      if (action === 'create') {
        if (!name?.trim()) return said('Give the group a name.', true)
        createGroupFirst(name.trim())
        told()
        return said(`Made the group ${name.trim()} (first in the list).`)
      }
      if (action === 'file') {
        if (!proj?.trim()) return said('Say which project.', true)
        const p = project(proj)
        if ('content' in p) return p
        let target: string
        if (group?.trim()) {
          const g = groupNamed(group)
          if ('content' in g) return g
          target = g.id
        } else {
          const flat = getFullTree().find((g) => g.name === FLAT_GROUP)
          if (!flat) return said('There is no loose list to put it in.', true)
          target = flat.id
        }
        moveWorkspaceToGroup(p.id, target, position ?? 0)
        told()
        return said(`${p.name} is now ${group?.trim() ? `in ${group.trim()}` : 'in the loose list'}.`)
      }
      if (!group?.trim()) return said('Say which group.', true)
      const g = groupNamed(group)
      if ('content' in g) return g
      if (action === 'rename') {
        if (!name?.trim()) return said('Give the new name.', true)
        updateGroup(g.id, { name: name.trim() })
        told()
        return said(`Renamed ${g.name} to ${name.trim()}.`)
      }
      if (action === 'color') {
        if (!color || !/^#[0-9a-fA-F]{6}$/.test(color)) return said('Give the colour as #rrggbb.', true)
        updateGroup(g.id, { color })
        told()
        return said(`${g.name} is now ${color}.`)
      }
      if (action === 'collapse' || action === 'expand') {
        updateGroup(g.id, { collapsed: action === 'collapse' ? 1 : 0 })
        told()
        return said(`${g.name} is ${action === 'collapse' ? 'collapsed' : 'open'}.`)
      }
      if (action === 'move') {
        moveGroupTo(g.id, position ?? 0)
        told()
        return said(`${g.name} moved to place ${(position ?? 0) + 1}.`)
      }
      // delete
      const yes = await ask(
        'app_group',
        `Delete the group "${g.name}".\nIts ${g.workspaces.length} project${g.workspaces.length === 1 ? '' : 's'} stay in Superagent and become loose; nothing else is deleted.`
      )
      if (!yes) return said('The user did not allow deleting it. Leave it as it is.', true)
      if (!deleteGroup(g.id)) return said('That group cannot be deleted.', true)
      told()
      return said(`Deleted the group ${g.name}; its projects are loose now.`)
    }
  )

  // ── Add and remove a project ──────────────────────────────────────────────

  server.registerTool(
    'app_add_project',
    {
      description:
        'Add a folder on this Mac to Superagent as a project (the sidebar\'s "add project"). `path` is an absolute folder, `name` optional (else the folder\'s name). The user is asked to allow it: a project is where an agent works. Not for the whole disk, the home folder or system and Library folders. Use clone_repo to fetch a repository first.',
      inputSchema: { path: z.string().min(1).max(1000), name: z.string().max(120).optional() }
    },
    async ({ path, name }) => {
      if (!isAbsolute(path)) return said('Give an absolute path.', true)
      const dir = resolve(path)
      if (!existsSync(dir) || !statSync(dir).isDirectory())
        return said(`${dir} is not a folder on this Mac.`, true)
      const refused = refusedProjectFolder(dir)
      if (refused) return said(refused, true)
      const existing = getFullTree()
        .flatMap((g) => g.workspaces)
        .find((w) => w.path === dir && w.archivedAt == null)
      if (existing) return said(`${existing.name} already is a project at ${dir}.`)
      const label = name?.trim() || basename(dir)
      const yes = await ask(
        'app_add_project',
        `Add the folder ${dir} to Superagent as the project "${label}".\nAgents working in it can read and change what is in that folder.`
      )
      if (!yes) return said('The user did not allow adding it. Do not add it another way.', true)
      const id = addProjectWorkspace(label, dir)
      told()
      return said(`Added ${label} (${dir}) as a project (id ${id}). app_new_chat starts a conversation in it.`)
    }
  )

  server.registerTool(
    'app_delete_project',
    {
      description:
        "Remove a project from Superagent for good: its conversations, routines and browser tabs go, any agent working in it is stopped. The folder on disk and its git are never touched. The user is asked to confirm. To keep the conversations, use app_archive_project. Not this conversation's own project.",
      inputSchema: { project: z.string().min(1).max(200) }
    },
    async ({ project: name }) => {
      const p = project(name)
      if ('content' in p) return p
      if (p.id === ctx.workspaceId)
        return said("That is this conversation's own project; it cannot remove itself.", true)
      const ws = getWorkspace(p.id)
      const chats = (await import('./store')).listAllChats().filter((c) => c.workspaceId === p.id).length
      const yes = await ask(
        'app_delete_project',
        `Remove the project "${p.name}" from Superagent for good.\nIts ${chats} conversation${chats === 1 ? '' : 's'}, routines and browser tabs are deleted and any agent in it is stopped.\nThe folder${ws?.path ? ` ${ws.path}` : ''} on disk is not touched.`
      )
      if (!yes) return said('The user did not allow removing it. Leave it as it is.', true)
      const { removeProject } = await import('./chat-actions')
      return (await removeProject(p.id, 'asked for through an agent'))
        ? said(`Removed ${p.name} from Superagent. Its folder on disk is untouched.`)
        : said(`${p.name} could not be removed.`, true)
    }
  )

  // ── Routines: edit in place ───────────────────────────────────────────────

  server.registerTool(
    'app_routine_edit',
    {
      description:
        "Change what a routine says or how often it runs, in place, by the id app_routines gives (the Routines panel's edit). `intervalMinutes` is at least 60. A changed interval counts from now.",
      inputSchema: {
        id: z.string().min(1).max(100),
        prompt: z.string().min(1).max(8000).optional(),
        intervalMinutes: z.number().min(60).max(60 * 24 * 30).optional()
      }
    },
    async ({ id, prompt, intervalMinutes }) => {
      if (prompt === undefined && intervalMinutes === undefined)
        return said('Give a new prompt, a new intervalMinutes, or both.', true)
      const { listRoutines, updateRoutineAndTell } = await import('./routines')
      const it = listRoutines().find((r) => r.id === id)
      if (!it) return said(`There is no routine with the id "${id}".`, true)
      if (it.appId) return said(OWN_TIME_WORDS, true)
      if (
        !(await watchYes([ctx.chatId], ctx.workspaceId, 'app_routine_edit', `Change the routine to: ${prompt ?? it.prompt}${intervalMinutes ? ` (every ${intervalMinutes} minutes)` : ''}`, 'sets up work for later'))
      )
        return said(WATCH_DENY_REASON, true)
      if (!updateRoutineAndTell(id, { prompt, intervalMinutes }))
        return said('The routine could not be changed (an empty prompt is refused).', true)
      const r = listRoutines().find((x) => x.id === id)
      return said(
        `Updated: every ${r ? Math.round(r.intervalMs / 60_000) : intervalMinutes} min · ${(r?.prompt ?? prompt ?? '').replace(/\s+/g, ' ').slice(0, 160)}`
      )
    }
  )

  // ── Split view and unread marks (the window's own handlers) ───────────────

  server.registerTool(
    'app_split',
    {
      description:
        "Put a conversation beside the one on screen in split view (the chat menu's Open in Split), by the id app_find_chats gives. Up to eight windows fit; it shows beside the conversation the user is looking at.",
      inputSchema: { chatId: z.string().min(1).max(100) }
    },
    async ({ chatId }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      broadcastToWindows('app:split', { workspaceId: chat.workspaceId, chatId })
      return said(`${chat.title ? `"${chat.title}"` : 'The conversation'} is opening beside the one on screen.`)
    }
  )

  server.registerTool(
    'app_mark_chat',
    {
      description:
        'Mark a conversation unread (so it stands out in the sidebar) or read, as its menu does.',
      inputSchema: { chatId: z.string().min(1).max(100), unread: z.boolean() }
    },
    async ({ chatId, unread }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      broadcastToWindows('chat:mark', { chatId, unread })
      return said(`${chat.title ? `"${chat.title}"` : 'The conversation'} is marked ${unread ? 'unread' : 'read'}.`)
    }
  )

  // ── Disk ──────────────────────────────────────────────────────────────────

  server.registerTool(
    'app_clean_disk',
    {
      description:
        "Settings → Advanced → Clean now: clear what Superagent can regenerate (stale build output of finished agents, old simulator logs, wallpaper previews inside free simulators, rescue copies). Never your own files. Says what it freed and the biggest things left; another app's cache is never deleted from here.",
      inputSchema: {}
    },
    async () => {
      const { sweep } = await import('./disk-sweep')
      const { refreshBiggest } = await import('./disk-biggest')
      const { cleanedText } = await import('../shared/big-items')
      const note = await sweep('manual', true)
      const left = await refreshBiggest(true)
      return said(cleanedText(note?.bytes ?? 0, note?.items ?? 0, left?.items ?? []))
    }
  )
}
