import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentBackend, SessionHost } from '../agent-backend'

const asks: { prompt: string; opts: Record<string, unknown> }[] = []
let reply: (opts: Record<string, unknown>) => Promise<unknown> = async () => null

vi.mock('../apple-model', () => ({
  appleAsk: (prompt: string, opts: Record<string, unknown>) => {
    asks.push({ prompt, opts })
    return reply(opts)
  }
}))

const { startAppleSession } = await import('./session')

function host(): { h: SessionHost; events: Record<string, unknown>[]; backend: () => AgentBackend; lost: () => number } {
  const events: Record<string, unknown>[] = []
  let b: AgentBackend | null = null
  let lost = 0
  return {
    events,
    backend: () => b as AgentBackend,
    lost: () => lost,
    h: {
      ready: (x) => (b = x),
      event: (e) => events.push(e),
      stderr: () => {},
      exit: () => {},
      resumeLost: () => lost++,
      limit: () => {}
    }
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

describe('a chat on Apple’s model', () => {
  beforeEach(() => {
    asks.length = 0
  })

  it('streams the answer as the other agents do and remembers the conversation', async () => {
    reply = async (opts) => {
      const onText = opts.onText as (s: string) => void
      onText('Hel')
      onText('Hello Ada')
      return { text: 'Hello Ada', model: 'on-device', firstMs: 300, ms: 500 }
    }
    const t = host()
    startAppleSession({ model: 'apple:on-device', cwd: '/x' }, t.h)
    const init = t.events[0]
    expect(init).toMatchObject({ type: 'system', subtype: 'init', model: 'apple:on-device', tools: [] })
    t.backend().send('My name is Ada', [], [])
    await settle()
    const deltas = t.events
      .filter((e) => e.type === 'stream_event')
      .map((e) => (e.event as { delta?: { text: string } }).delta?.text)
      .filter(Boolean)
    expect(deltas).toEqual(['Hel', 'lo Ada'])
    expect(t.events.at(-2)).toMatchObject({ type: 'assistant' })
    expect(t.events.at(-1)).toMatchObject({ type: 'result', subtype: 'success', is_error: false })
    expect(asks[0].opts.model).toBe('on-device')

    t.backend().send('What is my name?', [], [])
    await settle()
    expect(asks[1].prompt).toContain('Person: My name is Ada')

    // A respawn on the same session id keeps the conversation; a Claude id is a lost resume.
    const sid = init.session_id as string
    const again = host()
    startAppleSession({ model: 'apple:pcc', resumeSessionId: sid }, again.h)
    expect(again.events[0].session_id).toBe(sid)
    expect(again.lost()).toBe(0)
    const other = host()
    startAppleSession({ model: 'apple:on-device', resumeSessionId: 'claude-session' }, other.h)
    expect(other.lost()).toBe(1)
  })

  it('says why when there is no answer, and says when PCC fell back to this Mac', async () => {
    reply = async (opts) => {
      ;(opts.onError as (c: string, m: string) => void)('guardrail', 'refused')
      return null
    }
    const t = host()
    startAppleSession({ model: 'apple:on-device' }, t.h)
    t.backend().send('x', [], [])
    await settle()
    expect(t.events.at(-1)).toMatchObject({ type: 'result', is_error: true, result: 'Apple Intelligence declined to answer that.' })

    reply = async () => ({ text: 'ok', model: 'on-device', firstMs: 1, ms: 2, fallback: 'pcc notEntitled' })
    const p = host()
    startAppleSession({ model: 'apple:pcc' }, p.h)
    p.backend().send('x', [], [])
    await settle()
    const said = JSON.stringify(p.events.at(-2))
    expect(said).toMatch(/Answered on this Mac/)
    expect(asks.at(-1)?.opts.model).toBe('pcc')
  })

  it('a stop ends the turn as interrupted', async () => {
    reply = (opts) =>
      new Promise((resolve) => (opts.signal as AbortSignal).addEventListener('abort', () => resolve(null)))
    const t = host()
    startAppleSession({ model: 'apple:on-device' }, t.h)
    t.backend().send('long', [], [])
    await settle()
    t.backend().interrupt()
    await settle()
    expect(t.events.at(-1)).toMatchObject({ type: 'result', result: 'interrupted', is_error: false })
  })
})
