import { chatForOthers, isKnownIncognito } from './incognito-ids'
import { OWN_TIME_WORDS, scheduleWords } from '../shared/app-schedule'
import { askToOpen } from './open-request'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { bringAppForward } from './app-hotkey'
import { dotOwns, switchDotProject } from './dot-link'
import { allProjects } from './dot-projects'
import { broadcastToWindows } from './util'
import { markTitledByPerson } from '../shared/agent-title'
import { inWorktree } from '../shared/worktree-path'
import { findProject } from '../shared/find-project'
import { rankChats, searchWords, type FindableChat } from '../shared/find-chat'
import { requestApproval, requestApprovalOutcome } from './hooks'
import { watchYes } from './watch-ask'
import { WATCH_DENY_REASON } from './watch-turn'
import {
  addCalendarEvent,
  addCard,
  chatsMentioning,
  activeSpaceId,
  createChat,
  DESKTOP_WORKSPACE_ID,
  ensureDesktopWorkspace,
  getChat,
  getWorkspace,
  listAllChats,
  listCalendarEvents,
  listCards,
  moveCard,
  revealSpaceOf,
  spacesChanged,
  markPendingBranch,
  removeCalendarEvent,
  searchChats,
  setChatPinned,
  setChatTitle,
  kvSet,
  updateCalendarEvent
} from './store'
import { isChatActive } from './companion/reaper'
import { receivedChatScope } from './user-app-guard'
import type { LookResult } from './project-look'
import { registerMoreAppTools } from './app-tools-more'
import { registerPromptLibraryTools } from './prompt-library-tools'

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }
const said = (text: string, isError = false): Result => ({
  ...(isError ? { isError } : {}),
  content: [{ type: 'text', text }]
})

