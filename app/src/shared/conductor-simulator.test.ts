import { describe, expect, it } from 'vitest'
import { conductorPrompt } from './conductor'
import { simulatorPlanLines, SIMULATOR_TESTING_RULE } from './conductor-simulator'
import { handOff, holdLines, type SimHold } from './sim-handoff'

const device = (waiting: string[], extra: Partial<SimHold> = {}): SimHold => ({
  device: 'iPhone 17',
  holder: '#1 Checkout',
  kind: 'testing',
  booted: true,
  waiting,
  ...extra
})

describe('Conductor simulator planning from the real queue', () => {
  it('does not throttle an empty line, one waiter, or one waiter on each of two devices', () => {
    expect(simulatorPlanLines([])).toEqual([])
    expect(
      simulatorPlanLines([device([]), device(['#2']), device(['#3'], { device: 'iPad Pro' })])
    ).toEqual([])
    expect(simulatorPlanLines([device(['#2', '#2'])])).toEqual([])
  })

  it('offers batching at two waiters, names the next agent, and exempts non-simulator work', () => {
    const holds = [device(['#2 Search', '#3 Profile'])]
    const lines = [...holdLines(holds), ...simulatorPlanLines(holds)].join('\n')
    expect(lines).toContain('held by #1 Checkout (running a test)')
    expect(lines).toContain('next: #2 Search')
    expect(lines).toContain('2 waiting; next is #2 Search')
    expect(lines).toContain('a queue entry is not proof that code is finished')
    expect(lines).toContain('Never hold work without a simulator')
    expect(lines).toContain('Resume normal starts when fewer than two wait')
    // The policy does not mutate or reorder the queue to create its batch.
    expect(holds[0].waiting).toEqual(['#2 Search', '#3 Profile'])
  })

  it('ends the extra scheduling advice when the line drains, even if its holder still runs', () => {
    expect(simulatorPlanLines([device(['#2', '#3'])])).toHaveLength(1)
    expect(simulatorPlanLines([device(['#3'])])).toEqual([])
    expect(simulatorPlanLines([device([])])).toEqual([])
  })

  it('keeps devices separate and preserves order with 17 waiting agents', () => {
    const waiting = Array.from({ length: 17 }, (_, n) => `#${n + 2} Feature ${n}`)
    const lines = simulatorPlanLines([device(waiting), device(['#30'], { device: 'iPad Pro' })])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('17 waiting; next is #2 Feature 0')
    expect(holdLines([device(waiting)])[0]).toContain('next: #2 Feature 0')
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
  it('ships in the actual prompt, not just a local note', () => {
    expect(conductorPrompt('auto')).toContain(SIMULATOR_TESTING_RULE)
    expect(conductorPrompt('confirm')).toContain(SIMULATOR_TESTING_RULE)
  })

  it('requires one compatible joined run, an auditable manifest, isolation and cleanup', () => {
    for (const required of [
      'one joined build and one test run',
      'same repository, base, app target and simulator runtime',
      'exact commit(s)',
      'named acceptance checks',
      'wait for acknowledgement',
      'temporary local branch or folder, never main',
      "abort that feature's join",
      'standalone test',
      'Build the compatible joined head once',
      'pass/fail/blocked',
      'reproduce on the unchanged base',
      'interaction between features',
      'A changed commit invalidates',
      'including failed runs',
      'never push iOS main',
      'All approval, review and release gates still apply'
    ])
      expect(SIMULATOR_TESTING_RULE).toContain(required)
  })
})
