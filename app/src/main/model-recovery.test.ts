import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setReachabilityProbe, startWithModelRecovery, type SessionStarter } from './model-recovery'
import { apiReachable } from './net-probe'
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
  const resumeLost = vi.fn()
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
      resumeLost,
      limit: vi.fn()
    }
  )
  running.push(proxy)
  return { launches, events, proxy, exit, resumeLost }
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

it('relaunches on the model picked since the start, not the first one', async () => {
  const r = setup('claude')
  r.launches[0].backend.setModel = vi.fn(() => true)
  r.proxy.send('Go on', [], [])
  expect(r.proxy.setModel?.('opus')).toBe(true)
  r.launches[0].host.exit(1, 'provider crashed')
  await vi.advanceTimersByTimeAsync(1000)
  expect(r.launches).toHaveLength(2)
  expect(r.launches[1].opts.model).toBe('opus')
})

it('does not recover after the person stops the chat', async () => {
  const r = setup('codex')
  r.launches[0].host.event(fail)
  r.proxy.kill()
  await vi.advanceTimersByTimeAsync(0)
  expect(r.launches).toHaveLength(1)
})

it('retries provider errors at a capped delay, but leaves real token limits to quota routing', async () => {
  const r = setup('codex')
  r.proxy.send('Keep this request', [], [])
  for (let attempt = 0; attempt < 8; attempt++) {
    r.launches.at(-1)!.host.event({ ...fail, result: 'Overloaded: the provider returned 529' })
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

describe('offline: one line, no relaunch until the network answers', () => {
  const ERR = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
  const errLine = { type: 'assistant', message: { content: [{ type: 'text', text: ERR }] } }
  const errResult = { type: 'result', subtype: 'success', is_error: true, result: ERR }
  let online = false
  let probes = 0
  beforeEach(() => {
    online = false
    probes = 0
    setReachabilityProbe(async () => {
      probes++
      return online
    })
  })
  afterEach(() => setReachabilityProbe(apiReachable))
  const notices = (events: Record<string, unknown>[]): Record<string, unknown>[] =>
    events.filter((e) => e.subtype === 'model_recovery')
  const errorBubbles = (events: Record<string, unknown>[]): Record<string, unknown>[] =>
    events.filter((e) => e.type === 'assistant' && JSON.stringify(e).includes('ENOTFOUND'))

  it('a 20 minute outage leaves no error bubbles, one notice id, and resumes once when back', async () => {
    const r = setup('claude')
    r.proxy.send('Fix the header', [], [])
    r.launches[0].host.event({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Bash' }] }
    })
    r.launches[0].host.event(errLine)
    r.launches[0].host.event(errResult)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    // Only reachability checks ran while offline: no CLI was relaunched.
    expect(r.launches).toHaveLength(1)
    expect(probes).toBeGreaterThan(30)
    expect(errorBubbles(r.events)).toHaveLength(0)
    const ids = new Set(notices(r.events).map((e) => e.noticeId))
    expect(ids.size).toBe(1)
    expect(notices(r.events)[0]).toMatchObject({ update: false, offline: true })
    expect(String(notices(r.events)[0].message)).toMatch(/^Connection to Claude dropped/)
    expect(r.events.filter((e) => e.type === 'result')).toHaveLength(0)

    online = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(r.launches).toHaveLength(2)
    expect(r.launches[1].opts.resumeSessionId).toBe('original')
    expect(r.launches[1].backend.send).toHaveBeenCalledTimes(1)
    expect(r.launches[1].backend.send).toHaveBeenCalledWith(
      expect.stringContaining('from where you stopped'),
      [],
      []
    )
    r.launches[1].host.event({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Header fixed.' }] }
    })
    r.launches[1].host.event({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Header fixed.'
    })
    const last = notices(r.events).at(-1)!
    expect(last).toMatchObject({ update: true, offline: false, noticeId: [...ids][0] })
    expect(String(last.message)).toMatch(/Connection restored.*Carrying on/)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(r.launches).toHaveLength(2)
  })

  it('a relaunch that fails again while DNS answers only recounts the same notice', async () => {
    const r = setup('codex')
    r.proxy.send('request', [], [])
    for (let i = 0; i < 5; i++) {
      r.launches.at(-1)!.host.event(errLine)
      r.launches.at(-1)!.host.event(errResult)
      online = true
      await vi.advanceTimersByTimeAsync(30_000)
    }
    expect(r.launches).toHaveLength(6)
    expect(errorBubbles(r.events)).toHaveLength(0)
    const n = notices(r.events)
    expect(new Set(n.map((e) => e.noticeId)).size).toBe(1)
    expect(n.at(-1)!.message).toMatch(/\(5 tries\)/)
  })

  it('the person stopping it ends the wait: no relaunch after', async () => {
    const r = setup('claude')
    r.proxy.send('request', [], [])
    r.launches[0].host.event(errLine)
    r.launches[0].host.event(errResult)
    r.proxy.interrupt()
    online = true
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(r.launches).toHaveLength(1)
    expect(r.events.filter((e) => e.type === 'result')).toHaveLength(1)
  })

  it('a message typed while offline waits and goes once with the resume', async () => {
    const r = setup('claude')
    r.proxy.send('first', [], [])
    r.launches[0].host.event(errLine)
    r.launches[0].host.event(errResult)
    r.proxy.send('continue', [], [])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.launches).toHaveLength(1)
    online = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(r.launches).toHaveLength(2)
    expect(r.launches[1].backend.send).toHaveBeenNthCalledWith(1, 'first', [], [])
    expect(r.launches[1].backend.send).toHaveBeenNthCalledWith(2, 'continue', [], [])
  })

  it('the phone gets the first offline line and the back-online line, not every recount', () => {
    const p = new TranscriptProjector()
    const base = { type: 'system', subtype: 'model_recovery', offline: true, noticeId: 'n' }
    expect(p.project({ ...base, update: false, message: 'Offline: waiting' }).persist).toHaveLength(
      1
    )
    expect(
      p.project({ ...base, update: true, message: 'Offline: waiting (3 tries)' }).persist
    ).toHaveLength(0)
    expect(
      p.project({ ...base, offline: false, update: true, message: 'Back online' }).persist
    ).toHaveLength(1)
  })
})

describe.each(['claude', 'codex', 'antigravity'] as const)('%s interrupted by us', (provider) => {
  /** A backend whose process ends only when the test says so, as a real one does. */
  function cutting() {
    const r = setup(provider)
    let gone!: (ended: boolean) => void
    r.launches[0].backend.hardInterrupt = vi.fn(() => new Promise<boolean>((res) => (gone = res)))
    r.proxy.send('Long work', [], [])
    return { ...r, gone: (ended = true) => gone(ended) }
  }
  const lines = (events: Record<string, unknown>[]) =>
    events.filter((e) => e.subtype === 'model_recovery' || e.is_error === true || /error/.test(String(e.subtype)))

  it('a send while the process is ending never brings a second one up', async () => {
    const r = cutting()
    const done = r.proxy.hardInterrupt()
    expect(r.proxy.send('continue', [], [])).toBe(false)
    expect(r.proxy.writable).toBe(false)
    r.launches[0].host.exit(0)
    r.gone()
    expect(await done).toBe(true)
    r.proxy.send('and again', [], [])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.launches).toHaveLength(1)
    expect(lines(r.events)).toEqual([])
  })

  it('failed results of the run being cut are one quiet end, during and after', async () => {
    const r = cutting()
    const done = r.proxy.hardInterrupt()
    const failed = { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'aborted', errors: ['x'] }
    r.launches[0].host.event(failed) // the turn we cut
    r.launches[0].host.event({
      type: 'assistant',
      message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: aborted' }] }
    })
    r.launches[0].host.event(failed) // the queued message the CLI started on its way out
    r.launches[0].host.stderr('Error: aborted')
    r.gone()
    await done
    r.launches[0].host.event(failed)
    r.launches[0].host.exit(1, 'killed')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.launches).toHaveLength(1)
    expect(r.events).toHaveLength(1)
    expect(r.events[0]).toMatchObject({ type: 'result', subtype: 'success', result: 'interrupted' })
    // Neither a failure nor proof the account works.
    expect(r.events[0].is_error).toBeUndefined()
    expect(r.events[0].errors).toBeUndefined()
  })

  it('a cut that did not end the process leaves the session usable', async () => {
    const r = cutting()
    const done = r.proxy.hardInterrupt()
    r.gone(false)
    expect(await done).toBe(false)
    expect(r.proxy.send('go on', [], [])).toBe(true)
  })

  it('a soft interrupt then a message: the cut turn is no failure, and a later crash still recovers', async () => {
    const r = setup(provider)
    r.proxy.send('First', [], [])
    r.proxy.interrupt()
    r.proxy.send('Second', [], [])
    r.launches[0].host.event({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'aborted' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.launches).toHaveLength(1)
    expect(lines(r.events)).toEqual([])
    r.launches[0].host.exit(1, 'provider crashed')
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.launches).toHaveLength(2)
    expect(r.launches[1].backend.send).toHaveBeenCalledTimes(1)
    expect(r.launches[1].backend.send).toHaveBeenCalledWith('Second', [], [])
  })

  it('a stop while a relaunch is due leaves nothing behind', async () => {
    const r = setup(provider)
    r.proxy.send('Work', [], [])
    r.launches[0].host.exit(1, 'provider crashed')
    r.proxy.kill()
    expect(r.proxy.send('late', [], [])).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.launches).toHaveLength(1)
  })
})