/** When something was last used, in words short enough for a list. */
function ago(at: number, now = Date.now()): string {
  if (!at) return 'not used yet'
  const min = Math.round((now - at) / 60_000)
  if (min < 60) return min <= 1 ? 'just now' : `${min} min ago`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

/**
 * The agent's tools for Superagent itself: which projects there are, and
 * putting one in front of the user. "Open wepush", said to the dot or in any
 * chat, is the app's own window changing, not something to describe.
 */
/** Every chat as something a description can be matched against. */
async function findable(words: string[]): Promise<(FindableChat & { running: boolean })[]> {
  const projects = new Map(allProjects().map((p) => [p.id, p.name]))
  const home = ensureDesktopWorkspace().workspaceId
  // What was said in each chat, a word at a time: which words, and one line.
  const said = new Map<string, { words: Set<string>; snippet: string }>()
  for (const w of words) {
    // Every chat that says it, however long ago; then a line to show for the
    // ones recent enough to have one to hand.
    for (const chatId of await chatsMentioning(w)) {
      const s = said.get(chatId) ?? { words: new Set<string>(), snippet: '' }
      s.words.add(w)
      said.set(chatId, s)
    }
    for (const hit of await searchChats(w, 40)) {
      const s = said.get(hit.chatId)
      if (s && !s.snippet) s.snippet = hit.snippet
    }
  }
  return listAllChats()
    // Another chat's agent hears nothing of an incognito one, not even that a word was said in it.
    .filter((c) => !isKnownIncognito(c.id) && (c.title || said.has(c.id)))
    .map((c) => ({
      id: c.id,
      title: c.title ?? 'New chat',
      projectId: c.workspaceId,
      projectName:
        c.workspaceId === home || c.workspaceId === DESKTOP_WORKSPACE_ID
          ? 'Computer'
          : (projects.get(c.workspaceId) ?? ''),
      updatedAt: c.updatedAt,
      saidWords: [...(said.get(c.id)?.words ?? [])],
      // What was said about a stranger's app stays in that chat (user-app-guard.ts).
      snippet: receivedChatScope(c.id) ? undefined : said.get(c.id)?.snippet,
      running: isChatActive(c.id)
    }))
    .filter((c) => c.projectName)
}

const chatLine = (c: FindableChat & { running: boolean }): string =>
  `${c.id}  ·  "${c.title}"  ·  ${c.projectName}  ·  ${ago(c.updatedAt)}${c.running ? '  ·  working now' : ''}${c.snippet ? `\n    “${c.snippet.slice(0, 140)}”` : ''}`

/** Put a conversation in front of the user. */
function showChat(workspaceId: string, chatId: string): void {
  // A quiet test run has no window to raise, and must not raise one.
  if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
  askToOpen(workspaceId, chatId)
}

export interface AppToolsContext {
  workspaceId: string
  /** The chat calling, or its pane: who a question to the user comes from. */
  sessionId: string
  chatId: string | null
}

export function registerAppTools(server: McpServer, ctx: AppToolsContext): void {
  server.registerTool(
    'app_list_projects',
    {
      description:
        "The projects in Superagent, most recently used first, with the Computer (the Mac's own chat) at the top. Use it when the user names a project you are not sure of.",
      inputSchema: {}
    },
    async () =>
      said(
        allProjects()
          .map((p) => `${p.name}${p.path ? `  (${p.path})` : ''}  ·  ${ago(p.usedAt)}`)
          .join('\n') || 'There are no projects yet.'
      )
  )

  server.registerTool(
    'app_open_project',
    {
      description:
        'Switch Superagent to a project and bring its window to the front, when the user asks to open, go to, switch to or show a project ("open wepush", "take me to the portal"). Takes the name as they said it; part of a name is enough when only one project fits. This changes what the user is looking at, so only call it when they asked for that. Asked from the dot (the floating tile), it switches the dot to that project instead, without bringing the window up.',
      inputSchema: { name: z.string().min(1).max(200) }
    },
    async ({ name }) => {
      // Every workspace's projects: one in another workspace switches to it, as ⌘K does.
      const { match, candidates } = findProject(allProjects(), name)
      if (!match)
        return said(
          candidates.length
            ? `More than one project fits "${name}": ${candidates.map((p) => p.name).join(', ')}. Ask the user which.`
            : `No project is called "${name}". The projects are: ${allProjects()
                .map((p) => p.name)
                .join(', ')}.`,
          true
        )
      // Asked from the dot: the dot switches, and the window stays out of the
      // way, which is the point of asking from there.
      if (dotOwns(ctx.chatId) && switchDotProject(match.id))
        return said(`Superagent Control's panel is now on ${match.name}: the next request goes there.`)
      if (revealSpaceOf(match.id)) spacesChanged()
      // A quiet test run has no window to raise, and must not raise one.
      if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
      askToOpen(match.id, '')
      return said(`Superagent is now showing ${match.name}.`)
    }
  )

  server.registerTool(
    'app_find_chats',
    {
      description:
        'Find conversations in Superagent from how the user describes one: its topic, its project, something said in it ("the wepush chat about e2e testing", "where we fixed the header"). Returns the best fits with each one\'s id, title, project and when it was last used. Call this before app_open_chat, app_send_message or app_stop_chat when you were not given an id.',
      inputSchema: { query: z.string().min(1).max(300) }
    },
    async ({ query }) => {
      const found = rankChats(await findable(searchWords(query)), query)
      return said(
        found.length
          ? found.map(chatLine).join('\n')
          : `No conversation fits "${query}". app_list_projects says which projects there are; a new one can be started with app_new_chat.`
      )
    }
  )

  server.registerTool(
    'app_open_chat',
    {
      description:
        'Switch Superagent to a conversation and bring its window to the front, by the id app_find_chats gave. When the user describes a chat and one result clearly fits, open it without asking; when several fit equally, ask which.',
      inputSchema: { chatId: z.string().min(1).max(100) }
    },
    async ({ chatId }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      showChat(chat.workspaceId, chat.id)
      return said(`Superagent is now showing "${chat.title ?? 'New chat'}".`)
    }
  )

  server.registerTool(
    'app_status',
    {
      description:
        'What is going on in Superagent right now: the conversations whose agents are working, and the most recently used ones. Use it for "what is running?", "what was I doing?", "is the wepush one done?".',
      inputSchema: {}
    },
    async () => {
      const all = (await findable([])).filter((c) => c.id !== ctx.chatId)
      const running = all.filter((c) => c.running)
      const recent = [...all].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
      return said(
        `Working now (${running.length}):\n${running.map(chatLine).join('\n') || '  nothing'}\n\nRecently used:\n${recent.map(chatLine).join('\n') || '  nothing yet'}`
      )
    }
  )

  server.registerTool(
    'app_new_chat',
    {
      description:
        'Start a new conversation in a project (or in "Computer" for one that belongs to no project) and show it. With `message`, that is sent as its first message, so its own agent starts on it: use this to hand a job to a project ("start a chat in wepush to run the e2e tests"). Sending a message asks the user first. A Conductor passing the person\'s message on to another project uses conductor_hand_to_project instead (that project\'s Conductor, no card).',
      inputSchema: {
        project: z.string().min(1).max(200),
        message: z.string().max(8000).optional()
      }
    },
    async ({ project, message }, extra) => {
      const { match, candidates } = findProject(allProjects(), project)
      if (!match)
        return said(
          candidates.length
            ? `More than one project fits "${project}": ${candidates.map((p) => p.name).join(', ')}. Ask the user which.`
            : `No project is called "${project}".`,
          true
        )
      if (revealSpaceOf(match.id)) spacesChanged()
      // Before the wait for the person's yes: they may switch workspace meanwhile.
      const space = activeSpaceId()
      const text = message?.trim()
      if (text) {
        const o = await mayMessage(`a new chat in ${match.name}`, text, extra.signal)
        if (extra.signal.aborted) return said('The new-chat request was cancelled. Nothing was sent; no permission is pending.', true)
        if (o !== 'yes') return notAllowed(o, `new chat in ${match.name}`)
      }
      const wsId =
        match.id === DESKTOP_WORKSPACE_ID ? ensureDesktopWorkspace().workspaceId : match.id
      if (!getWorkspace(wsId)) return said('That project is gone.', true)
      const chatId = createChat(wsId, undefined, false, space)
      if (wsId !== DESKTOP_WORKSPACE_ID) markPendingBranch(chatId)
      broadcastToWindows('projects:changed', {})
      showChat(wsId, chatId)
      if (!text) return said(`Started a new conversation in ${match.name} (id ${chatId}).`)
      const { askFromDot } = await import('./companion/rpc')
      const sent = await askFromDot(chatId, text)
      return sent.ok
        ? said(`Started a conversation in ${match.name} (id ${chatId}) and its agent is on it.`)
        : said(
            `The conversation was started (id ${chatId}) but the message was not sent: ${sent.error}`,
            true
          )
    }
  )

  /** A message to another conversation's agent is the user speaking: they are asked. */
  const mayMessage = (
    where: string, text: string, signal?: AbortSignal
  ): Promise<'yes' | 'no' | 'expired'> =>
    requestApprovalOutcome(
      ctx.workspaceId,
      ctx.sessionId,
      'mcp__cove-browser__app_send_message',
      `Send to ${where}:\n${text.slice(0, 600)}`,
      'permission',
      undefined,
      false,
      signal
    )
  /** What the tool says when the card was not a yes. */
  const notAllowed = (o: 'no' | 'expired', kind: string): Result =>
    o === 'expired'
      ? said(
          `Nobody answered the card in 4 minutes, so nothing was sent and the card is gone. Tell the person in one line that the ${kind} waits for their OK, and try again once they say yes. A message about another project's work goes to its Conductor with conductor_hand_to_project instead, which needs no card.`,
          true
        )
      : said('The user did not allow that message. Do not send it another way.', true)

  server.registerTool(
    'app_send_message',
    {
      description:
        'Send a message into another conversation, as the user would type it there, so that conversation\'s agent acts on it ("tell the wepush chat to rerun the tests"). The user is asked to allow each one. Not for this conversation itself.',
      inputSchema: { chatId: z.string().min(1).max(100), text: z.string().min(1).max(8000) }
    },
    async ({ chatId, text }, extra) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      if (chatId === ctx.chatId) return said('That is this conversation: just answer here.', true)
      const o = await mayMessage(`"${chat.title ?? 'New chat'}"`, text.trim(), extra.signal)
      if (extra.signal.aborted) return said('The message request was cancelled. Nothing was sent; no permission is pending.', true)
      if (o !== 'yes') return notAllowed(o, `message to "${chat.title ?? 'New chat'}"`)
      const { askFromDot } = await import('./companion/rpc')
      const sent = await askFromDot(chatId, text.trim())
      return sent.ok
        ? said(
            `Sent to "${chat.title ?? 'New chat'}". Its agent is working on it; app_status says when it is done.`
          )
        : said(`Not sent: ${sent.error}`, true)
    }
  )

  server.registerTool(
    'app_stop_chat',
    {
      description:
        'Stop the agent that is working in another conversation, as its Stop button does.',
      inputSchema: { chatId: z.string().min(1).max(100) }
    },
    async ({ chatId }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      const { stopFromDot } = await import('./companion/rpc')
      const stopped = await stopFromDot(chatId)
      return said(
        stopped
          ? `Stopped "${chat.title ?? 'New chat'}".`
          : `"${chat.title ?? 'New chat'}" was not working, so there was nothing to stop.`
      )
    }
  )

  server.registerTool(
    'app_rename_chat',
    {
      description: 'Give a conversation a new name.',
      inputSchema: { chatId: z.string().min(1).max(100), title: z.string().min(1).max(120) }
    },
    async ({ chatId, title }) => {
      if (!getChat(chatId)) return said(`There is no conversation with the id "${chatId}".`, true)
      setChatTitle(chatId, title.trim())
      // Asked by the person (app_* tools act on their word): theirs, never renamed for them.
      markTitledByPerson(kvSet, chatId)
      broadcastToWindows('projects:changed', {})
      return said(`Renamed to "${title.trim()}".`)
    }
  )

  server.registerTool(
    'app_pin_chat',
    {
      description: 'Pin a conversation to the top of the sidebar, or unpin it.',
      inputSchema: { chatId: z.string().min(1).max(100), pinned: z.boolean() }
    },
    async ({ chatId, pinned }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      setChatPinned(chatId, pinned)
      broadcastToWindows('projects:changed', {})
      return said(`${pinned ? 'Pinned' : 'Unpinned'} "${chat.title ?? 'New chat'}".`)
    }
  )

  /** A project by what the user called it, or what to tell the agent instead. */
  const projectNamed = (name: string): { id: string; name: string } | Result => {
    // Every workspace's projects: a board or a name does not change the screen.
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

  // Loaded when used: it pulls in Electron's dialogs and windows, which tests of these tools do not have.
  const lookIpc = (): Promise<typeof import('./project-look-ipc')> => import('./project-look-ipc')
  /** The project a look tool is about: the one named, else this conversation's own. */
  const lookTarget = (project?: string): { id: string; name: string } | Result => {
    if (project && project.trim()) return projectNamed(project)
    const ws = getWorkspace(ctx.workspaceId)
    if (!ws || ws.id === DESKTOP_WORKSPACE_ID)
      return said('Say which project: this conversation is not in one.', true)
    return { id: ws.id, name: ws.name }
  }
  const lookAnswer = (r: LookResult, what: string): Result =>
    !r.ok ? said(r.why, true) : said(r.line ? `${r.line}.${what ? ` ${what}` : ''}` : 'Nothing changed: it already looks like that.')

  server.registerTool(
    'app_rename_project',
    {
      description:
        "Change the name a project shows under in Superagent: the sidebar, headers, the Conductor's card, the phone and the iPad. " +
        'Display only: the folder on disk and git are never renamed. `name` null (or reset: true) puts back the folder\'s own name. ' +
        'The person can undo it (app_undo_project_look). Omit `project` for this conversation\'s own project.',
      inputSchema: {
        project: z.string().max(200).optional(),
        name: z.string().max(200).nullable().optional(),
        reset: z.boolean().optional()
      }
    },
    async ({ project, name, reset }) => {
      const p = lookTarget(project)
      if ('content' in p) return p
      if (!reset && (name === undefined || name === null || !name.trim()))
        return said('Give the new name, or reset: true for the folder\'s own name.', true)
      const { setProjectLook } = await lookIpc()
      return lookAnswer(
        setProjectLook(p.id, { name: reset || name == null ? null : name }, ctx.chatId),
        'The folder on disk keeps its name; the phone shows the new one too.'
      )
    }
  )

  server.registerTool(
    'app_set_project_icon',
    {
      description:
        "Set a project's icon (its badge in the sidebar, headers, the Conductor's card, the phone and the iPad). Exactly one of: " +
        '`image` (an absolute path to a png, jpg, svg, gif, webp, heic or icns on this Mac), `emoji` (one emoji on a colour), ' +
        '`letters` (1-3 letters on a colour), or reset: true (back to the icon found in the folder). `color`: red, orange, yellow, ' +
        'green, teal, blue, indigo, purple, pink, brown, gray, black or a #hex (default blue). Omit `project` for this ' +
        "conversation's own project. The person can undo it (app_undo_project_look).",
      inputSchema: {
        project: z.string().max(200).optional(),
        image: z.string().max(2000).optional(),
        emoji: z.string().max(40).optional(),
        letters: z.string().max(10).optional(),
        color: z.string().max(40).optional(),
        reset: z.boolean().optional()
      }
    },
    async ({ project, image, emoji, letters, color, reset }) => {
      const p = lookTarget(project)
      if ('content' in p) return p
      const given = [image, emoji, letters].filter((x) => x && x.trim()).length + (reset ? 1 : 0)
      if (given !== 1) return said('Give exactly one of image, emoji, letters or reset: true.', true)
      const { iconFromRequest, setProjectLook } = await lookIpc()
      if (reset) return lookAnswer(setProjectLook(p.id, { icon: null }, ctx.chatId), '')
      const icon = await iconFromRequest({ image, emoji, letters, color })
      if (!icon.ok) return said(icon.why, true)
      return lookAnswer(setProjectLook(p.id, { icon: icon.png }, ctx.chatId), 'It shows on the phone too.')
    }
  )

  server.registerTool(
    'app_undo_project_look',
    {
      description:
        "Undo the last change to a project's name or icon (made by the person or an agent). Omit `project` for this conversation's own project.",
      inputSchema: { project: z.string().max(200).optional() }
    },
    async ({ project }) => {
      const p = lookTarget(project)
      if ('content' in p) return p
      const { undoLook } = await lookIpc()
      return lookAnswer(undoLook(p.id, ctx.chatId), '')
    }
  )

  server.registerTool(
    'app_board',
    {
      description:
        'Read the todo board of ANY project, by the project\'s name: every item with its stage (todo, doing, testing, done) and title. board_list only sees this conversation\'s own project; use this for "what is on the wepush todo?".',
      inputSchema: { project: z.string().min(1).max(200) }
    },
    async ({ project }) => {
      const p = projectNamed(project)
      if ('content' in p) return p
      const cards = listCards(p.id)
      if (!cards.length) return said(`${p.name}'s board is empty.`)
      const stages = ['doing', 'testing', 'todo', 'done']
      return said(
        `${p.name}:\n` +
          stages
            .map((stage) => {
              const mine = cards.filter((c) => c.status === stage)
              return mine.length
                ? `${stage} (${mine.length})\n${mine
                    .slice(0, stage === 'done' ? 8 : 40)
                    .map((c) => `  - ${c.title}  [${c.id}]`)
                    .join('\n')}`
                : ''
            })
            .filter(Boolean)
            .join('\n')
      )
    }
  )

  server.registerTool(
    'app_board_add',
    {
      description:
        'Add an item to the todo board of ANY project, by the project\'s name ("put a card on the portal board to fix the header"). For this conversation\'s own project, board_add is the same thing.',
      inputSchema: {
        project: z.string().min(1).max(200),
        title: z.string().min(1).max(300),
        body: z.string().max(8000).optional()
      }
    },
    async ({ project, title, body }) => {
      const p = projectNamed(project)
      if ('content' in p) return p
      const card = addCard(p.id, title.trim(), { body: body?.trim() || undefined, status: 'todo' })
      broadcastToWindows('board:changed', { workspaceId: p.id })
      return said(`Added "${card.title}" to ${p.name}'s todo.`)
    }
  )

  server.registerTool(
    'app_board_move',
    {
      description:
        'Move an item on any project\'s todo board to another stage (todo, doing, testing, done), by the id app_board shows in brackets. "Mark the header one done on the portal board."',
      inputSchema: {
        id: z.string().min(1).max(100),
        status: z.enum(['todo', 'doing', 'testing', 'done'])
      }
    },
    async ({ id, status }) => {
      const card = moveCard(id, status, null)
      if (!card) return said(`There is no item with the id "${id}".`, true)
      broadcastToWindows('board:changed', { workspaceId: card.workspaceId })
      return said(`"${card.title}" is now in ${status}.`)
    }
  )

  server.registerTool(
    'app_delete_chat',
    {
      description:
        'Delete a conversation for good: its messages, and its own copy of the project with any changes that were not kept (the copy stays while another conversation works in it). The user is asked to confirm each one. Not for this conversation itself.',
      inputSchema: { chatId: z.string().min(1).max(100) }
    },
    async ({ chatId }) => {
      const chat = chatForOthers(getChat(chatId))
      if (!chat) return said(`There is no conversation with the id "${chatId}".`, true)
      if (chatId === ctx.chatId)
        return said('That is this conversation; it cannot delete itself.', true)
      const { copyStaysNow } = await import('./chat-copy')
      const kept = chat.cwd && inWorktree(chat.cwd) ? await copyStaysNow(chat.cwd, [chatId]) : undefined
      const yes = await requestApproval(
        ctx.workspaceId,
        ctx.sessionId,
        'mcp__cove-browser__app_delete_chat',
        `Delete the conversation "${chat.title ?? 'New chat'}" for good.\n${kept ? `Its messages go. ${kept}` : 'Its messages go, and any changes in its own copy of the project that were not kept.'}`,
        'permission'
      )
      if (!yes) return said('The user did not allow deleting it. Leave it as it is.', true)
      const { deleteChatFully } = await import('./companion/rpc')
      const { stays } = await deleteChatFully(chatId, 'asked for through an agent', {
        folderStays: !!kept
      })
      return said(`Deleted "${chat.title ?? 'New chat'}".${stays ? ` ${stays}` : ''}`)
    }
  )

  // Superagent's own calendar (the one on the Today view and in the Calendar app).
  // Without these the agent could only write an .ics file and ask the user to open it.
  const WHEN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/
  const when = z
    .string()
    .regex(WHEN, 'Use YYYY-MM-DD for a whole day or YYYY-MM-DDTHH:mm for a time (local).')
  const day = (d: Date): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const line = (e: {
    id: string
    title: string
    start: string
    end: string | null
    notes: string
  }): string =>
    `${e.id}  ·  ${e.start.replace('T', ' ')}${e.end ? ` to ${e.end.replace('T', ' ')}` : ''}  ·  ${e.title}${e.notes ? `\n    ${e.notes.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`

  server.registerTool(
    'app_calendar',
    {
      description:
        "The events on Superagent's own calendar (what the Today view and the Calendar app show), each with its id, when and title. Defaults to the next 30 days; pass from and to (YYYY-MM-DD, to is exclusive) for another stretch.",
      inputSchema: {
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
      }
    },
    async ({ from, to }) => {
      const start = from ?? day(new Date())
      const end = to ?? day(new Date(new Date(`${start}T12:00`).getTime() + 30 * 86_400_000))
      const rows = listCalendarEvents(start, end)
      return said(
        rows.length
          ? rows.map(line).join('\n')
          : `There is nothing on the calendar from ${start} to ${end}.`
      )
    }
  )

  server.registerTool(
    'app_calendar_add',
    {
      description:
        'Put events on Superagent\'s own calendar. Give one or many (up to 200) in one call: a title, a start (YYYY-MM-DD for a whole day, YYYY-MM-DDTHH:mm for a time, local), optionally an end, notes and a colour. Use this, not an .ics file, when asked to "put these in the calendar".',
      inputSchema: {
        events: z
          .array(
            z.object({
              title: z.string().min(1).max(200),
              start: when,
              end: when.optional(),
              notes: z.string().max(4000).optional(),
              color: z.string().max(20).optional()
            })
          )
          .min(1)
          .max(200)
      }
    },
    async ({ events }) => {
      const added = events.map((e) =>
        addCalendarEvent({
          title: e.title,
          start: e.start,
          end: e.end ?? null,
          allDay: !e.start.includes('T'),
          notes: e.notes,
          color: e.color ?? null
        })
      )
      broadcastToWindows('calendar:changed')
      return said(
        `Added ${added.length} event${added.length === 1 ? '' : 's'} to the calendar:\n${added.map(line).join('\n')}`
      )
    }
  )

  server.registerTool(
    'app_calendar_update',
    {
      description:
        'Change an event on the calendar, by the id app_calendar shows: its title, start, end, notes or colour.',
      inputSchema: {
        id: z.string().min(1).max(100),
        title: z.string().min(1).max(200).optional(),
        start: when.optional(),
        end: when.nullable().optional(),
        notes: z.string().max(4000).optional(),
        color: z.string().max(20).nullable().optional()
      }
    },
    async ({ id, ...patch }) => {
      const next: Parameters<typeof updateCalendarEvent>[1] = {}
      if (patch.title !== undefined) next.title = patch.title
      if (patch.start !== undefined) {
        next.start = patch.start
        next.allDay = !patch.start.includes('T')
      }
      if (patch.end !== undefined) next.end = patch.end
      if (patch.notes !== undefined) next.notes = patch.notes
      if (patch.color !== undefined) next.color = patch.color
      const ev = updateCalendarEvent(id, next)
      if (!ev) return said(`There is no event with the id "${id}".`, true)
      broadcastToWindows('calendar:changed')
      return said(`Updated:\n${line(ev)}`)
    }
  )

  server.registerTool(
    'app_calendar_remove',
    {
      description:
        'Delete events from the calendar, by the ids app_calendar shows (up to 200). The user is asked to confirm.',
      inputSchema: { ids: z.array(z.string().min(1).max(100)).min(1).max(200) }
    },
    async ({ ids }) => {
      const known = listCalendarEvents().filter((e) => ids.includes(e.id))
      if (!known.length) return said('None of those ids is an event on the calendar.', true)
      const yes = await requestApproval(
        ctx.workspaceId,
        ctx.sessionId,
        'mcp__cove-browser__app_calendar_remove',
        `Delete ${known.length} calendar event${known.length === 1 ? '' : 's'}:\n${known
          .slice(0, 12)
          .map((e) => `${e.start.slice(0, 10)}  ${e.title}`)
          .join('\n')}${known.length > 12 ? `\n…and ${known.length - 12} more` : ''}`,
        'permission'
      )
      if (!yes) return said('The user did not allow deleting them. Leave them as they are.', true)
      for (const e of known) removeCalendarEvent(e.id)
      broadcastToWindows('calendar:changed')
      return said(`Deleted ${known.length} event${known.length === 1 ? '' : 's'}.`)
    }
  )

  server.registerTool(
    'app_routines',
    {
      description:
        'The routines (tasks that run on a schedule) across Superagent: each with its id, its project, what it does, how often, whether it is on, and how its last run went.',
      inputSchema: {}
    },
    async () => {
      const { listRoutines } = await import('./routines')
      const names = new Map(allProjects().map((p) => [p.id, p.name]))
      const rows = listRoutines()
      return said(
        rows.length
          ? rows
              .map(
                (r) =>
                  `${r.id}  ·  ${names.get(r.workspaceId) ?? 'a project'}  ·  ${r.schedule ? scheduleWords(r.schedule) : `every ${Math.round(r.intervalMs / 60_000)} min`}  ·  ${r.enabled ? 'on' : 'paused'}  ·  last run ${r.lastRunStatus ?? 'never'}${r.lastRunAt ? ` ${ago(r.lastRunAt)}` : ''}\n    ${r.prompt.replace(/\s+/g, ' ').slice(0, 160)}`
              )
              .join('\n')
          : 'There are no routines.'
      )
    }
  )

  server.registerTool(
    'app_routine',
    {
      description: 'Run a routine now, pause it, or turn it back on, by the id app_routines gives.',
      inputSchema: {
        id: z.string().min(1).max(100),
        action: z.enum(['run', 'pause', 'resume'])
      }
    },
    async ({ id, action }) => {
      const { listRoutines, runRoutine, setRoutineEnabled } = await import('./routines')
      const r = listRoutines().find((x) => x.id === id)
      if (!r) return said(`There is no routine with the id "${id}".`, true)
      // Off is always allowed; on and now are the person's.
      if (r.appId && action !== 'pause') return said(OWN_TIME_WORDS, true)
      if (
        action !== 'pause' &&
        !(await watchYes([ctx.chatId], ctx.workspaceId, 'app_routine', `${action === 'run' ? 'Run now' : 'Turn on'}: ${r.prompt}`, 'sets up work for later'))
      )
        return said(WATCH_DENY_REASON, true)
      if (action === 'run') {
        void runRoutine(r)
        return said('The routine is running now; app_routines says how it went.')
      }
      setRoutineEnabled(id, action === 'resume')
      return said(action === 'resume' ? 'The routine is on again.' : 'The routine is paused.')
    }
  )

  server.registerTool(
    'app_go_back',
    {
      description:
        'Take Superagent back to the conversation the user was looking at before the current one ("go back", "back to where I was"). Call it again to go further back.',
      inputSchema: {}
    },
    async () => {
      if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
      broadcastToWindows('app:go-back', {})
      return said(
        'Superagent went back to where the user was before, if there was anywhere earlier.'
      )
    }
  )

  const VIEW_NAMES: Record<string, string> = {
    settings: 'Settings',
    computer: 'the Computer',
    chats: 'Chats',
    today: 'Today',
    routines: 'the Routines',
    archived: 'Archived',
    board: 'the todo board',
    contacts: 'the contacts',
    builds: 'the builds',
    files: 'the files',
    browser: 'the browser',
    simulator: 'the simulator'
  }
  server.registerTool(
    'app_open_view',
    {
      description:
        'Show one of Superagent\'s screens. For the whole app: "settings" (with `section` for one page: general, agents, statistics, conductor, skills, keyboard, advanced, about), "computer" (the desktop), "chats" (conversations that belong to no project), "today", "routines" (every routine of every project), "archived" (archived chats and projects). For a project: its "board" (todo list), "contacts" (who it is reaching out to), "builds" (what is out and what waits; only in a project that ships), "files", "browser" or "simulator"; give `project` to go to that project first ("show me the wepush board"), or leave it out for the project on screen.',
      inputSchema: {
        view: z.enum([
          'settings',
          'computer',
          'chats',
          'today',
          'routines',
          'archived',
          'board',
          'contacts',
          'builds',
          'files',
          'browser',
          'simulator'
        ]),
        project: z.string().max(200).optional(),
        section: z
          .enum(['general', 'agents', 'statistics', 'conductor', 'skills', 'keyboard', 'advanced', 'about'])
          .optional()
      }
    },
    async ({ view, project, section }) => {
      const pane = !['settings', 'computer', 'chats', 'today', 'routines', 'archived'].includes(view)
      let where = ''
      if (pane && project) {
        const { match, candidates } = findProject(
          allProjects().filter((p) => p.id !== DESKTOP_WORKSPACE_ID),
          project
        )
        if (!match)
          return said(
            candidates.length
              ? `More than one project fits "${project}": ${candidates.map((p) => p.name).join(', ')}. Ask the user which.`
              : `No project is called "${project}".`,
            true
          )
        if (view === 'builds') {
          const [{ buildsNow }, { buildsShown }] = await Promise.all([
            import('./builds'),
            import('../shared/builds')
          ])
          if (!buildsShown(await buildsNow(match.id)))
            return said(
              `${match.name} has no builds or releases Superagent knows of, so it has no Builds page. Nothing was opened.`
            )
        }
        if (revealSpaceOf(match.id)) spacesChanged()
        askToOpen(match.id, '')
        where = ` of ${match.name}`
        // The project's own view has to be the one on screen before it is asked.
        await new Promise((r) => setTimeout(r, 350))
      }
      if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
      broadcastToWindows('app:open-view', { view, ...(view === 'settings' && section ? { section } : {}) })
      if (view === 'builds' && !project)
        return said(
          'Asked for the builds of the project on screen; only a project that ships has them, elsewhere its todo list shows. Give `project` to be sure.'
        )
      return said(
        `Superagent is now showing ${VIEW_NAMES[view]}${view === 'settings' && section ? ` (${section})` : ''}${where}.`
      )
    }
  )

  // Archive, Favorites, duplicate and move, workspaces, removing items, skills, settings.
  registerMoreAppTools(server, ctx)
  // Reusable prompt library (shared across projects and synced to the phone).
  registerPromptLibraryTools(server)
}
