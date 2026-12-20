import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startWithModelRecovery, type SessionStarter } from './model-recovery'
import type { AgentBackend, AgentStartOptions, SessionHost } from './agent-backend'
import { TranscriptProjector } from './transcript'

const running: AgentBackend[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const b of running.splice(0)) b.kill()
  vi.useRealTimers()
})

function setup(provider: 'claude' | 'codex' | 'antigravity') {
  const launches: { opts: AgentStartOptions; host: SessionHost; backend: AgentBackend }[] = []
  const events: Record<string, unknown>[] = []
  let proxy!: AgentBackend
  const exit = vi.fn()
  const start: SessionStarter = (opts, _ctx, host) => {
    const backend: AgentBackend = {
      send: vi.fn(() => true),
      interrupt: vi.fn(),
      hardInterrupt: vi.fn(async () => true),
      kill: vi.fn(),
      writable: true
    }
    launches.push({ opts, host, backend })
    host.ready(backend)
  }
  startWithModelRecovery(
    start,
    { provider, model: 'foreign-model', resumeSessionId: 'original' },
    { env: {} },
    {
      ready: (b) => {
        proxy = b
      },
      event: (e) => events.push(e),
      exit,
      stderr: vi.fn(),
      resumeLost: vi.fn(),
      limit: vi.fn()
    }
  )
  running.push(proxy)
  return { launches, events, proxy, exit }
}
const fail = {
  type: 'result',
  is_error: true,
  subtype: 'error_during_execution',
  result: 'Error running remote compact task: model_not_found'
}

describe.each(['claude', 'codex', 'antigravity'] as const)(
  '%s bounded model recovery',
  (provider) => {
    it('repairs a model rejected on resume once, preserving input, images and the original session', async () => {
      const r = setup(provider)
      const images = [{ mediaType: 'image/png', data: 'test' }]
      r.proxy.send('Keep my pending request', images, ['/image.png'])
      r.launches[0].host.exit(1, 'invalid model selection')
      r.proxy.send('And this message', [], [])
      await vi.advanceTimersByTimeAsync(0)
      expect(r.launches).toHaveLength(2)
      expect(r.launches[1].opts).toMatchObject({
        model: 'default',
        resumeSessionId: 'original',
        provider
      })
      expect(r.launches[1].backend.send).toHaveBeenNthCalledWith(
        1,
        'Keep my pending request',
        images,
        ['/image.png']
      )
      expect(r.launches[1].backend.send).toHaveBeenNthCalledWith(2, 'And this message', [], [])
      expect(r.exit).not.toHaveBeenCalled()
    })
    it('repairs compaction, ignores late exits, then backs off without ending the pending turn', async () => {
      const r = setup(provider)
      r.proxy.send('/compact', [], [])
      r.launches[0].host.event(fail)
      r.launches[0].host.exit(1, 'invalid model selection')
      await vi.advanceTimersByTimeAsync(0)
      expect(r.launches).toHaveLength(2)
      expect(r.launches[1].backend.send).toHaveBeenCalledExactlyOnceWith('/compact', [], [])
      r.launches[1].host.event(fail)
      await vi.advanceTimersByTimeAsync(1999)
      expect(r.launches).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(r.launches).toHaveLength(3)
      r.launches[2].host.event({ type: 'result', is_error: false, subtype: 'success' })
      const projector = new TranscriptProjector()
      const wire = r.events.flatMap((e) => projector.project(e).persist)
      expect(wire.filter((e) => e.kind === 'turn_end')).toEqual([
        { kind: 'turn_end', ok: true, subtype: 'success' }
      ])
      expect(r.events.filter((e) => e.subtype === 'model_recovery')).toHaveLength(1)
    })
  }
)

it('does not repeat completed tool actions while recovering the saved thread', async () => {
  const r = setup('codex')
  r.proxy.send('Do the deployment', [], [])
  r.launches[0].host.event({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Bash' }] }
  })
  r.launches[0].host.event(fail)
  await vi.advanceTimersByTimeAsync(0)
  expect(r.launches[1].backend.send).toHaveBeenCalledWith(
    expect.stringContaining('Do not repeat completed actions'),
    [],
    []
  )
})

it('does not recover after the person stops the chat', async () => {
  const r = setup('codex')
  r.launches[0].host.event(fail)
  r.proxy.kill()
  await vi.advanceTimersByTimeAsync(0)
  expect(r.launches).toHaveLength(1)
})

it('retries network/provider errors at a capped delay, but leaves real token limits to quota routing', async () => {
  const r = setup('codex')
  r.proxy.send('Keep this request', [], [])
  for (let attempt = 0; attempt < 8; attempt++) {
    r.launches.at(-1)!.host.event({ ...fail, result: 'ECONNRESET' })
    const delay = Math.min(30_000, 1000 * 2 ** attempt)
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(r.launches).toHaveLength(attempt + 1)
    await vi.advanceTimersByTimeAsync(1)
  }
  expect(r.launches).toHaveLength(9)
  expect(r.events.filter((e) => e.type === 'result')).toHaveLength(0)
  r.launches.at(-1)!.host.event({ ...fail, result: 'context_length_exceeded' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.launches).toHaveLength(9)
  expect(r.events.filter((e) => e.type === 'result')).toHaveLength(1)
})

it('cancels a scheduled reconnect when the person interrupts', async () => {
  const r = setup('claude')
  r.proxy.send('request', [], [])
  r.launches[0].host.event({ ...fail, result: 'network disconnected' })
  r.proxy.interrupt()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.launches).toHaveLength(1)
})

it('does not retry a failed result caused by the person interrupting an active turn', async () => {
  const r = setup('codex')
  r.proxy.send('request', [], [])
  r.proxy.interrupt()
  r.launches[0].host.event({ ...fail, result: 'interrupted' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.launches).toHaveLength(1)
})

it('keeps an empty successful result pending until the provider actually replies', async () => {
  const r = setup('codex')
  r.proxy.send('Please answer', [], [])
  r.launches[0].host.event({ type: 'result', subtype: 'success', is_error: false })
  expect(r.events.filter((e) => e.type === 'result')).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1000)
  expect(r.launches).toHaveLength(2)
  r.launches[1].host.event({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Here is the answer.'
  })
  expect(r.events.filter((e) => e.type === 'result')).toHaveLength(1)
})
