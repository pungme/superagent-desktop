import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { foldStatusRows } from '../../shared/agent-status'
import { afterLastReply } from '../../shared/conductor-state'
import { doneLine } from '../../shared/done-line'
import { isWakeNotice, quietReply } from '../../shared/quiet-turns'
import { isSystemNotice } from '../../shared/system-notice'
import { turnMoment, type ChatRole } from '../../shared/push-digest'
import type { DigestPush } from '../../shared/push-digest'
import { createPushDigest } from './push-digest'

/**
 * Real data, opt-in: PUSH_REPLAY=<file> (a JSON dump of a data_copy's chats and chat_events: see
 * .superagent/push-replay/). Replays every turn end of the day through the old rule (each Stop a
 * push) and the new one, and writes what the phone would have shown to PUSH_REPLAY_OUT.
 */
const file = process.env.PUSH_REPLAY
describe.skipIf(!file || !existsSync(file ?? ''))('push replay on real data', () => {
  it('pushes far less, and every push says something', () => {
    type Row = { chatId: string; seq: number; ts: number; kind: string; data: string }
    const j = JSON.parse(readFileSync(file!, 'utf8')) as {
      since: number
      ws: Record<string, { name: string; conductor: string | null }>
      chats: Record<string, { ws: string; title: string | null; parent: string | null }>
      events: Record<string, Row[]>
    }
    const answers: { at: number; chatId: string }[] = []
    const ends: {
      at: number
      chatId: string
      rows: Row[]
      wake: boolean
      by?: 'mac' | 'phone' | 'superagent'
      notice?: string | null
    }[] = []
    for (const [chatId, rows] of Object.entries(j.events)) {
      let wake = false
      let by: 'mac' | 'phone' | 'superagent' | undefined
      let notice: string | null = null
      rows.forEach((r, i) => {
        if (r.kind === 'tool') {
          try {
            const t = JSON.parse(r.data) as { name?: string; input?: { text?: string } }
            if (t.name?.endsWith('notify_person')) notice = t.input?.text ?? null
          } catch {
            // skip
          }
        }
        if (r.kind === 'user') {
          try {
            const u = JSON.parse(r.data)
            wake = isWakeNotice(u)
            notice = null
            by = isSystemNotice(u) ? 'superagent' : u.from === 'desktop' ? 'mac' : 'phone'
            if (by !== 'superagent' && r.ts >= j.since) answers.push({ at: r.ts, chatId })
          } catch {
            wake = false
          }
        }
        if (r.kind === 'turn_end' && r.ts >= j.since)
          ends.push({
            at: r.ts,
            chatId,
            rows: rows.slice(Math.max(0, i - 80), i + 1),
            wake,
            by,
            notice
          })
      })
    }
    ends.sort((a, b) => a.at - b.at)
    let t = 0
    const timers: { at: number; fn: () => void }[] = []
    const sent: { at: number; project: string; push: DigestPush }[] = []
    const d = createPushDigest({
      send: (ws, push) => {
        sent.push({ at: t, project: j.ws[ws]?.name ?? ws, push })
        return true
      },
      now: () => t,
      setTimer: (fn, ms) => timers.push({ at: t + ms, fn }),
      clearTimer: () => {}
    })
    const runTo = (to: number): void => {
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        if (!timers.length || timers[0].at > to) break
        const x = timers.shift()!
        t = x.at
        x.fn()
      }
      t = to
    }
    let before = 0
    const roles: Record<ChatRole, number> = { conductor: 0, worker: 0, solo: 0 }
    answers.sort((a, b) => a.at - b.at)
    let ai = 0
    for (const e of ends) {
      while (ai < answers.length && answers[ai].at <= e.at) {
        runTo(answers[ai].at)
        d.answered(answers[ai++].chatId)
      }
      runTo(e.at)
      const folded = foldStatusRows(e.rows)
      const line = doneLine(folded) ?? ''
      const quiet = quietReply(line, e.wake)
      if (!quiet) before++
      const c = j.chats[e.chatId]
      const role: ChatRole =
        j.ws[c.ws]?.conductor === e.chatId ? 'conductor' : c.parent ? 'worker' : 'solo'
      roles[role]++
      const { reply } = afterLastReply(folded)
      const m = turnMoment({ role, reply, quiet, notice: e.notice })
      if (m)
        d.note(c.ws, {
          ...m,
          chatId: e.chatId,
          about: role === 'solo' ? (c.title ?? undefined) : undefined,
          at: e.at
        })
    }
    runTo(Number.MAX_SAFE_INTEGER / 2)
    const out = process.env.PUSH_REPLAY_OUT
    if (out)
      writeFileSync(
        out,
        JSON.stringify({ turnEnds: ends.length, roles, before, after: sent.length, sent }, null, 1)
      )
    console.log(
      `turn ends ${ends.length} ${JSON.stringify(roles)}: before ${before} pushes, after ${sent.length}`
    )
    expect(sent.length).toBeLessThan(before)
    for (const s of sent) {
      expect(s.push.body).not.toMatch(/Tap to see what it did/)
      expect(s.push.body.trim().length).toBeGreaterThan(0)
    }
  })
})
