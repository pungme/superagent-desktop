import { describe, expect, it } from 'vitest'
import { agentOf } from './app-catalog'
import { jobState, openItems, pickedPlace, troubleOf, type JobEvent } from './app-job'

const e = (kind: string, d: object = {}, ts = 2): JobEvent => ({ ts, kind, data: JSON.stringify(d) })
const at = { online: true, stopped: false }
const a = { origin: 'ours', catalogId: 'example' }
const job = { what: 'x', text: 'x', at: 1, had: 0 }
const state = (ev: JobEvent[], o = {}): ReturnType<typeof jobState> => jobState(a, job, ev, () => [], { working: true, ...at, ...o })

describe('why a job stopped', () => {
  it.each([
    ['nothing, when it finished', [e('turn_end', { ok: true })], {}, undefined],
    ['sign in', [], { signIn: { accountId: 'a1', who: 'Claude' } }, 'signin'],
    ['stopped', [], { stopped: true }, 'stopped'],
    ['stopped, in a turn that ends well', [e('turn_end', { ok: true })], { stopped: true }, 'stopped'],
    ['nothing, when it answered before Stop', [e('assistant', { text: 'Done.' }), e('turn_end', { ok: true })], { stopped: true }, undefined],
    ['limit', [e('notice', { text: "You've hit your weekly limit · resets 9pm (Europe/Berlin)" })], {}, 'limit'],
    ['limit as its last words', [e('assistant', { text: "You've hit your weekly limit" }), e('turn_end', { ok: true })], {}, 'limit'],
    ['offline', [], { online: false }, 'offline'],
    ['network', [e('notice', { text: 'Connection recovery paused after five tries without an answer. Your pending messages are kept.' })], {}, 'offline'],
    ['paused', [e('notice', { text: 'Provider disconnected. Paused after ten tries. Your pending messages are kept in this open chat.' })], {}, 'failed'],
    ['unknown', [], {}, 'failed']
  ])('%s', (_n, ev, o, why) => {
    const t = troubleOf(ev as JobEvent[], { ...at, ...o })
    expect(t?.why).toBe(why)
    expect(t?.text ?? '').not.toMatch(/pending|provider/i)
  })
})

describe('what it is on', () => {
  it('ticks off its steps, once each, without its own hand-ins', () => {
    expect(
      state([
        e('tool', { id: '1', name: 'WebFetch', detail: 'https://www.a.example/x' }),
        e('tool_result', { toolId: '1', ok: true }),
        e('tool', { id: '2', name: 'mcp__cove-browser__apps_hand_in' }),
        e('tool', { id: '3', name: 'WebFetch', detail: 'https://a.example/y' }),
        e('tool_result', { toolId: '3', ok: true }),
        e('tool', { id: '4', name: 'WebSearch', detail: 'prices' })
      ])?.steps
    ).toEqual([
      { text: 'Reading a.example', done: true },
      { text: 'Searching for “prices”', done: false }
    ])
  })
  it('says that it tries again, until it works again', () => {
    const cut = e('notice', { text: 'Provider disconnected. The provider could not finish the turn. Reconnecting automatically (…).' })
    expect(state([cut])?.waits).toMatch(/Trying again by itself/)
    expect(state([cut, e('tool', { id: '1', name: 'Read' })])?.waits).toBeUndefined()
    expect(state([], { online: false })?.waits).toMatch(/No internet/)
  })
  it('is nothing once the chat went on to something else', () => {
    expect(state([e('user', { text: 'x' }), e('user', { text: 'and this' })])).toBeUndefined()
  })
  it('opens only a web address or a file', () => {
    const place = (where: string): unknown => pickedPlace(a, () => [{ id: 'i', name: 'N', where }], 'i')
    expect(place('https://a.example/x')).toEqual({ text: 'N', where: 'https://a.example/x' })
    for (const w of ['javascript:alert(1)', 'file:///etc/passwd', 'x', '']) expect(place(w)).toBeUndefined()
  })
})

describe('the entries with a button of their own', () => {
  it('only those that are missing, when the app says so; the picked one first', () => {
    const start = agentOf(a)!.start
    const before = start.open
    start.open = { ...before!, only: { field: 'state', is: 'missing' } }
    try {
      const rows = [{ id: 'a', name: 'A', state: 'missing' }, { id: 'b', name: 'B', state: 'saved' }, { id: 'c', name: 'C', state: 'missing' }]
      expect(openItems(a, () => rows, 'a').map((x) => x.id)).toEqual(['a', 'c'])
    } finally {
      start.open = before
    }
  })
})
