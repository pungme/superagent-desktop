import { describe, expect, it } from 'vitest'
import { howFar, jobState, pickedPlace, troubleOf, type JobEvent } from './app-job'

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
    ['stopped, though the cut turn ended well a moment later', [e('turn_end', { ok: true }, 9)], { stopped: true, stoppedAt: 8 }, 'stopped'],
    ['nothing, when it had finished before', [e('assistant', { text: 'All here.' }, 6), e('turn_end', { ok: true }, 7)], { stopped: true, stoppedAt: 8 }, undefined],
    ['stopped, in a turn that ends well', [e('turn_end', { ok: true })], { stopped: true }, 'stopped'],
    ['nothing, when it answered before Stop', [e('assistant', { text: 'Done.' }), e('turn_end', { ok: true })], { stopped: true }, undefined],
    ['limit', [e('notice', { text: "You've hit your weekly limit · resets 9pm (Europe/Berlin)" })], {}, 'limit'],
    ['limit as its last words', [e('assistant', { text: "You've hit your weekly limit" }), e('turn_end', { ok: true })], {}, 'limit'],
    ['offline', [], { online: false }, 'offline'],
    ['network', [e('notice', { text: 'Connection recovery paused after five tries without an answer. Your pending messages are kept.' })], {}, 'offline'],
    ['limit, with what a restarted chat adds to it', [e('notice', { text: "⚠ You've hit your weekly limit · resets 9pm (Europe/Berlin) Your message is still in this conversation. Check the error and retry." })], {}, 'limit'],
    ['paused', [e('notice', { text: 'Provider disconnected. Paused after ten tries. Your pending messages are kept in this open chat.' })], {}, 'failed'],
    ['unknown', [], {}, 'failed']
  ])('%s', (_n, ev, o, why) => {
    const t = troubleOf(ev as JobEvent[], { ...at, ...o })
    expect(t?.why).toBe(why)
    expect(t?.text ?? '').not.toMatch(/pending|provider/i)
  })
})

it('says when the allowance comes back in a whole sentence', () => {
  const said = (text: string): string | undefined => troubleOf([e('notice', { text })], at)?.text
  const still = ' Your message is still in this conversation. Check the error and retry.'
  expect(said("⚠ You've hit your weekly limit · resets 9pm (Europe/Berlin)" + still)).toBe('Your agent has used up its allowance. It resets 9pm (Europe/Berlin).')
  expect(said("⚠ You've hit your weekly limit · resets Nov 30 at 9:30pm (America/Argentina/Buenos_Aires)" + still)).toBe('Your agent has used up its allowance. It resets Nov 30 at 9:30pm (America/Argentina/Buenos_Aires).')
  expect(said("You've hit your 5-hour limit · resets 12pm (Europe/Berlin) · out of usage credits")).toBe('Your agent has used up its allowance. It resets 12pm (Europe/Berlin).')
  expect(said("⚠ You've hit your limit" + still)).toBe('Your agent has used up its allowance.')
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
    for (const w of ['/Users/me/a.pdf', '~/a.pdf']) expect(place(w)).toEqual({ text: 'N', where: w })
    for (const w of ['javascript:alert(1)', 'file:///etc/passwd', 'x', '']) expect(place(w)).toBeUndefined()
    // Only looking for one of these would call the server it names.
    for (const w of ['//server/share/a.pdf', '/\\server/share/a.pdf', '\\\\server\\share\\a.pdf', ' //server/a']) expect(place(w), w).toBeUndefined()
  })
})

it('an entry with no result says only what is known of it', () => {
  const given = { what: 'x', text: 'x', at: 1, had: 0, item: 'asked', open: ['asked', 'waited'] }
  expect(howFar('typed', undefined, false)).toBe('new')
  expect(howFar('typed', undefined, true)).toBe('open')
  expect(howFar('asked', given, false)).toBe('begun')
  expect(howFar('came-in', given, false)).toBe('begun')
  expect(howFar('waited', given, false)).toBe('open')
  // A job from before this was kept.
  expect(howFar('waited', { ...given, open: undefined }, false)).toBe('open')
})
