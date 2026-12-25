import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { APP_COLORS, APP_ICONS, type UserApp } from '../shared/user-apps'
import { askedForApp } from '../shared/user-apps-ask'
import { bringAppForward } from './app-hotkey'
import { requestApprovalOutcome } from './hooks'
import { tailChatTexts } from './store'
import { checkApp } from './user-app-view'
import {
  changeUserApp,
  deleteUserApp,
  everyUserApp,
  makeUserApp,
  openUserApp,
  undoUserApp,
  userApp,
  userAppOfChat
} from './user-apps'

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
type Result = { content: Content[]; isError?: boolean }
const said = (text: string, isError = false): Result => ({
  ...(isError ? { isError } : {}),
  content: [{ type: 'text', text }]
})

/** What the person last said in this chat, in their own words (a notice of ours is not theirs). */
function lastWords(chatId: string | null): string | undefined {
  if (!chatId) return undefined
  for (const r of tailChatTexts(chatId, 40).reverse()) {
    if (r.kind !== 'user') continue
    try {
      const d = JSON.parse(r.data) as { text?: string; source?: string; via?: string }
      if (d.source || d.via || !d.text || d.text.startsWith('[Superagent')) return undefined
      return d.text
    } catch {
      return undefined
    }
  }
  return undefined
}

export function registerUserAppTools(
  server: McpServer,
  ctx: { workspaceId: string; sessionId: string; chatId: string | null }
): void {
  const own = (): UserApp | undefined => userAppOfChat(ctx.chatId)
  const pick = (id?: string): UserApp | undefined => (id ? userApp(id) : own())
  const none = (id?: string): Result =>
    said(id ? `There is no app with the id "${id}". apps_list has them.` : 'Say which app: apps_list has the ids.', true)
  const id = z.string().max(40).optional().describe("The app's id from apps_list; left out, this conversation's own app")
  const icon = z.enum(APP_ICONS).optional()
  const color = z.enum(Object.keys(APP_COLORS) as [string, ...string[]]).optional()
  const ask = (tool: string, text: string): Promise<'yes' | 'no' | 'expired'> =>
    requestApprovalOutcome(ctx.workspaceId, ctx.sessionId, `mcp__cove-browser__${tool}`, text, 'permission')

  server.registerTool(
    'apps_create',
    {
      description:
        'Make the person an app of their own in Superagent: a small tool or page they keep in the sidebar under Apps (a tracker, a dashboard, a planner, a calculator, a list), with a conversation of its own that builds it now and changes it later. Use it when the person asks for an app or a small tool for themselves, instead of writing an HTML file. Not for a website, a product or code in a project. `brief` is all its agent gets: what the app should do in the person\'s words, everything you know that it needs, and the full path of any file it should start from. Apps have no internet, mail or schedule yet. It opens beside its conversation; do not build it here as well.',
      inputSchema: {
        brief: z.string().min(1).max(12_000),
        name: z.string().max(40).optional().describe('1 to 3 words'),
        icon,
        color
      }
    },
    async (a) => {
      if (own()) return said('This conversation already builds an app: change that one here.', true)
      if (!askedForApp(lastWords(ctx.chatId))) {
        const o = await ask('apps_create', `Make a new app${a.name ? ` “${a.name}”` : ''}:\n${a.brief.slice(0, 600)}`)
        if (o !== 'yes')
          return said(
            o === 'expired'
              ? 'Nobody answered, so no app was made. Try again when the person says yes.'
              : 'The person did not want that app.',
            true
          )
      }
      const r = await makeUserApp(a)
      return r.error
        ? said(`"${r.app.name}" is in the sidebar under Apps (id ${r.app.id}), but its agent did not start: ${r.error}`, true)
        : said(`"${r.app.name}" is in the sidebar under Apps (id ${r.app.id}) and is being built in its own conversation, which is open now. Tell the person that in one line.`)
    }
  )
  server.registerTool(
    'apps_list',
    { description: "The person's own apps in Superagent, with their ids.", inputSchema: {} },
    async () =>
      said(
        everyUserApp()
          .map((a) => `${a.id}  ·  ${a.name}${a.empty ? '  ·  not built yet' : ''}`)
          .join('\n') || 'There are no apps yet. apps_create makes one.'
      )
  )
  server.registerTool(
    'apps_open',
    {
      description: "Show one of the person's apps, when they ask for it. This changes what they are looking at.",
      inputSchema: { id: z.string().max(40) }
    },
    async (a) => {
      if (!openUserApp(a.id)) return none(a.id)
      if (process.env.COVE_E2E_QUIET !== '1') bringAppForward()
      return said(`${userApp(a.id)?.name} is open.`)
    }
  )
  server.registerTool(
    'apps_check',
    {
      description:
        "Look at an app as it is now, in a page of its own out of sight: a picture, the errors in it, and what `run` returns. `run` is JavaScript run in the page (async allowed, use return), for example to press a button and read what changed. It works on a copy of what the app keeps, so nothing you try changes the person's entries.",
      inputSchema: {
        id,
        run: z.string().max(8000).optional(),
        width: z.number().int().min(320).max(1600).optional(),
        height: z.number().int().min(320).max(1600).optional()
      },
      annotations: { readOnlyHint: true }
    },
    async (a) => {
      const it = pick(a.id)
      if (!it) return none(a.id)
      if (it.empty) return said('It has no index.html yet.', true)
      const r = await checkApp(it.id, a)
      const text = [
        r.errors.length ? `Errors:\n${r.errors.join('\n')}` : 'No errors.',
        r.result !== undefined ? `run returned: ${r.result}` : ''
      ]
        .filter(Boolean)
        .join('\n')
      return {
        content: [
          { type: 'text', text },
          ...(r.png ? [{ type: 'image' as const, data: r.png.toString('base64'), mimeType: 'image/png' }] : [])
        ]
      }
    }
  )
  server.registerTool(
    'apps_change',
    {
      description: "Change an app's name, icon or colour in the sidebar.",
      inputSchema: { id, name: z.string().min(1).max(40).optional(), icon, color }
    },
    async (a) => {
      const it = pick(a.id)
      if (!it) return none(a.id)
      const n = changeUserApp(it.id, a)
      return said(`It is now "${n?.name}".`)
    }
  )
  server.registerTool(
    'apps_undo',
    {
      description:
        "Put an app back to how it was before its last change, as its Undo button does. What the person entered in it stays. In the app's own conversation it undoes your last finished turn.",
      inputSchema: { id }
    },
    async (a) => {
      const it = pick(a.id)
      if (!it) return none(a.id)
      // Asked in its own chat, a turn is running: this one, which has changed nothing yet.
      const r = undoUserApp(it.id, it.chatId === ctx.chatId)
      return r.ok ? said(`${it.name} is back to how it was before the last change.`) : said(r.why, true)
    }
  )
  server.registerTool(
    'apps_delete',
    {
      description: 'Move an app and everything entered in it to the Trash. The person is asked.',
      inputSchema: { id: z.string().max(40) }
    },
    async (a) => {
      const it = userApp(a.id)
      if (!it) return none(a.id)
      const o = await ask('apps_delete', `Move the app “${it.name}” to the Trash, with everything you entered in it`)
      if (o !== 'yes') return said('The person did not say yes, so it stays.', true)
      const r = await deleteUserApp(it.id)
      return r.ok ? said(`${it.name} is in the Trash.`) : said(r.why, true)
    }
  )
}
