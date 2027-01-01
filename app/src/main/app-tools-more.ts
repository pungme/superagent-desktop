import { chatForOthers, isKnownIncognito } from './incognito-ids'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { findProject } from '../shared/find-project'
import { buildsText } from '../shared/builds'
import { allProjects } from './dot-projects'
import { requestApproval } from './hooks'
import { registerManageTools } from './app-tools-manage'
import { broadcastToWindows } from './util'
import {
  archivedChats,
  archivedProjects,
  archiveChats,
  assignSpace,
  createSpace,
  deleteSpace,
  DEFAULT_SPACE_ID,
  DESKTOP_WORKSPACE_ID,
  getCard,
  getChat,
  getDb,
  getFullTree,
  getWorkspace,
  kvGet,
  listSpaces,
  removeCardAndTell,
  renameSpace,
  setActiveSpace,
  spacesChanged,
  spacesState
} from './store'

/**
 * The rest of Superagent's own features as tools (2026-12-17, "every function in superagent
 * should be able to have tool call or mcp"): archive, Favorites, duplicate and move a chat,
 * workspaces, archive a project, remove board items and contacts, skills, a few settings.
 * The audit behind the list is `.superagent/tool-coverage/GAPS.md`.
 *
 * Each tool calls the SAME function the window's menu or IPC handler calls (store.ts,
 * chat-actions.ts, favorites-schedule.ts, contacts.ts, dot-speak.ts…), never its own copy.
 * Deleting asks the person (requestApproval), as the window asks. Settings that could widen an
 * agent's own powers (Computer use, Accounts, Auto-allow, Logins, Phone/Remote control,
 * Connections, the Conductor's self-answer) are not here: `SEALED_SETTINGS` names them so the
 * agent can say where the person changes them. The Terminal pane has no tool on purpose
 * (CLAUDE.md, "The Terminal pane": no MCP tool may reach the person's own shell).
 */

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }
const said = (text: string, isError = false): Result => ({
  ...(isError ? { isError } : {}),
  content: [{ type: 'text', text }]
})

export interface MoreToolsContext {
  workspaceId: string
  sessionId: string
  chatId: string | null
}

/** Settings an agent may never change, and where the person does it. */
export const SEALED_SETTINGS: Record<string, string> = {
  computer_use: 'Settings → General → Superagent Control (Computer use)',
  accounts: 'Settings → Agents (accounts)',
  auto_allow: 'Settings → Conductor (Auto-allow)',
  self_answer: 'Answers, behind the settings button under the Conductor\'s message box (Settings → Conductor lists every Conductor)',
  logins: 'Settings → Logins',
  phone: 'Settings → Phone (pairing and remote control)',
  connections: 'Settings → Connections',
  agent_browser: 'Settings → General → Browser ("Agents use": it lets agents drive your own signed-in browser)',
  lid_awake: 'Settings → General (keeping the Mac awake with the lid closed asks for your password)',
  cleanup_agent: 'Settings → Advanced (Clean-up agent: Automatic, Ask me first or Off)',
  beta_updates: 'Settings → About (the update channel is your release choice)'
}

/** What app_set_setting may change: harmless, the person's own look and noise. */
export const SETTABLE = [
  'theme',
  'accent',
  'spoken_replies',
  'disk_auto_clean',
  'links_open_in',
  'keep_clis_updated'
] as const
const ACCENTS = ['default', 'pink', 'violet', 'blue', 'teal', 'green', 'amber']

const chatName = (c: { title: string | null }): string => `"${c.title ?? 'New chat'}"`

/**
 * A Conductor's Main or one of its agents is not a sidebar chat: the window offers no archive, move
 * or duplicate for it (the Conductor's own close, remove and Undo do that). Same for the tools, so an
 * agent cannot carry a Main off into Chats and leave the Conductor without its chat.
 */
export function conductorRole(chatId: string): 'main' | 'agent' | null {
  const db = getDb()
  const main = db.prepare('SELECT 1 FROM workspaces WHERE conductorChatId = ?').get(chatId)
  if (main) return 'main'
  const row = db.prepare('SELECT conductorParentId AS p FROM chats WHERE id = ?').get(chatId) as
    | { p: string | null }
    | undefined
  return row?.p ? 'agent' : null
}
const conductorRefusal = (role: 'main' | 'agent'): Result =>
  said(
    role === 'main'
      ? "That is a Conductor's own chat, not a sidebar chat: it is not archived, moved or copied (the Conductor's menu removes a Conductor)."
      : "That is one of a Conductor's agents: its Conductor closes or reopens it (conductor_close_session), it is not archived, moved or copied here.",
    true
  )