describe('a process that can never start again', () => {
  const gone = {
    type: 'result',
    is_error: true,
    subtype: 'error_during_execution',
    errors: ['No conversation found with session ID: original']
  }
  it('a missing conversation: the request goes to a new one, once, and the chat is told', async () => {
    const r = setup('claude')
    r.proxy.send('Fix these', [], [])
    r.launches[0].host.event(gone)
    r.launches[0].host.exit(1, 'No conversation found with session ID: original')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(r.launches).toHaveLength(2)
    expect(r.launches[1].opts.resumeSessionId).toBeUndefined()
    expect(r.launches[1].backend.send).toHaveBeenCalledExactlyOnceWith('Fix these', [], [])
    expect(r.resumeLost).toHaveBeenCalledTimes(1)
    // Ten minutes without an answer are said, once; nothing about the lost conversation.
    expect(r.events).toEqual([expect.objectContaining({ message: expect.stringContaining('No answer from Claude for 2 min') })])
  })
  it('with nothing to answer it is not started again, until a message comes', async () => {
    const r = setup('claude')
    r.launches[0].host.exit(1, 'No conversation found with session ID: original')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(r.launches).toHaveLength(1)
    expect(r.exit).toHaveBeenCalledTimes(1)
  })
  it('one that dies at every start with nothing to answer stops after a few tries', async () => {
    const r = setup('claude')
    for (let i = 0; i < 20; i++) {
      r.launches.at(-1)!.host.exit(1, 'crashed')
      await vi.advanceTimersByTimeAsync(31_000)
    }
    expect(r.launches).toHaveLength(6)
    expect(r.exit).toHaveBeenCalledTimes(1)
  })
  it('while someone waits it tries ten times, then pauses with the message kept', async () => {
    const r = setup('claude')
    r.proxy.send('Work', [], [])
    for (let i = 0; i < 11; i++) {
      r.launches.at(-1)!.host.exit(1, 'crashed')
      await vi.advanceTimersByTimeAsync(31_000)
    }
    expect(r.launches).toHaveLength(11)
    expect(r.events.at(-1)?.message).toMatch(/Paused after ten automatic retries.*kept/)
    expect(r.events.at(-2)).toMatchObject({ type: 'result', interrupted: true })
    r.proxy.send('Go on', [], [])
    await vi.advanceTimersByTimeAsync(0)
    expect(r.launches).toHaveLength(12)
    expect(r.launches[11].backend.send).toHaveBeenNthCalledWith(1, 'Work', [], [])
  })
})
