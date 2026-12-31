import { describe, expect, it } from 'vitest'
import type { TodayAgent } from './today-agents'
import { answerPlace, liveAgents, splitAsks, type AskChat, type TodayAsk } from './today-asks'

const ask = (requestId: string, sessionId: string, more: Partial<TodayAsk> = {}): TodayAsk => ({
  requestId,
  sessionId,
  workspaceId: 'w',
  toolName: 'Bash',
  preview: 'git push',
  kind: 'permission',
  ...more
})
const chats: Record<string, AskChat | null> = {
  main: { id: 'main', title: 'Main', conductor: 'main' },
  agent: { id: 'agent', title: '#12 Header', conductor: 'main' },
  's-agent': { id: 'agent', title: '#12 Header', conductor: 'main' },
  chat: { id: 'chat', title: 'A chat' },
  gone: null
}

describe('where Today answers a request', () => {
  it('never here for a Conductor or its agents, whatever the request is', () => {
    for (const kind of ['permission', 'guardrail', 'browser', 'handoff', 'login', 'key'])
      for (const who of ['main', 'agent']) expect(answerPlace(ask('a', who, { kind }), chats[who])).toBe('own-card')
  })
  it('a key and a saved login go to their own card; a plain prompt of another chat is answered here', () => {
    expect(answerPlace(ask('a', 'chat', { kind: 'login', toolName: 'mcp__cove-browser__sign_in' }), chats.chat)).toBe('own-card')
    expect(answerPlace(ask('a', 'chat', { kind: 'permission', toolName: 'mcp__cove-browser__sign_in' }), chats.chat)).toBe('own-card')
    expect(answerPlace(ask('a', 'chat', { toolName: 'mcp__cove-browser__run_with_key' }), chats.chat)).toBe('own-card')
    expect(answerPlace(ask('a', 'chat', { kind: 'key', toolName: 'x' }), chats.chat)).toBe('own-card')
    expect(answerPlace(ask('a', 'chat', { kind: 'guardrail' }), chats.chat)).toBe('here')
    expect(answerPlace(ask('a', 'gone'), null)).toBe('here')
  })
  it('not until it is known whose it is', () => {
    expect(answerPlace(ask('a', 'new'), undefined)).toBe('own-card')
  })
})

describe('the rows', () => {
  it('one pointer for each chat of a Conductor, by its chat or session id, with how much waits', () => {
    const r = splitAsks(
      [ask('1', 'main'), ask('2', 'agent'), ask('3', 's-agent'), ask('4', 'chat'), ask('5', 'gone')],
      chats,
      new Set()
    )
    expect(r.rows.map((a) => a.requestId)).toEqual(['4', '5'])
    expect(r.pointers.map((p) => [p.chatId, p.main, p.ask.requestId, p.count])).toEqual([
      ['main', true, '1', 1],
      ['agent', false, '2', 2]
    ])
  })
  it('an agent that has its row gets no second one, and its older requests are no rows of their own', () => {
    const r = splitAsks([ask('1', 'agent'), ask('2', 'agent'), ask('3', 'chat')], chats, new Set(['agent']))
    expect(r.pointers).toEqual([])
    expect(r.countOf.get('agent')).toBe(2)
    expect(r.rows.map((a) => a.requestId)).toEqual(['3'])
    // Listed, and main has not said yet whose chat it is.
    expect(splitAsks([ask('1', 'agent')], {}, new Set(['agent'])).rows).toEqual([])
  })
})

describe('an agent whose request is over, before its list was read again', () => {
  const agent = (over: object = {}): TodayAgent =>
    ({
      workspaceId: 'w', project: 'p', state: 'needs-you', at: 1,
      s: { chatId: 'agent', title: 'Header', approval: { requestId: '2', preview: 'git push', line: 'Wants to push' }, ...over }
    }) as unknown as TodayAgent
  const live = (a: TodayAgent, asks: TodayAsk[], ended: string[]): TodayAgent[] =>
    liveAgents([a], asks, chats, (id) => ended.includes(id), (x) => `Line of ${x.requestId}`)
  it('keeps the very row while its request waits', () => {
    const a = agent()
    expect(live(a, [ask('2', 'agent')], [])[0]).toBe(a)
  })
  it('names the newest of its own that still waits, else its question, else goes at once', () => {
    const left = [ask('0', 's-agent'), ask('1', 'agent'), ask('9', 'chat')]
    expect(live(agent(), left, ['2'])[0].s.approval).toMatchObject({ requestId: '1', line: 'Line of 1' })
    const q = live(agent({ ask: { question: 'Ship it?', options: [] } }), [], ['2'])
    expect([q[0].s.approval, q[0].s.ask?.question]).toEqual([undefined, 'Ship it?'])
    expect(live(agent(), [ask('9', 'chat')], ['2'])).toEqual([])
  })
})
