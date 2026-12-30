import { describe, expect, it } from 'vitest'
import { conductorPrompt } from './conductor'
import { JOIN_TOOL_TEXT, JOINED_RUN_STEPS, quietRunText, simulatorPlanLines, SIMULATOR_TESTING_RULE } from './conductor-simulator'
import { handOff, holdLines, holdsFor, type SimQueue } from './sim-handoff'

const queue = (waiting: string[], extra: Partial<SimQueue> = {}): SimQueue => ({
  device: 'iPhone 17',
  holder: 'a1',
  kind: 'testing',
  booted: true,
  waiting,
  ...extra
})
/** Chats a1, a2 … are project A's agents, b1 … project B's, both numbered from #101; "me" is A's own chat. */
const whose =
  (project: string) =>
  (c: string): { name: string; own: boolean } | null =>
    c === 'me' && project === 'a'
      ? { name: 'the person\'s chat "Notes"', own: false }
      : c.startsWith(project)
        ? { name: `#${100 + Number(c.slice(1))} Fix header`, own: true }
        : null
const read = (project: string, ...q: SimQueue[]): string[] => {
  const h = holdsFor(q, whose(project))
  return [...holdLines(h), ...simulatorPlanLines(h)]
}
const plan = (project: string, ...q: SimQueue[]): string[] => simulatorPlanLines(holdsFor(q, whose(project)))

describe('Conductor simulator planning from the real queue', () => {
  it('says nothing for an empty line, one waiter, or one waiter on each of two devices', () => {
    expect(plan('a')).toEqual([])
    expect(plan('a', queue([]), queue(['a2']), queue(['a3'], { device: 'iPad Pro' }))).toEqual([])
  })

  it('two of its own waiting: join them, by name, and hold no other work', () => {
    const [line] = plan('a', queue(['a2', 'a3']))
    expect(line).toContain('2 waiting; next is #102 Fix header')
    expect(line).toContain('2 are yours (#102 Fix header, #103 Fix header): join those whose code is finished with conductor_join_simulator_tests')
    expect(line).toContain('hold no other work')
  })

  it('two projects waiting: each is told to join only its own two or more', () => {
    const q = queue(['a2', 'b1', 'b2'])
    const a = read('a', q).join('\n')
    expect(a).toContain("waiting; next is #102 Fix header")
    expect(a).not.toMatch(/join|yours|#101 Fix header, |b1|b2/)
    expect(a).toContain("another project's agent")
    const b = read('b', q).join('\n')
    expect(b).toContain("held by another project's agent (running a test)")
    expect(b).toContain("next is another project's agent. 2 are yours (#101 Fix header, #102 Fix header): join")
    // One of each: nobody joins, both still start less phone work.
    for (const p of ['a', 'b']) {
      const [line] = plan(p, queue(['a2', 'b1']))
      expect(line).toContain('2 waiting')
      expect(line).not.toContain('join')
      expect(line).toContain('start at most one new feature needing this device')
    }
  })

  it('a project with nobody in line reads no ticket number at all, and no advice to join', () => {
    const c = read('c', queue(['a2', 'a3', 'b1'])).join('\n')
    expect(c).not.toMatch(/#\d|join|yours/)
  })

  it("the person's own chat in line is no agent to join", () => {
    const [line] = plan('a', queue(['me', 'a2']))
    expect(line).toContain('next is the person\'s chat "Notes"')
    expect(line).not.toContain('join')
  })

  it('counts chats, not names: two with one name are two', () => {
    const twins = (c: string): { name: string; own: boolean } => ({ name: '#101 Fix header', own: c !== '' })
    expect(simulatorPlanLines(holdsFor([queue(['x', 'y'])], twins))[0]).toContain('2 waiting')
  })

  it('two devices of one kind are told apart', () => {
    const lines = read('a', queue(['a2', 'a3']), queue(['a4', 'a5'], { device: 'iPhone 17 Pro' }))
    expect(lines.filter((l) => l.startsWith('iPhone 17 simulator'))).toHaveLength(2)
    expect(lines.filter((l) => l.startsWith('iPhone 17 Pro simulator'))).toHaveLength(2)
  })

  it("another project's idle holder is not offered to conductor_free_simulator", () => {
    const q = queue(['a2'], { holder: 'b1', kind: 'idle' })
    expect(read('a', q)[0]).not.toContain('conductor_free_simulator')
    expect(read('b', q)[0]).toContain('conductor_free_simulator')
  })

  it('keeps the order with 17 waiting', () => {
    const [line] = plan('a', queue(Array.from({ length: 17 }, (_, n) => `a${n + 2}`)))
    expect(line).toContain('17 waiting; next is #102 Fix header')
  })

  it('does not take an active stand-in simulator for a batch; takes it only when idle', async () => {
    let active = true
    let taken = 0
    const deps = {
      holder: async () => ({
        chatId: 'owner',
        name: '#1 Checkout',
        kind: active ? ('testing' as const) : ('idle' as const)
      }),
      takeOver: async () => {
        taken++
      },
      waiting: () => {},
      finished: () => {},
      sleep: async () => {},
      now: () => 0,
      timeoutMs: 0,
      pollMs: 1
    }
    expect((await handOff('iPhone 17', deps)).took).toBe(false)
    expect(taken).toBe(0)
    active = false
    expect((await handOff('iPhone 17', deps)).took).toBe(true)
    expect(taken).toBe(1)
  })
})

describe('joined-test instructions reach every project Conductor', () => {
  it('ships in the actual prompt, names its exception and the tool', () => {
    expect(conductorPrompt('auto')).toContain(SIMULATOR_TESTING_RULE)
    expect(conductorPrompt('confirm')).toContain(SIMULATOR_TESTING_RULE)
    expect(SIMULATOR_TESTING_RULE).toContain('the one exception to not holding back work')
    expect(SIMULATOR_TESTING_RULE).toContain('conductor_join_simulator_tests')
  })

  it('the message about a quiet run names it and both ways to end it', () => {
    const text = quietRunText('#810 Checkout', ['#811 Search', '#812 Profile'], 15, false)
    for (const x of ['#810 Checkout', '#811 Search, #812 Profile', 'conductor_join_simulator_tests', "end: 'reported'", "end: 'failed'"])
      expect(text).toContain(x)
    expect(text).toContain('did nothing for 15 minutes')
    expect(quietRunText('#810 Checkout', ['#811 Search'], 45, true)).toMatch(/ended its turn 45 minutes ago.*background task of it still runs/)
  })

  it('the tool says who may be joined, its answer how to run it', () => {
    for (const w of ['your own agents', 'same repository, base, app target and simulator runtime', 'open question'])
      expect(JOIN_TOOL_TEXT).toContain(w)
    for (const w of [
      'exact commit', 'never main', 'builds once', 'conflicts out for its own test', 'even after a failure',
      'unrun is blocked', 'alone and not on the base', "end: 'reported'", 'back in their old order', "end: 'failed'", 'no permission to merge, push or release'
    ])
      expect(JOINED_RUN_STEPS).toContain(w)
  })
})
