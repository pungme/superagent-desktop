import { describe, expect, it } from 'vitest'
import { MAX_TRIES, finishAnswer, outputTail, turnClaimsDone } from './finish-check'

const line = (o: unknown): string => JSON.stringify(o)
const prompt = (text: string): string =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })
const say = (text: string): string =>
  line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const status = (state: string): string =>
  line({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 't1',
          name: 'mcp__cove-browser__agent_status',
          input: { state, summary: 'x' }
        }
      ]
    }
  })
const result = (): string =>
  line({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }
  })

describe('turnClaimsDone', () => {
  it('takes the agent_status call of the turn first', () => {
    expect(
      turnClaimsDone(
        [
          prompt('go'),
          say('Fixed it.'),
          status('done'),
          result(),
          say('Done: fixed.\n\nDONE')
        ].join('\n')
      )
    ).toBe(true)
    expect(
      turnClaimsDone(
        [prompt('go'), say('Which one?'), status('needs_you'), result(), say('ask')].join('\n')
      )
    ).toBe(false)
    expect(
      turnClaimsDone(
        [prompt('go'), status('ready_to_check'), result(), say('READY TO CHECK: device')].join('\n')
      )
    ).toBe(true)
    expect(
      turnClaimsDone([prompt('go'), status('waiting_on'), result(), say('DONE')].join('\n'))
    ).toBe(false)
  })
  it('reads the status line when there is no call', () => {
    expect(turnClaimsDone([prompt('go'), say('All checked.\n\nDONE')].join('\n'))).toBe(true)
    expect(turnClaimsDone([prompt('go'), say('Next I will run the tests.')].join('\n'))).toBe(false)
    expect(turnClaimsDone([prompt('go'), say('WAITING ON CI')].join('\n'))).toBe(false)
  })
  it('stops at the prompt that opened the turn', () => {
    // An earlier turn's DONE does not count for this one.
    expect(
      turnClaimsDone(
        [
          prompt('a'),
          status('done'),
          result(),
          say('DONE'),
          prompt('b'),
          say('Working on it')
        ].join('\n')
      )
    ).toBe(false)
  })
  it('survives junk and an empty transcript', () => {
    expect(turnClaimsDone('')).toBe(false)
    expect(turnClaimsDone('{"half' + '\n' + say('DONE'))).toBe(true)
  })
})

describe('finishAnswer', () => {
  const fail = {
    script: 'scripts/check.sh',
    ok: false,
    timedOut: false,
    output: 'ok 1\nFAIL test/a.test.ts > adds\nexit 1'
  }
  it('lets a stop that does not claim done go, whatever fails', () => {
    expect(
      finishAnswer({ claimsDone: false, judgedEdits: ['a.test.ts'], check: fail, tries: 0 }).code
    ).toBe(0)
  })
  it('lets a passing finish go and resets the count', () => {
    expect(
      finishAnswer({ claimsDone: true, judgedEdits: [], check: { ...fail, ok: true }, tries: 2 })
    ).toEqual({ code: 0, tries: 0 })
    expect(finishAnswer({ claimsDone: true, judgedEdits: [], check: null, tries: 0 }).code).toBe(0)
  })
  it('sends a failing check back with its output, 3 times, then lets it stop and says so', () => {
    let tries = 0
    const codes: number[] = []
    let last
    for (let k = 0; k < 4; k++) {
      last = finishAnswer({ claimsDone: true, judgedEdits: [], check: fail, tries })
      codes.push(last.code)
      if (k === 0) {
        expect(last.stderr).toContain('try 1 of 3')
        expect(last.stderr).toContain('FAIL test/a.test.ts > adds')
        expect(last.stderr).toContain('Do not edit scripts/check.sh')
      }
      if (k === 2) expect(last.stderr).toContain('This is the last try')
      tries = last.tries
    }
    expect(codes).toEqual([2, 2, 2, 0])
    expect(MAX_TRIES).toBe(3)
    expect(last!.notice).toMatch(/still failing after 3 tries/)
    expect(JSON.parse(last!.stdout!).systemMessage).toMatch(/not verified/)
    expect(last!.tries).toBe(0)
  })
  it('sends back an agent that changed a judged test, even with a passing check', () => {
    const a = finishAnswer({
      claimsDone: true,
      judgedEdits: ['e2e/acceptance.spec.ts'],
      check: { ...fail, ok: true },
      tries: 0
    })
    expect(a.code).toBe(2)
    expect(a.stderr).toContain('e2e/acceptance.spec.ts')
    expect(a.stderr).toContain('Put each of them back')
  })
  it('lets a check that timed out go, with a note', () => {
    const a = finishAnswer({
      claimsDone: true,
      judgedEdits: [],
      check: { ...fail, timedOut: true },
      tries: 0
    })
    expect(a.code).toBe(0)
    expect(a.notice).toMatch(/Move slow checks to CI/)
  })
  it('keeps the end of long output', () => {
    const long = Array.from({ length: 500 }, (_, k) => `line ${k}`).join('\n')
    const t = outputTail(long)
    expect(t.split('\n')).toHaveLength(80)
    expect(t.endsWith('line 499')).toBe(true)
    expect(outputTail('x'.repeat(20000)).length).toBe(8000)
  })
})
