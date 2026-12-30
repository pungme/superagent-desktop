import { describe, expect, it } from 'vitest'
import { MAKING_ROOM_LINE, READ_LINE } from './interjection'
import { QUIET_LINE, SENT_LINE, STARTING_LINE, TurnPhase, WRITING_LINE, phaseWords, waitingLine, type PhaseInfo } from './turn-phase'

const status = (s: string | null): Record<string, unknown> => ({ type: 'system', subtype: 'status', status: s })
const say = (type: string): Record<string, unknown> => ({ type: 'stream_event', event: { type, ...(type === 'content_block_delta' ? { delta: { type: 'text_delta', text: 'x' } } : {}) } })
const call = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' }] } }
const back = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } }

describe('what a run is doing', () => {
  it('requesting and compacting in one breath is making room, until that is over', () => {
    const p = new TurnPhase(0)
    p.event({ type: 'system', subtype: 'init' }, 0, 1)
    p.sent(false, 2)
    p.event(status('requesting'), 0, 100)
    p.event(status('compacting'), 0, 100)
    expect([p.phase, p.requestAt]).toEqual(['compacting', 0])
    p.event(say('content_block_delta'), 0, 200)
    expect(p.phase).toBe('compacting')
    p.event(status(null), 0, 300)
    expect(p.phase).toBe('between')
    p.event(status('requesting'), 0, 301)
    expect([p.phase, p.requestAt]).toEqual(['thinking', 301])
  })
  it('a compaction that fails ends with its turn', () => {
    const p = new TurnPhase(0)
    p.event(status('compacting'), 0, 1)
    p.event({ type: 'result' }, 0, 2)
    expect(p.phase).toBe('idle')
  })
  it('a model that cannot be reached is said, until it answers', () => {
    const p = new TurnPhase(0)
    p.event(status('requesting'), 0, 1)
    p.event({ type: 'system', subtype: 'api_retry', error_status: null }, 0, 2)
    expect(p.retry).toBe('offline')
    p.event({ type: 'system', subtype: 'api_retry', error_status: 529 }, 0, 3)
    expect(p.retry).toBe('overloaded')
    p.event(say('message_start'), 0, 4)
    expect(p.retry).toBeUndefined()
  })
  it('a step, its end, the words after it; a sub-agent changes nothing', () => {
    const p = new TurnPhase(0)
    p.event(status('requesting'), 0, 1)
    p.event(call, 1, 10)
    expect(p.callsFrom).toBe(10)
    p.event({ ...back, parent_tool_use_id: 'a' }, 0, 11)
    expect(p.phase).toBe('thinking')
    p.event(back, 0, 20)
    expect(p.phase).toBe('between')
    p.event(status('requesting'), 0, 21)
    p.event(say('content_block_delta'), 0, 22)
    expect([p.phase, p.since]).toEqual(['writing', 22])
  })
})

