import { describe, expect, it } from 'vitest'
import {
  createFinishReporter,
  FINISH_DEBOUNCE_MS,
  FINISH_SAFETY_MS,
  FINISH_VERIFY_MS,
  type FinishDeps
} from './conductor-finish'
import { finishSig, type FinishItem } from '../shared/conductor-finish'

/**
 * #195 / #194 (2026-11-30): a finished agent produced no message in the Conductor chat. Delivery is
 * now owned by the app: a persisted "reported" mark, set only once the report is really there, and a
 * sweep that finds every finished-but-unreported agent. These tests kill the first attempt and
 * check the sweep still delivers.
 */
function rig(over: Partial<FinishDeps> = {}) {
  let now = 5_000_000
  const timers: { at: number; f: () => void; id: number }[] = []
  let nextId = 1
  const sent: string[] = []
  const posted: string[] = []
  const reported = new Set<string>()
  const mainSays: { at: number; text: string; assistant: boolean }[] = []
  const agent: FinishItem = {
    chatId: 'a195',
    title: 'Settings Agents view redesign',
    ticket: 195,
    kind: 'done',
    reply: 'Redesigned the Agents view and pushed f0206f77.\n\nDONE',
    images: ['/wt/after.png'],
    at: now
  }
  const sig = finishSig(agent.chatId, agent.reply)
  const r = createFinishReporter({
    now: () => now,
    mainOf: () => ({ workspaceId: 'w', mainChatId: 'main' }),
    isGenerating: () => false,
    typing: () => false,
    mainSaidSince: (_m, at, o) =>
      mainSays.filter((s) => s.at >= at && (!o?.assistantOnly || s.assistant)).map((s) => s.text),
    workingAgain: () => false,
    send: async (_c, text) => {
      sent.push(text)
      return { ok: true }
    },
    pending: () => (reported.has(sig) ? [] : [agent]),
    markReported: (_c, s) => void reported.add(s),
    postPlain: (_m, text) => void posted.push(text),
    setTimeout: (f, ms) => {
      const id = nextId++
      timers.push({ at: now + ms, f, id })
      return id
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((t) => t.id === id)
      if (i >= 0) timers.splice(i, 1)
    },
    ...over
  })
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms
    for (;;) {
      timers.sort((x, y) => x.at - y.at)
      const t = timers[0]
      if (!t || t.at > end) break
      timers.shift()
      now = t.at
      t.f()
      await new Promise((res) => setImmediate(res))
    }
    now = end
  }
  return { r, sent, posted, reported, mainSays, agent, sig, advance, clock: () => now }
}

describe('finish delivery sweep', () => {
  it('the first attempt is killed (never added): the sweep still sends the report a minute later', async () => {
    const { r, sent, advance } = rig()
    // No r.add(): the turn-end path never ran (app restarted, state came from another code path).
    r.sweep()
    expect(sent).toHaveLength(0) // not yet a minute
    await advance(FINISH_SAFETY_MS)
    r.sweep()
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('#195 "Settings Agents view redesign" done')
    expect(sent[0]).toContain('/wt/after.png')
  })

  it('a send that fails every time is retried by the sweep, then the app posts the plain line itself', async () => {
    const { r, sent, posted, reported, advance } = rig({ send: async () => ({ ok: false }) })
    r.add({ ...rig().agent, at: 5_000_000 })
    for (let i = 0; i < 12; i++) {
      await advance(FINISH_SAFETY_MS)
      r.sweep()
    }
    expect(sent.length).toBe(0) // send is the overridden failing one
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatch(/^#195 "Settings Agents view redesign" is done: Redesigned the Agents view/)
    expect(posted[0]).toContain('![#195 Settings Agents view redesign](/wt/after.png)')
    expect(reported.size).toBe(1)
  })

  it('sent is not reported: Main stays silent, so it is asked once, then the app posts the line', async () => {
    const { r, sent, posted, reported, advance } = rig()
    r.add(rig().agent)
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
    expect(reported.size).toBe(0)
    await advance(FINISH_VERIFY_MS + 1000)
    r.sweep()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatch(/^\[Superagent\] Reminder: #195/)
    await advance(FINISH_VERIFY_MS + 1000)
    r.sweep()
    expect(posted).toHaveLength(1)
    expect(reported.size).toBe(1)
    // And once reported it is never sent again.
    await advance(FINISH_SAFETY_MS * 3)
    r.sweep()
    expect(sent).toHaveLength(2)
    expect(posted).toHaveLength(1)
  })

  it('Main answers: marked reported only then, exactly one message', async () => {
    const { r, sent, posted, reported, mainSays, clock, advance } = rig()
    r.add(rig().agent)
    await advance(FINISH_DEBOUNCE_MS)
    mainSays.push({ at: clock(), text: '#195 is done: the Agents view is redesigned.', assistant: true })
    await advance(FINISH_VERIFY_MS + 1000)
    r.sweep()
    expect(reported.size).toBe(1)
    await advance(FINISH_SAFETY_MS * 3)
    r.sweep()
    expect(sent).toHaveLength(1)
    expect(posted).toHaveLength(0)
  })

  it('the notice itself does not count as Main having told the person', async () => {
    const { r, sent, reported, mainSays, clock, advance } = rig()
    r.add(rig().agent)
    await advance(FINISH_DEBOUNCE_MS)
    mainSays.push({ at: clock(), text: sent[0], assistant: false })
    await advance(FINISH_VERIFY_MS + 1000)
    r.sweep()
    expect(reported.size).toBe(0)
  })

  it('Main busy mid-turn when the agent finishes: held, then delivered, once', async () => {
    let busy = true
    const { r, sent, advance } = rig({ isGenerating: () => busy })
    r.add(rig().agent)
    await advance(FINISH_DEBOUNCE_MS + 30_000)
    expect(sent).toHaveLength(0)
    busy = false
    await advance(10_000)
    expect(sent).toHaveLength(1)
    r.sweep()
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
  })
})

describe('finish reminders while Codex cannot answer', () => {
  it('posts the plain report once after a failed Main turn instead of sending another model request', async () => {
    let failed = false
    const { r, agent, sent, posted, advance } = rig({ mainFailed: () => failed })
    r.add(agent)
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
    failed = true
    for (let i = 0; i < 5; i++) {
      await advance(FINISH_VERIFY_MS)
      r.sweep()
    }
    expect(sent).toHaveLength(1)
    expect(posted).toHaveLength(1)
  })
  it('never sends a new finish into a known failed Main, but resumes after Main answers successfully', async () => {
    let failed = true
    const { r, agent, sent, posted, advance } = rig({ mainFailed: () => failed })
    r.add(agent)
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(0)
    expect(posted).toHaveLength(1)
    failed = false
    r.add({ ...agent, reply: 'A new task is done.', at: agent.at + 1 })
    await advance(FINISH_DEBOUNCE_MS)
    expect(sent).toHaveLength(1)
  })
})
