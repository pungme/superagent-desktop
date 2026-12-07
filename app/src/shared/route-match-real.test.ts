/**
 * Opt-in replay of every real Conductor spawn (ROUTE_AUDIT_JSON: the extract of a data_copy clone,
 * `.superagent/routing-audit/extract.py`; ROUTE_AUDIT_OUT: where to write each verdict). Rebuilds the
 * agents as they stood when each spawn was made and asks matchRoute what it would do now.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { agentKey } from './conductor'
import { matchRoute, servedMessage, type PersonMessage, type RouteAgent } from './route-match'

interface Spawn {
  ts: number | null
  title: string
  brief: string
  result: string
  chatId: string | null
  ticket: number | null
  user: { text: string; at?: number; replyTo?: string | null } | null
  pending?: {
    text: string
    at?: number
    replyTo?: string | null
    prevMain?: { text: string; at?: number } | null
  }[]
  prevAssistant: { text: string; at?: number } | null
  screenText?: string[]
}
interface Agent {
  chatId: string
  title: string
  ticket: number | null
  closedAt: number | null
  created: number | null
  brief?: string
}
interface Project {
  project: string
  agents: Agent[]
  spawns: Spawn[]
}

const file = process.env.ROUTE_AUDIT_JSON ?? ''

describe.skipIf(!file || !existsSync(file))('route-match on real spawns', () => {
  it('replays them', () => {
    const data = JSON.parse(readFileSync(file, 'utf8')) as Project[]
    const out: unknown[] = []
    const count = { made: 0, strong: 0, weak: 0, piled: 0, none: 0 }
    for (const p of data) {
      // The title each agent was started with (renamed since, sometimes).
      const startTitle = new Map(p.spawns.filter((s) => s.chatId).map((s) => [s.chatId!, s.title]))
      for (const s of p.spawns) {
        if (!s.ts || !/^(Started|Queued|No new session started)/.test(s.result)) continue
        count.made++
        const agents: RouteAgent[] = p.agents
          .filter((a) => a.created != null && a.created < s.ts! && a.chatId !== s.chatId)
          .map((a) => {
            const title = startTitle.get(a.chatId) || a.title
            return {
              chatId: a.chatId,
              ticket: a.ticket,
              title,
              key: agentKey(title, a.brief),
              closedAt: a.closedAt != null && a.closedAt <= s.ts! ? a.closedAt : null,
              lastActive: a.created ?? undefined
            }
          })
        const pending: PersonMessage[] = (
          s.pending?.length ? s.pending : s.user ? [s.user] : []
        ).map((m) => ({
          text: m.text,
          replyTo: m.replyTo || undefined,
          at: m.at,
          prevMain:
            'prevMain' in m
              ? (m as { prevMain?: PersonMessage['prevMain'] }).prevMain
              : s.prevAssistant
        }))
        const served = servedMessage(pending, { title: s.title, task: s.brief })
        const v = matchRoute(
          {
            title: s.title,
            task: s.brief,
            person: served,
            prevMain: served?.prevMain ?? null,
            screenText: s.screenText,
            now: s.ts
          },
          agents
        )
        count[v.kind]++
        out.push({
          project: p.project,
          spawned: s.ticket,
          before: s.result.slice(0, 22),
          title: s.title,
          person: s.user?.text.slice(0, 160),
          pending: pending.length,
          verdict: v.kind,
          to:
            v.kind === 'strong' || v.kind === 'piled'
              ? { ticket: v.agent.ticket, title: v.agent.title, why: v.why }
              : v.kind === 'weak'
                ? v.candidates.map((c) => ({
                    ticket: c.agent.ticket,
                    title: c.agent.title,
                    why: c.why
                  }))
                : undefined
        })
      }
    }
    if (process.env.ROUTE_AUDIT_OUT)
      writeFileSync(process.env.ROUTE_AUDIT_OUT, JSON.stringify({ count, out }, null, 1))
    console.log(JSON.stringify(count))
    expect(count.made).toBeGreaterThan(0)
  })
})