describe('what the chat says about a message without an answer', () => {
  const info: PhaseInfo = { phase: 'thinking', since: 0, requestAt: 0, calls: [], callsFrom: 0, inTurn: true }
  const o = { askedAt: 1000, now: 3000, stepShown: false }
  it('is never nothing, unless the step row says it', () => {
    for (const phase of ['starting', 'idle', 'sent', 'thinking', 'writing', 'between', 'compacting'] as const)
      for (const requestAt of [0, 2000])
        for (const quickSince of [undefined, 1500]) expect(waitingLine({ ...info, phase, requestAt, quickSince }, o)?.line).toBeTruthy()
    expect(waitingLine(undefined, o)?.line).toBe(QUIET_LINE)
    expect(waitingLine(null, o)?.line).toBe(STARTING_LINE)
    expect(waitingLine(info, { ...o, stepShown: true })).toBeNull()
  })
  it('making room is said whatever else is going on', () => {
    for (const x of [{}, { requestAt: 2000 }, { quickSince: 1500 }])
      expect(waitingLine({ ...info, ...x, phase: 'compacting' }, { ...o, stepShown: true })?.line).toBe(MAKING_ROOM_LINE)
  })
  it('read only once a request began after it, and slow when that takes long', () => {
    expect(waitingLine({ ...info, requestAt: 999 }, o)?.line).toBe(SENT_LINE)
    expect(waitingLine({ ...info, requestAt: 1001 }, o)).toEqual({ line: READ_LINE })
    expect(waitingLine({ ...info, requestAt: 1001 }, { ...o, now: 30_000 })?.why).toMatch(/model takes long/)
    expect(waitingLine({ ...info, phase: 'writing', requestAt: 1001 }, o)?.line).toBe(WRITING_LINE)
  })
  it('no connection wins over what it would be doing', () => {
    expect(waitingLine({ ...info, retry: 'offline', phase: 'compacting' }, { ...o, stepShown: true })?.line).toMatch(/^No connection to the model/)
  })
  it('a step the window does not know is named', () => {
    const calls = [{ id: 't', name: 'Bash', what: 'swift  test', since: 0 }]
    expect(waitingLine({ ...info, calls }, o)?.line).toBe('A step runs: swift test')
    expect(phaseWords({ ...info, calls })).toBe('running swift test')
  })
  it('an agent that never says when it reads is not said to have read, nor to have not', () => {
    const p = new TurnPhase(0, false)
    p.event({ type: 'system', subtype: 'init' }, 0, 1)
    p.sent(false, 2)
    p.event(call, 1, 1100)
    p.event(back, 0, 1200)
    const seen = { ...info, phase: p.phase, requestAt: p.requestAt, readUnknown: !p.tellsRead }
    expect(waitingLine(seen, { ...o, now: 41_000 })?.line).toBe('Sent. No answer yet')
    expect(phaseWords(seen)).toBeNull()
    expect(p.turnAt).toBe(2)
  })
  it('silence is said with its minutes, from the first one on, and not once the answer has begun', () => {
    const p = new TurnPhase(0)
    p.sent(false, 1000)
    p.event(status('requesting'), 0, 2000)
    const seen = (): PhaseInfo => ({ ...info, phase: p.phase, requestAt: p.requestAt, retry: p.retry, answering: p.answering })
    expect(phaseWords(seen(), 50_000)).toBe('waiting for the model')
    expect(phaseWords(seen(), 190_000)).toBe('no answer from the model for 3 min')
    expect(waitingLine(seen(), { ...o, now: 190_000 })?.why).toMatch(/^No answer from the model for 3 min/)
    p.event({ type: 'system', subtype: 'api_retry', error_status: null }, 0, 330_000)
    expect(phaseWords(seen(), 340_000)).toBe('no answer from the model for 5 min. Trying again')
    expect(waitingLine(seen(), { ...o, now: 340_000 })?.line).toBe('No answer from the model for 5 min. Trying again')
    p.event(say('message_start'), 0, 350_000)
    expect(phaseWords(seen(), 700_000)).not.toMatch(/no answer/)
  })
  it('a Mac short of memory is named after five seconds', () => {
    expect(waitingLine({ ...info, pressure: 'memory' }, o)?.why).toBeUndefined()
    expect(waitingLine({ ...info, pressure: 'memory' }, { ...o, now: 7000 })?.why).toMatch(/short of memory/)
  })
  it.each([
    ['a request', { type: 'system', subtype: 'status', status: 'requesting' }],
    ['a step at once', call]
  ])('a turn that wakes by itself began when it woke, not with the last message (%s)', (_n, first) => {
    const p = new TurnPhase(0)
    p.sent(false, 1)
    p.event({ type: 'result' }, 0, 2000)
    p.event(first, 1, 7_200_000)
    p.event(back, 0, 7_202_000)
    expect(p.turnAt).toBe(7_200_000)
  })
})
