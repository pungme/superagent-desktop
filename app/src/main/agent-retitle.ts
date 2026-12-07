/**
 * Superagent renames an agent whose title is a placeholder, by itself (shared/agent-title.ts has
 * the rules). No Electron and no store import: conductor-tools hands in the reads and writes, so a
 * unit test drives it with fakes.
 *
 * Where a new title comes from, best first:
 * 1. the agent's own `agent_status` call (`title`): it read the ticket, so it knows its title;
 * 2. the ticket's title as the agent's report or brief quotes it next to its key;
 * 3. a one-shot title from the brief and the latest report (the chat's own CLI, tools off).
 * Applied only while the title is still the one it judged (a rename meanwhile wins).
 */

import {
  TITLE_AUTO_KEY,
  TITLE_BY_KEY,
  nextRecord,
  parseBy,
  parseRecord,
  retitleDecision,
  ticketTitleIn,
  tidyTitle,
  titleRequest,
  topicOfMessage,
  type RetitleDecision,
  type RetitleRecord,
  type TitleBy
} from '../shared/agent-title'
import { trackerKey } from '../shared/conductor'

export const TITLE_TOPIC_KEY = 'agentTitle.topic:'

export interface RetitleRow {
  title: string | null
  closed: boolean
  workspaceId: string
  cwd: string
}

export interface RetitleDeps {
  row: (chatId: string) => RetitleRow | null
  brief: (chatId: string) => string | null
  /** Its latest report (the longest of its last few replies), or null. */
  report: (chatId: string) => string | null
  /** A one-shot title, or null (never throws). */
  suggest: (cwd: string, prompt: string, chatId: string) => Promise<string | null>
  setTitle: (chatId: string, title: string) => void
  kvGet: (key: string) => string | undefined
  kvSet: (key: string, value: string) => void
  changed: (workspaceId: string, chatId: string) => void
  log?: (chatId: string, what: string) => void
  now?: () => number
}

export interface Retitler {
  /** A worker's turn ended (with its agent_status summary, if any): rename it if it needs one. */
  afterTurn: (
    chatId: string,
    opts?: { summary?: string | null; report?: string | null }
  ) => Promise<string | null>
  /** The agent named its own work (agent_status `title`): used while its title is a placeholder. */
  fromAgent: (chatId: string, proposed: string) => string | null
  /** A message to the agent: a brief that opens with another ticket key changes its topic. */
  onMessage: (chatId: string, text: string | null | undefined) => void
  /** Who set the title now (a rename by the person, Main or the spawn). */
  markBy: (chatId: string, by: TitleBy) => void
}

export function createRetitler(deps: RetitleDeps): Retitler {
  const busy = new Set<string>()
  const now = deps.now ?? Date.now
  const byOf = (chatId: string): TitleBy | null => parseBy(deps.kvGet(TITLE_BY_KEY + chatId))
  const recordOf = (chatId: string): RetitleRecord | null =>
    parseRecord(deps.kvGet(TITLE_AUTO_KEY + chatId))
  const topicOf = (chatId: string, title: string | null): string =>
    deps.kvGet(TITLE_TOPIC_KEY + chatId) ||
    trackerKey(title ?? '') ||
    topicOfMessage(deps.brief(chatId)) ||
    ''

  const decide = (
    chatId: string
  ): { row: RetitleRow; topic: string; d: RetitleDecision } | null => {
    const row = deps.row(chatId)
    if (!row) return null
    const topic = topicOf(chatId, row.title)
    const d = retitleDecision({
      title: row.title,
      by: byOf(chatId),
      record: recordOf(chatId),
      topic,
      firstMessage: deps.brief(chatId),
      closed: row.closed
    })
    return { row, topic, d }
  }

  const write = (
    chatId: string,
    row: RetitleRow,
    topic: string,
    title: string,
    by: TitleBy
  ): void => {
    deps.setTitle(chatId, title)
    deps.kvSet(TITLE_BY_KEY + chatId, by)
    deps.kvSet(
      TITLE_AUTO_KEY + chatId,
      JSON.stringify(nextRecord(recordOf(chatId), topic, true, now()))
    )
    deps.log?.(chatId, `renamed "${row.title ?? ''}" → "${title}" (${by})`)
    deps.changed(row.workspaceId, chatId)
  }

  return {
    markBy: (chatId, by) => deps.kvSet(TITLE_BY_KEY + chatId, by),

    onMessage: (chatId, text) => {
      const key = topicOfMessage(text)
      if (key) deps.kvSet(TITLE_TOPIC_KEY + chatId, key)
    },

    fromAgent: (chatId, proposed) => {
      const at = decide(chatId)
      if (!at || !at.d.go) return null
      const key = at.topic || null
      const title = tidyTitle(proposed, key)
      if (!title) return null
      write(chatId, at.row, at.topic, title, 'agent')
      return title
    },

    afterTurn: async (chatId, opts = {}) => {
      if (busy.has(chatId)) return null
      const at = decide(chatId)
      if (!at || !at.d.go) return null
      busy.add(chatId)
      try {
        const key = at.topic || null
        const brief = deps.brief(chatId)
        const report = opts.report ?? deps.report(chatId)
        if (!report && !opts.summary) return null // nothing to name it from yet
        let title = ticketTitleIn(report, key) ?? ticketTitleIn(brief, key)
        if (!title) {
          const raw = await deps.suggest(
            at.row.cwd,
            titleRequest({ brief, report, summary: opts.summary }),
            chatId
          )
          title = tidyTitle(raw, key)
        }
        // Renamed meanwhile (the person, Main, the agent): theirs wins.
        const still = deps.row(chatId)
        if (!still || still.title !== at.row.title || still.closed) return null
        if (!title) {
          deps.kvSet(
            TITLE_AUTO_KEY + chatId,
            JSON.stringify(nextRecord(recordOf(chatId), at.topic, false, now()))
          )
          deps.log?.(chatId, `no title found for "${at.row.title ?? ''}" (${at.d.why})`)
          return null
        }
        write(chatId, at.row, at.topic, title, 'auto')
        return title
      } finally {
        busy.delete(chatId)
      }
    }
  }
}
