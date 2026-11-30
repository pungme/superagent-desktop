import { describe, it, expect } from 'vitest'
import { buildManifest, type ConductorSession } from './conductor'
import { clipTail, extractAsk, forConductor, pendingAsk, withoutAsk } from './ask-block'

// The block exactly as it appeared in the agent pane (one line, as models write it).
const ASK =
  '```ask\n{"question": "Go ahead with the fix?", "multiple": false, "options": [{"label": "Fix on dev, then Ingenia test", "hint": "Patch the 7 places, prove on Hetzner dev, then tag for Ingenia test; prod waits for your go"}, {"label": "Only Hetzner dev for now"}, {"label": "Ask Zoltan for a nightly restart meanwhile", "hint": "I\'d write the short message"}]}\n```'

// A real-sized reply: well over the old 900-char cut, with the question at the very end.
const PROSE = Array.from(
  { length: 40 },
  (_, i) => `- Finding ${i}: the debug FIFO thread re-checks every entry each second.`
).join('\n')
const LONG = `${PROSE}\n\nNext step I'd suggest: put the fix on Hetzner dev.\n\n${ASK}`

describe('extractAsk', () => {
  it('finds the block at the end of a long message', () => {
    expect(LONG.length).toBeGreaterThan(2500)
    const a = extractAsk(LONG)!
    expect(a.question).toBe('Go ahead with the fix?')
    expect(a.multiple).toBe(false)
    expect(a.options.map((o) => o.label)).toEqual([
      'Fix on dev, then Ingenia test',
      'Only Hetzner dev for now',
      'Ask Zoltan for a nightly restart meanwhile'
    ])
    expect(a.options[2].hint).toBe("I'd write the short message")
  })
  it('takes the last block, repairs a block that lost its closers, and ignores prose', () => {
    expect(extractAsk('no question here')).toBeNull()
    const cut = '```ask\n{"question":"Q?","options":[{"label":"A"}\n```'
    expect(extractAsk(cut)?.options[0].label).toBe('A')
    const two = `${ASK}\nlater\n${cut}`
    expect(extractAsk(two)?.question).toBe('Q?')
  })
  it('withoutAsk leaves the prose', () => {
    expect(withoutAsk(LONG)).not.toContain('```ask')
    expect(withoutAsk(LONG).endsWith('Hetzner dev.')).toBe(true)
  })
})

describe('what the Conductor reads', () => {
  it('keeps the tail, not the head, of long prose', () => {
    const t = clipTail(PROSE, 500)
    expect(t.length).toBeLessThanOrEqual(501)
    expect(t.startsWith('…')).toBe(true)
    expect(t.endsWith('each second.')).toBe(true)
    expect(clipTail('short', 500)).toBe('short')
  })
  it('passes the ask structured and whole even when the prose is cut', () => {
    const out = forConductor(LONG, 600)
    expect(out).toContain('ASK BLOCK')
    expect(out).toContain('"question":"Go ahead with the fix?"')
    expect(out).toContain('Ask Zoltan for a nightly restart meanwhile')
    expect(out).toContain('Next step')
    expect(out).not.toContain('Finding 0:')
    expect(out).not.toContain('```')
  })
  it('a message with no ask is just its tail', () => {
    expect(forConductor(PROSE, 300)).toBe(clipTail(PROSE, 300))
  })
  it('pendingAsk is the compact form for cards and the phone', () => {
    expect(pendingAsk(LONG)).toEqual({
      question: 'Go ahead with the fix?',
      multiple: false,
      next: "Next step I'd suggest: put the fix on Hetzner dev.",
      options: [
        {
          label: 'Fix on dev, then Ingenia test',
          hint: 'Patch the 7 places, prove on Hetzner dev, then tag for Ingenia test; prod waits for your go'
        },
        { label: 'Only Hetzner dev for now' },
        { label: 'Ask Zoltan for a nightly restart meanwhile', hint: "I'd write the short message" }
      ]
    })
    expect(pendingAsk('done.')).toBeNull()
  })
  it("the state block carries an agent's pending question", () => {
    const s: ConductorSession = {
      chatId: 'c',
      title: 'monitoring',
      ticket: 111,
      summary: 'Found the cause.',
      status: 'idle',
      updatedAt: 0,
      ask: pendingAsk(LONG)!
    }
    const text = buildManifest({ project: 'P', routing: 'auto', sessions: [s], unlinked: [] })
    expect(text).toContain('ASKS THE PERSON')
    expect(text).toContain('Fix on dev, then Ingenia test')
  })
})

describe('what happens next, for the card and the phone', () => {
  it("takes the block's own next line", () => {
    const t =
      'Ready.\n\n```ask\n{"question":"Run the capture pass now?","next":"After you choose, it runs the capture pass on all 17 screens","options":[{"label":"Yes, run it"},{"label":"Later"}]}\n```'
    expect(pendingAsk(t)?.next).toBe('After you choose, it runs the capture pass on all 17 screens')
  })
  it('else the sentence right before the block', () => {
    expect(pendingAsk(LONG)?.next).toBe("Next step I'd suggest: put the fix on Hetzner dev.")
  })
  it('never the question again, and nothing when there is no prose', () => {
    expect(pendingAsk(`Go ahead with the fix?\n\n${ASK}`)?.next).toBeUndefined()
    expect(pendingAsk(ASK)?.next).toBeUndefined()
  })
})
