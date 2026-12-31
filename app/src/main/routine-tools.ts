import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { createRoutineForWorkspace, deleteRoutine, listRoutines } from './routines'
import { broadcastToWindows } from './util'
import { watchYes } from './watch-ask'
import { WATCH_DENY_REASON } from './watch-turn'

/** A project's routines, for its agents: make, list, delete. */
export function registerRoutineTools(server: McpServer, ctx: { workspaceId: string; chatId: string | null }): void {
  const yes = (tool: string, what: string): Promise<boolean> =>
    watchYes([ctx.chatId], ctx.workspaceId, tool, what, tool === 'delete_routine' ? 'deletes' : 'sets up work for later')

  server.registerTool(
    'create_routine',
    {
      description:
        'Schedule a recurring task for this project (e.g. "check the homepage loads"). Store the user\'s own wording as the prompt, minus the recurrence phrase. Minimum interval is 60 minutes — if the user asks for less, tell them you are using 60 and continue. Routines only run while Superagent is open.',
      inputSchema: {
        prompt: z.string().describe("The task to run each time, in the user's own words"),
        intervalMinutes: z.number().describe('How often to run, in minutes (min 60)')
      }
    },
    async ({ prompt, intervalMinutes }) => {
      if (!(await yes('create_routine', `Every ${intervalMinutes} minutes: ${prompt}`)))
        return { content: [{ type: 'text', text: WATCH_DENY_REASON }] }
      const res = createRoutineForWorkspace(
        ctx.workspaceId,
        prompt,
        intervalMinutes,
        ctx.chatId
      )
      return { content: [{ type: 'text', text: res.message }] }
    }
  )

  server.registerTool(
    'list_routines',
    {
      description:
        "List this project's scheduled routines (id, prompt, how often it runs, whether it's enabled). Call this before create_routine to avoid making a duplicate, and to get the id to pass to delete_routine.",
      inputSchema: {}
    },
    async () => {
      const rs = listRoutines(ctx.workspaceId).map((r) => ({
        id: r.id,
        prompt: r.prompt,
        everyMinutes: Math.round(r.intervalMs / 60000),
        enabled: r.enabled === 1,
        lastRun: r.lastRunStatus ?? 'never'
      }))
      return {
        content: [
          {
            type: 'text',
            text: rs.length ? JSON.stringify(rs, null, 2) : 'No routines for this project yet.'
          }
        ]
      }
    }
  )

  server.registerTool(
    'delete_routine',
    {
      description:
        "Delete one of this project's routines by id (get ids from list_routines). Use this to remove a routine the user no longer wants, or to replace an old routine before creating a new one.",
      inputSchema: {
        id: z.string().describe('The routine id, as returned by list_routines')
      }
    },
    async ({ id }) => {
      // Scope safety: only delete a routine that belongs to THIS workspace, so an
      // agent in one project can never remove another project's routines.
      const owned = listRoutines(ctx.workspaceId).find((r) => r.id === id)
      if (!owned) {
        return { content: [{ type: 'text', text: `No routine with id ${id} in this project.` }] }
      }
      if (!(await yes('delete_routine', `Delete the routine: ${owned.prompt}`)))
        return { content: [{ type: 'text', text: WATCH_DENY_REASON }] }
      deleteRoutine(id)
      broadcastToWindows('routines:changed')
      return { content: [{ type: 'text', text: `Deleted routine ${id}.` }] }
    }
  )
}