export function registerMoreAppTools(server: McpServer, ctx: MoreToolsContext): void {
  registerManageTools(server, ctx)
  const ask = (tool: string, preview: string): Promise<boolean> =>
    requestApproval(ctx.workspaceId, ctx.sessionId, `mcp__cove-browser__${tool}`, preview, 'permission')

  /** A project by what the user called it ("Computer" / "Chats" included when `withChats`). */
  const project = (
    name: string,
    withChats = false
  ): { id: string; name: string } | Result => {
    const all = allProjects().filter((p) => withChats || p.id !== DESKTOP_WORKSPACE_ID)
    const { match, candidates } = findProject(all, name)
    if (match) return match
    return said(
      candidates.length
        ? `More than one project fits "${name}": ${candidates.map((p) => p.name).join(', ')}. Ask the user which.`
        : `No project is called "${name}". The projects are: ${all.map((p) => p.name).join(', ')}.`,
      true
    )
  }

  /** A workspace (Space) by id or name, case-insensitive; a unique prefix is enough. */
  const space = (name: string): { id: string; name: string } | Result => {
    const all = listSpaces()
    const n = name.trim().toLowerCase()
    const exact = all.filter((s) => s.id === name || s.name.toLowerCase() === n)
    const hits = exact.length ? exact : all.filter((s) => s.name.toLowerCase().startsWith(n))
    if (hits.length === 1) return hits[0]
    return said(
      hits.length
        ? `More than one workspace fits "${name}": ${hits.map((s) => s.name).join(', ')}.`
        : `No workspace is called "${name}". The workspaces are: ${all.map((s) => s.name).join(', ')}.`,
      true
    )
  }

  // ── Chats: archive, Favorites, duplicate, move ─────────────────────────────

  server.registerTool(
    'app_archive_chat',
    {
      description:
        'Archive conversations (they leave the sidebar and wait in Archived, nothing is deleted), or bring archived ones back with archived: false. By the ids app_find_chats or app_archived give. Not this conversation itself.',
      inputSchema: {
        chatIds: z.array(z.string().min(1).max(100)).min(1).max(50),
        archived: z.boolean().default(true)
      }
    },
    async ({ chatIds, archived }) => {
      if (ctx.chatId && chatIds.includes(ctx.chatId))
        return said('That includes this conversation; it cannot archive itself.', true)
      const known = chatIds.filter((id) => getChat(id))
      if (!known.length) return said('None of those ids is a conversation.', true)
      for (const id of known) {
        const role = conductorRole(id)
        if (role) return conductorRefusal(role)
      }
      const changed = archiveChats(known, archived)
      const verb = archived ? 'Archived' : 'Brought back'
      return said(
        changed.length
          ? `${verb} ${changed.length} conversation${changed.length === 1 ? '' : 's'}${archived ? ' (in Archived; archived: false brings them back)' : ''}.`
          : `Nothing changed: ${known.length === 1 ? 'it was' : 'they were'} already ${archived ? 'archived' : 'not archived'}.`
      )
    }
  )

  server.registerTool(
    'app_archived',
    {
      description:
        "What is in Archived for the workspace on screen: archived conversations (id, title, project) and archived projects. app_archive_chat with archived: false brings a chat back, app_archive_project a project.",
      inputSchema: {}
    },
    async () => {
      const chats = archivedChats().filter((c) => !isKnownIncognito(c.id))
      const projects = archivedProjects()
      return said(
        `Archived conversations (${chats.length}):\n${
          chats
            .slice(0, 60)
            .map(
              (c) =>
                `  ${c.id}  ·  ${chatName(c)}  ·  ${c.workspaceId === DESKTOP_WORKSPACE_ID ? 'Chats' : (getWorkspace(c.workspaceId)?.name ?? 'a project')}`
            )
            .join('\n') || '  none'
        }${chats.length > 60 ? `\n  …and ${chats.length - 60} more` : ''}` +
          `\n\nArchived projects (${projects.length}):\n${
            projects.map((p) => `  ${p.name}  ·  ${p.chats} conversation${p.chats === 1 ? '' : 's'}`).join('\n') ||
            '  none'
          }`
      )
    }
  )

  server.registerTool(
    'app_favorite_chat',
    {
      description:
        'Add a conversation to Favorites in the sidebar, or take it off (favorite: false), as its right-click menu does.',
      inputSchema: { chatId: z.string().min(1).max(100), favorite: z.boolean() }
    },
    async ({ chatId, favorite }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      const { toggleFavorite } = await import('./favorites-schedule')
      toggleFavorite(chatId, favorite)
      return said(`${favorite ? 'Added' : 'Removed'} ${chatName(chat)} ${favorite ? 'to' : 'from'} Favorites.`)
    }
  )

  server.registerTool(
    'app_duplicate_chat',
    {
      description:
        "Make a copy of a conversation (its messages, as its menu's Duplicate chat does) and show the copy. Returns the copy's id.",
      inputSchema: { chatId: z.string().min(1).max(100) }
    },
    async ({ chatId }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      const role = conductorRole(chatId)
      if (role) return conductorRefusal(role)
      const { duplicateAndShow } = await import('./chat-actions')
      const copy = await duplicateAndShow(chatId)
      return copy
        ? said(`Copied ${chatName(chat)}; the copy is ${copy.chatId}.`)
        : said(`${chatName(chat)} could not be copied.`, true)
    }
  )

  server.registerTool(
    'app_move_chat',
    {
      description:
        'Move a conversation to another project (or to "Chats" for none), or to another workspace with `workspace`, as dragging it in the sidebar or its menu\'s Move to Workspace does. Give exactly one of project or workspace. A chat working in its own copy of a project stays in that project. Not this conversation itself.',
      inputSchema: {
        chatId: z.string().min(1).max(100),
        project: z.string().max(200).optional(),
        workspace: z.string().max(200).optional()
      }
    },
    async ({ chatId, project: toProject, workspace }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      if (chatId === ctx.chatId)
        return said('That is this conversation; it cannot move itself mid-turn.', true)
      const role = conductorRole(chatId)
      if (role) return conductorRefusal(role)
      if (!!toProject?.trim() === !!workspace?.trim())
        return said('Give exactly one of project or workspace.', true)
      const actions = await import('./chat-actions')
      if (workspace?.trim()) {
        const s = space(workspace)
        if ('content' in s) return s
        return actions.moveChatToSpaceAndTell(chatId, s.id)
          ? said(`Moved ${chatName(chat)} to the workspace ${s.name}.`)
          : said(`${chatName(chat)} could not be moved there (it may already be in it).`, true)
      }
      const name = toProject!.trim()
      const p = /^chats?$/i.test(name)
        ? { id: DESKTOP_WORKSPACE_ID, name: 'Chats' }
        : project(name, true)
      if ('content' in p) return p
      return actions.moveChatToProject(chatId, p.id)
        ? said(
            `Moved ${chatName(chat)} to ${p.name}. Its next message starts a fresh session there with the conversation so far.`
          )
        : said(
            `${chatName(chat)} stays where it is: it is already there, or it works in its own copy of its project.`,
            true
          )
    }
  )

  // ── Workspaces (Spaces) ───────────────────────────────────────────────────

  server.registerTool(
    'app_workspaces',
    {
      description:
        "Superagent's workspaces (the switcher at the top of the sidebar): each with its projects, and which one is on screen.",
      inputSchema: {}
    },
    async () => {
      const { spaces, active } = spacesState()
      const tree = getFullTree().flatMap((g) => g.workspaces)
      return said(
        spaces
          .map((s) => {
            const mine = tree.filter(
              (w) =>
                w.archivedAt == null &&
                (w.spaceId ?? DEFAULT_SPACE_ID) === s.id &&
                w.id !== DESKTOP_WORKSPACE_ID
            )
            return `${s.name}${s.id === active ? '  (on screen)' : ''}  ·  ${mine.length} project${mine.length === 1 ? '' : 's'}${mine.length ? `: ${mine.map((w) => w.name).slice(0, 30).join(', ')}` : ''}`
          })
          .join('\n') || 'There are no workspaces.'
      )
    }
  )

  server.registerTool(
    'app_workspace',
    {
      description:
        'Change the workspaces, as the switcher\'s menu does: "create" (name; switch: true to go there), "rename" (workspace, name), "switch" (workspace: show it), "assign" (project, workspace: file a project there), "delete" (workspace: its projects move to the first one left, nothing is deleted; the user is asked to confirm).',
      inputSchema: {
        action: z.enum(['create', 'rename', 'switch', 'assign', 'delete']),
        workspace: z.string().max(200).optional(),
        name: z.string().max(120).optional(),
        project: z.string().max(200).optional(),
        switch: z.boolean().optional()
      }
    },
    async ({ action, workspace, name, project: proj, switch: andSwitch }) => {
      if (action === 'create') {
        if (!name?.trim()) return said('Give the new workspace a name.', true)
        const id = createSpace(name)
        if (andSwitch) setActiveSpace(id)
        spacesChanged()
        return said(`Made the workspace ${name.trim()}${andSwitch ? ' and switched to it' : ''}.`)
      }
      if (!workspace?.trim()) return said('Say which workspace.', true)
      const s = space(workspace)
      if ('content' in s) return s
      if (action === 'rename') {
        if (!name?.trim()) return said('Give the new name.', true)
        if (!renameSpace(s.id, name)) return said('It could not be renamed.', true)
        spacesChanged()
        return said(`Renamed ${s.name} to ${name.trim()}.`)
      }
      if (action === 'switch') {
        setActiveSpace(s.id)
        spacesChanged()
        return said(`Superagent now shows the workspace ${s.name}.`)
      }
      if (action === 'assign') {
        if (!proj?.trim()) return said('Say which project to file there.', true)
        const p = project(proj)
        if ('content' in p) return p
        if (!assignSpace(p.id, s.id)) return said(`${p.name} could not be moved there.`, true)
        spacesChanged()
        return said(`${p.name} is now in the workspace ${s.name}.`)
      }
      // delete
      if (listSpaces().length < 2) return said('The last workspace cannot be deleted.', true)
      const yes = await ask(
        'app_workspace',
        `Delete the workspace "${s.name}".\nIts projects move to another workspace; no project or chat is deleted.`
      )
      if (!yes) return said('The user did not allow deleting it. Leave it as it is.', true)
      if (!deleteSpace(s.id)) return said('It could not be deleted.', true)
      spacesChanged()
      return said(`Deleted the workspace ${s.name}; its projects moved to ${listSpaces()[0]?.name ?? 'the first one'}.`)
    }
  )

  // ── Projects ──────────────────────────────────────────────────────────────

  server.registerTool(
    'app_archive_project',
    {
      description:
        "Archive a whole project (it leaves the sidebar, nothing is deleted; refused while an agent in it is working) or bring it back with archived: false, as its menu's Archive Project does.",
      inputSchema: { project: z.string().min(1).max(200), archived: z.boolean().default(true) }
    },
    async ({ project: name, archived }) => {
      if (!archived) {
        const hit = archivedProjects().find(
          (p) => p.id === name || p.name.toLowerCase() === name.trim().toLowerCase()
        )
        if (!hit) return said(`No archived project is called "${name}". app_archived lists them.`, true)
        const { archiveProject } = await import('./store')
        return archiveProject(hit.id, false)
          ? said(`${hit.name} is back in the sidebar.`)
          : said(`${hit.name} could not be brought back.`, true)
      }
      const p = project(name)
      if ('content' in p) return p
      if (p.id === ctx.workspaceId)
        return said("That is this conversation's own project; it cannot archive itself.", true)
      const { archiveProjectChecked } = await import('./chat-actions')
      const r = archiveProjectChecked(p.id)
      return r.ok
        ? said(`Archived ${p.name} (in Archived; archived: false brings it back).`)
        : said(r.why ?? `${p.name} could not be archived.`, true)
    }
  )

  // ── Board and contacts: removing asks ─────────────────────────────────────

  server.registerTool(
    'app_board_remove',
    {
      description:
        'Delete items from any project\'s todo board for good, by the ids app_board or board_list show (up to 50). The user is asked to confirm. To finish an item, move it to done instead.',
      inputSchema: { ids: z.array(z.string().min(1).max(100)).min(1).max(50) }
    },
    async ({ ids }) => {
      const cards = ids.map((id) => getCard(id)).filter((c): c is NonNullable<typeof c> => !!c)
      if (!cards.length) return said('None of those ids is an item on a board.', true)
      const yes = await ask(
        'app_board_remove',
        `Delete ${cards.length} board item${cards.length === 1 ? '' : 's'} for good:\n${cards
          .slice(0, 12)
          .map((c) => `${getWorkspace(c.workspaceId)?.name ?? 'a project'}: ${c.title}`)
          .join('\n')}${cards.length > 12 ? `\n…and ${cards.length - 12} more` : ''}`
      )
      if (!yes) return said('The user did not allow deleting them. Leave them as they are.', true)
      for (const c of cards) removeCardAndTell(c.id)
      return said(`Deleted ${cards.length} item${cards.length === 1 ? '' : 's'}.`)
    }
  )

  server.registerTool(
    'contacts_remove',
    {
      description:
        "Delete contacts from this project's CRM for good, by the ids contacts_list shows (up to 50). The user is asked to confirm. To record a no, use contacts_update with status no instead.",
      inputSchema: { ids: z.array(z.string().min(1).max(100)).min(1).max(50) }
    },
    async ({ ids }) => {
      const { getContact, deleteContact } = await import('./contacts')
      const people = ids.map((id) => getContact(id)).filter((c): c is NonNullable<typeof c> => !!c)
      if (!people.length) return said('None of those ids is a contact.', true)
      const yes = await ask(
        'contacts_remove',
        `Delete ${people.length} contact${people.length === 1 ? '' : 's'} for good:\n${people
          .slice(0, 12)
          .map((c) => c.name)
          .join('\n')}${people.length > 12 ? `\n…and ${people.length - 12} more` : ''}`
      )
      if (!yes) return said('The user did not allow deleting them. Leave them as they are.', true)
      let n = 0
      for (const c of people) if (deleteContact(c.id)) n++
      return said(`Deleted ${n} contact${n === 1 ? '' : 's'}.`)
    }
  )

  // ── Builds (read) ─────────────────────────────────────────────────────────

  server.registerTool(
    'app_builds',
    {
      description:
        'What a project has released and what waits (its Builds view): the newest stable, beta and TestFlight build, a release that runs now with its steps and time left, a failed one, and the changes in no build yet. With the person\'s App Store Connect key also version, build number and status at Apple (processing, testers, review, refused, live). Read only.',
      inputSchema: { project: z.string().max(200).optional() }
    },
    async ({ project: name }) => {
      let id = ctx.workspaceId
      if (name?.trim()) {
        const p = project(name)
        if ('content' in p) return p
        id = p.id
      }
      const { buildsNow } = await import('./builds')
      return said(
        buildsText(await buildsNow(id), getWorkspace(id)?.name ?? 'This project', Date.now())
      )
    }
  )

  // ── Skills (read) ─────────────────────────────────────────────────────────

  server.registerTool(
    'app_skills',
    {
      description:
        "The skills and slash commands Superagent's agents have (what Settings → Skills lists): the global ones, and a project's own when `project` is given (else this conversation's project).",
      inputSchema: {
        project: z.string().max(200).optional(),
        agent: z.enum(['claude', 'codex', 'antigravity']).optional()
      }
    },
    async ({ project: name, agent }) => {
      let path: string | undefined
      if (name?.trim()) {
        const p = project(name)
        if ('content' in p) return p
        path = getWorkspace(p.id)?.path ?? undefined
      } else if (ctx.workspaceId !== DESKTOP_WORKSPACE_ID) {
        path = getWorkspace(ctx.workspaceId)?.path ?? undefined
      }
      const { discoverSkills } = await import('./skills')
      const list = discoverSkills(path, agent ?? 'claude')
      return said(
        list.length
          ? list
              .map(
                (s) =>
                  `${s.kind === 'command' ? '/' : ''}${s.name}  ·  ${s.scope}${s.description ? `  ·  ${s.description.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`
              )
              .join('\n')
          : 'No skills or commands found.'
      )
    }
  )

  // ── About and settings ────────────────────────────────────────────────────

  server.registerTool(
    'app_about',
    {
      description:
        "Superagent's own facts and the settings agents may read: version, update channel (beta or stable), whether an update waits for a restart, appearance, spoken replies, automatic disk cleaning, keeping the agent CLIs up to date. Also says which settings are the person's alone.",
      inputSchema: {}
    },
    async () => {
      const { app } = await import('electron')
      const updater = await import('./updater')
      const { autoCleanEnabled } = await import('./disk-sweep')
      const { cliAutoUpdateOn } = await import('./cli-updater')
      const { spokenRepliesMuted } = await import('./dot-speak')
      return said(
        [
          `Superagent ${app.getVersion()}`,
          `Update channel: ${updater.betaUpdatesEnabled() ? 'beta' : 'stable'}${updater.isUpdateDownloaded() ? ' · an update is downloaded and installs on the next restart' : ''}`,
          `theme: ${kvGet('cove.theme') || 'system'}`,
          `accent: ${kvGet('cove.accent') || 'default'}`,
          `links_open_in: ${kvGet('cove.linkTarget') === 'system' ? 'system browser' : 'superagent browser'}`,
          `spoken_replies: ${spokenRepliesMuted() ? 'off (muted)' : 'on'}`,
          `disk_auto_clean: ${autoCleanEnabled() ? 'on' : 'off'}`,
          `Keep agent CLIs up to date: ${cliAutoUpdateOn() ? 'on' : 'off'}`,
          '',
          `app_set_setting can change: ${SETTABLE.join(', ')}.`,
          `The person's alone (no tool changes them; tell them where): ${Object.values(SEALED_SETTINGS).join('; ')}.`
        ].join('\n')
      )
    }
  )

  server.registerTool(
    'app_set_setting',
    {
      description:
        'Change one of the settings an agent may change, as Settings does: theme ("light", "dark" or "system"), spoken_replies ("on" or "off": Superagent Control reading answers aloud), disk_auto_clean ("on" or "off": clearing regenerable build caches when the disk runs low). Computer use, accounts, Auto-allow, logins, the phone and connections are the person\'s alone: say where they change them.',
      inputSchema: {
        setting: z.string().min(1).max(60),
        value: z.string().min(1).max(20)
      }
    },
    async ({ setting, value }) => {
      const key = setting.trim().toLowerCase().replace(/[\s-]+/g, '_')
      if (SEALED_SETTINGS[key])
        return said(
          `That is the person's setting alone; no tool changes it. They change it in ${SEALED_SETTINGS[key]}.`,
          true
        )
      const v = value.trim().toLowerCase()
      const onOff = (): boolean | null => (v === 'on' || v === 'true' ? true : v === 'off' || v === 'false' ? false : null)
      if (key === 'theme' || key === 'appearance') {
        if (!['light', 'dark', 'system'].includes(v))
          return said('theme is "light", "dark" or "system".', true)
        // The window applies it through its own store (state.ts setTheme), as the Settings picker does.
        broadcastToWindows('app:set-theme', { theme: v })
        return said(`Superagent's appearance is now ${v}.`)
      }
      if (key === 'spoken_replies') {
        const on = onOff()
        if (on === null) return said('spoken_replies is "on" or "off".', true)
        const { setSpokenRepliesMuted } = await import('./dot-speak')
        setSpokenRepliesMuted(!on)
        return said(`Spoken replies are ${on ? 'on' : 'off'}.`)
      }
      // The window's own preferences: written by the window as Settings does (it mirrors them to kv).
      if (key === 'accent') {
        if (!ACCENTS.includes(v)) return said(`accent is one of: ${ACCENTS.join(', ')}.`, true)
        broadcastToWindows('app:set-accent', { accent: v })
        return said(`The accent colour is now ${v}.`)
      }
      if (key === 'links_open_in') {
        const target = v === 'system' || v === 'system browser' ? 'system' : v === 'superagent' || v === 'pane' ? 'pane' : null
        if (!target) return said('links_open_in is "superagent" or "system".', true)
        broadcastToWindows('app:set-pref', { key: 'cove.linkTarget', value: target })
        return said(`Links open in ${target === 'system' ? "the Mac's browser" : "Superagent's browser"} now.`)
      }
      if (key === 'keep_clis_updated') {
        const on = onOff()
        if (on === null) return said('keep_clis_updated is "on" or "off".', true)
        broadcastToWindows('app:set-pref', { key: 'cove.cliAutoUpdate', value: on ? '1' : '0' })
        return said(`Keeping the agent CLIs up to date is ${on ? 'on' : 'off'}.`)
      }
      if (key === 'disk_auto_clean') {
        const on = onOff()
        if (on === null) return said('disk_auto_clean is "on" or "off".', true)
        const { setAutoClean } = await import('./disk-sweep')
        setAutoClean(on)
        return said(`Automatic disk cleaning is ${on ? 'on' : 'off'}.`)
      }
      return said(`No setting "${setting}" an agent may change. Those are: ${SETTABLE.join(', ')}.`, true)
    }
  )
}
