import { describe, it, expect } from 'vitest'
import { openAskOf } from '../shared/awaits-person'
import { decideFold, mergeParts, stripInterjection, answersAsk, FOLD_MAX_MS, FOLD_WINDOW_MS, type FoldPart } from './fold-sends'

const idle = { standalone: false, turnRunning: false, held: false, heldForMs: 0 }

/** Replays a burst the way sendToAgent does, returning what the agent is handed. */
function replay(
  msgs: { at: number; part: FoldPart; standalone?: boolean; turnRunning?: boolean }[]
): FoldPart[] {
  const out: FoldPart[] = []
  let held: { parts: FoldPart[]; first: number; last: number } | null = null
  const flushIfDue = (now: number): void => {
    if (held && now - held.last >= FOLD_WINDOW_MS) {
      out.push(mergeParts(held.parts))
      held = null
    }
  }
  const flush = (): void => {
    if (held) out.push(mergeParts(held.parts))
    held = null
  }
  for (const m of msgs) {
    flushIfDue(m.at)
    const a = decideFold({
      standalone: !!m.standalone,
      turnRunning: !!m.turnRunning,
      held: !!held,
      heldForMs: held ? m.at - held.first : 0
    })
    if (a === 'write-now') {
      flush()
      out.push(m.part)
    } else if (a === 'flush-then-hold') {
      flush()
      held = { parts: [m.part], first: m.at, last: m.at }
    } else if (a === 'fold') {
      held!.parts.push(m.part)
      held!.last = m.at
    } else held = { parts: [m.part], first: m.at, last: m.at }
  }
  flush()
  return out
}
const p = (text: string, n = 0): FoldPart => ({
  text,
  images: Array.from({ length: n }, (_, i) => ({ mediaType: 'image/png', data: `d${text}${i}` })),
  paths: Array.from({ length: n }, (_, i) => `/tmp/${text}${i}.png`)
})

describe('decideFold', () => {
  it('holds the first message to an idle chat', () => {
    expect(decideFold(idle)).toBe('hold')
  })
  it('folds a second message into what is held', () => {
    expect(decideFold({ ...idle, held: true, heldForMs: 400 })).toBe('fold')
  })
  it('writes a message at once while a turn is running (today’s behaviour)', () => {
    expect(decideFold({ ...idle, turnRunning: true })).toBe('write-now')
  })
  it('never folds an answer to an ask, even into a held burst', () => {
    expect(decideFold({ ...idle, standalone: true, held: true })).toBe('write-now')
    expect(decideFold({ ...idle, standalone: true })).toBe('write-now')
  })
  it('caps a burst', () => {
    expect(decideFold({ ...idle, held: true, heldForMs: FOLD_MAX_MS })).toBe('flush-then-hold')
  })
})

describe('burst replay', () => {
  it('two quick messages become one turn, in order', () => {
    const out = replay([
      { at: 0, part: p('fix the header') },
      { at: 600, part: p('on mobile too') }
    ])
    expect(out).toHaveLength(1)
    expect(out[0].text).toBe('fix the header\n\non mobile too')
  })
  it('two messages far apart stay two turns', () => {
    const out = replay([
      { at: 0, part: p('a') },
      { at: FOLD_WINDOW_MS + 1, part: p('b') }
    ])
    expect(out.map((o) => o.text)).toEqual(['a', 'b'])
  })
  it('three in a burst are one turn, each join restarting the window', () => {
    const out = replay([
      { at: 0, part: p('one') },
      { at: 800, part: p('two') },
      { at: 1600, part: p('three') }
    ])
    expect(out.map((o) => o.text)).toEqual(['one\n\ntwo\n\nthree'])
  })
  it('a message mid-turn is written alone, after nothing held', () => {
    const out = replay([
      { at: 0, part: p('go'), turnRunning: true },
      { at: 300, part: p('and also this'), turnRunning: true }
    ])
    expect(out.map((o) => o.text)).toEqual(['go', 'and also this'])
  })
  it('an answer to an ask flushes the held message first, never reorders', () => {
    const out = replay([
      { at: 0, part: p('before') },
      { at: 200, part: p('Yes', 0), standalone: true }
    ])
    expect(out.map((o) => o.text)).toEqual(['before', 'Yes'])
  })
  it('an image plus text keeps the pictures and their paths with the merged turn', () => {
    const out = replay([
      { at: 0, part: p('', 1) },
      { at: 300, part: p('this is the bug') }
    ])
    expect(out).toHaveLength(1)
    expect(out[0].text).toBe('this is the bug')
    expect(out[0].images).toHaveLength(1)
    expect(out[0].paths).toHaveLength(1)
  })
  it('a long drip is cut at the cap, not held forever', () => {
    const msgs = Array.from({ length: 8 }, (_, i) => ({ at: i * 800, part: p(`m${i}`) }))
    const out = replay(msgs)
    expect(out.length).toBeGreaterThan(1)
    expect(out.map((o) => o.text).join('\n\n')).toBe(msgs.map((m) => m.part.text).join('\n\n'))
  })
})

describe('stripInterjection', () => {
  const note =
    '[The user sent this WHILE you are still working on the previous request. Treat it as a course-correction.]\n\n'
  it('takes the mid-turn note off a message that joins a burst', () => {
    expect(stripInterjection(note + 'on mobile too')).toBe('on mobile too')
  })
  it('leaves ordinary text alone', () => {
    expect(stripInterjection('[a note] hello')).toBe('[a note] hello')
    expect(stripInterjection('plain')).toBe('plain')
  })
})

describe('answersAsk: a phone’s tapped option arrives as plain text', () => {
  const reply =
    'Which build?\n\n```ask\n{"question":"Which build?","options":[{"label":"Beta"},{"label":"Stable, later"},{"label":"Skip"}]}\n```'
  const rows = [
    { kind: 'user', text: 'ship it' },
    { kind: 'assistant', text: reply }
  ]
  const spec = openAskOf(rows)
  it('reads the open ask from the chat tail', () => {
    expect(spec?.options.map((o) => o.label)).toEqual(['Beta', 'Stable, later', 'Skip'])
  })
  it('knows a tapped option, whatever its case or spacing', () => {
    expect(answersAsk(spec, 'Beta')).toBe(true)
    expect(answersAsk(spec, '  skip ')).toBe(true)
    expect(answersAsk(spec, 'Stable, later')).toBe(true)
  })
  it('knows several picks of a multi-choice', () => {
    expect(answersAsk(spec, 'Beta, Skip')).toBe(true)
    expect(answersAsk(spec, 'Beta · Skip')).toBe(true)
  })
  it('does not take typed text for a pick', () => {
    expect(answersAsk(spec, 'Beta please, and also fix the header')).toBe(false)
    expect(answersAsk(spec, 'Beta, Nope')).toBe(false)
    expect(answersAsk(spec, '')).toBe(false)
  })
  it('says no when nothing is open: no ask, or already answered', () => {
    expect(answersAsk(null, 'Beta')).toBe(false)
    expect(answersAsk(openAskOf([...rows, { kind: 'user', text: 'Beta' }]), 'Beta')).toBe(false)
  })
})

import { isFoldableNotice, windowsFor, NOTICE_WINDOW_MS, NOTICE_MAX_MS, FOLDED_NOTICES_NOTE } from './fold-sends'
describe('Superagent notices to the Conductor fold into one turn (2026-12-11, Windows work)', () => {
  // The real 15:04-15:14 events: three agents, five notices inside ten minutes, each answered alone.
  const stalled = '[Superagent] stalled: work went quiet with something unfinished.\n- #372 "Windows version of Superagent": silent for 20 min.'
  const finished = '[Superagent] Finished: #377 "Seamless Windows first run" done.'
  const watch = '[Superagent] Watch "#373 idle 2 min" fired: #373 has been idle for 2 min. You said: check the live page.'
  it('agent-event notices are foldable, other notices and the person are not', () => {
    for (const t of [stalled, finished, watch]) expect(isFoldableNotice(t)).toBe(true)
    expect(isFoldableNotice('what the fuck?')).toBe(false)
  })
  it('notices wait longer than the person\'s words, and a person joining shortens it', () => {
    expect(windowsFor(true)).toEqual({ windowMs: NOTICE_WINDOW_MS, maxMs: NOTICE_MAX_MS })
    expect(windowsFor(false).windowMs).toBeLessThan(NOTICE_WINDOW_MS)
  })
  it('three notices 2 s apart on an idle Main are held and folded, not three turns', () => {
    const w = windowsFor(true)
    const acts: string[] = []
    let first = 0
    ;[0, 2000, 4000].forEach((at, i) => {
      acts.push(
        decideFold({ standalone: false, turnRunning: false, held: i > 0, heldForMs: i > 0 ? at - first : 0, maxMs: w.maxMs })
      )
    })
    expect(acts).toEqual(['hold', 'fold', 'fold'])
    expect(FOLDED_NOTICES_NOTE).toMatch(/ONE reply/)
    expect(FOLDED_NOTICES_NOTE).toMatch(/\[quiet\]/)
  })
  it('the cap flushes a long run of notices', () => {
    expect(decideFold({ standalone: false, turnRunning: false, held: true, heldForMs: NOTICE_MAX_MS, maxMs: NOTICE_MAX_MS })).toBe('flush-then-hold')
  })
})
