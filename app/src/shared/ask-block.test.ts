import { describe, it, expect } from 'vitest'
import { buildManifest, type ConductorSession } from './conductor'
import { clipTail, extractAsk, forConductor, jsonWords, OPTION_FIELDS, pendingAsk, QUESTION_FIELDS, shownHint, TOO_LONG, withoutAsk, type ChoiceSpec } from './ask-block'
import { askKey, askRef, askSig, askThread, matchRelayed, withAskRef } from './ask-link'
import { askBlockOf, parseStatusCall, withStatus, type StatusAsk } from './agent-status'
import { askRisk, obviousPick, releaseGoPick } from './ask-answer'
import { personOnly } from './settle-first'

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

describe('a field that is no text is still drawn, compared and sent as text', () => {
  /** The block as the agent's message holds it, its fields written in raw JSON. */
  const raw = (fields: string, options = '[{"label":"Short"},{"label":"Tall"}]'): string =>
    'Ready.\n\n```ask\n{"question":"Which header?",' + (fields ? fields + ',' : '') + `"options":${options}}\n\`\`\``
  const scopeOf = (json: string): unknown => extractAsk(raw(`"scope":${json}`))?.scope
  const sig = (json: string): string => askSig(extractAsk(raw(`"scope":${json}`))!)

  it.each([
    ['words', '"commit 1a2b3c4, test site"', 'commit 1a2b3c4, test site'],
    ['an object', '{"commit":"1a2b3c4","target":"the test site"}', '{"commit":"1a2b3c4","target":"the test site"}'],
    ['its keys in another order', '{"target":"the test site","commit":"1a2b3c4"}', '{"commit":"1a2b3c4","target":"the test site"}'],
    ['a list', '["1a2b3c4","test"]', '["1a2b3c4","test"]'],
    ['a number', '41', '41'],
    ['zero', '0', '0'],
    ['a yes or no', 'false', 'false'],
    ['an empty object', '{}', '{}'],
    ['a key of the language itself', '{"__proto__":"x"}', '{"__proto__":"x"}'],
    ['nothing', 'null', undefined],
    ['empty words', '""', undefined]
  ])('a scope that is %s', (_n, json, text) => {
    expect(scopeOf(json)).toBe(text)
    expect(pendingAsk(raw(`"scope":${json}`))?.scope).toBe(text)
  })

  it.each([
    ['{"commit":"1a2b3c4"}', '{"commit":"1a2b3c5"}'],
    ['{"a":{"b":1}}', '{"a":{"b":2}}'],
    ['["a","b"]', '["b","a"]'],
    ['["a,b"]', '["a","b"]'],
    ['{"version":1.10}', '{"version":1.1}'],
    ['2.10', '2.1'],
    ['12345678901234567890', '12345678901234567891'],
    ['{"__proto__":"x"}', '{}'],
    ['{}', 'null']
  ])('%s and %s are two questions', (a, b) => expect(sig(a)).not.toBe(sig(b)))

  it('the same scope with its keys in another order, also inside it, is one question', () => {
    expect(sig('{"a":{"x":1,"y":[2]},"b":3}')).toBe(sig('{"b":3,"a":{"y":[2],"x":1}}'))
  })

  it('every other field is text or absent', () => {
    const a = extractAsk(
      '```ask\n{"question":{"en":"Which?"},"next":["build","test"],"scope":"s","options":["Short",{"label":7,"hint":{"why":"low"}},{"label":"Tall","hint":null},null,{},{"label":" "}]}\n```'
    )!
    expect(a).toEqual({
      question: '{"en":"Which?"}',
      next: '["build","test"]',
      scope: 's',
      options: [{ label: 'Short' }, { label: '7', hint: '{"why":"low"}' }, { label: 'Tall' }],
      // The two choices without a label are not shown, and the question says so.
      unread: true
    })
    expect(pendingAsk(raw('"next":{"do":"it"}'))?.next).toBe('{"do":"it"}')
  })
  it('a block none of whose options says anything is no question', () => {
    expect(extractAsk(raw('', '[null,{},{"hint":"x"}]'))).toBeNull()
  })

  it('a stored old question reads the same in every place, and its relayed copy still finds it', () => {
    const text = raw('"scope":{"target":"the test site","commit":"1a2b3c4"}')
    const [stored] = askThread([{ kind: 'assistant', text, at: 1000 }])
    expect(stored.closed).toBeUndefined()
    expect(stored.spec.scope).toBe('{"commit":"1a2b3c4","target":"the test site"}')
    expect(askKey('w', pendingAsk(text)!)).toBe(askKey('w', stored.spec))
    const copy = extractAsk(withAskRef(text, 224))!
    expect(copy).toMatchObject({ scope: stored.spec.scope, agent: 224, ask: askRef(224, stored.spec) })
    expect(matchRelayed(copy, [{ chatId: 'w', ticket: 224, title: 'Header', spec: stored.spec, at: 1000 }])?.chatId).toBe('w')
  })
  it('a status call keeps such a scope too', () => {
    const ask = { question: 'Which?', scope: { b: 1, a: 2 }, options: [{ label: 'A' }, { label: 'B' }] }
    expect(parseStatusCall({ state: 'needs_you', summary: 's', ask })?.ask?.scope).toBe('{"a":2,"b":1}')
  })
})

describe('jsonWords: the words in a field that is JSON', () => {
  it('reads escapes as what they stand for', () => {
    expect(jsonWords('{"a\\tb":"c\\u0041\\nd"}')).toContain('{"a\tb":"cA\nd"}')
    expect(jsonWords('["C:\\\\new"]')).toContain('["C:\\new"]')
    expect(jsonWords('{"git_push":"autoDeploy"}')).toContain('git push auto Deploy')
    expect(jsonWords('{"setDNSNow":"cut215"}')).toContain('set DNS Now cut 215')
    expect(jsonWords('Then {"a":"b\\nc"}')).toContain('Then a b c')
    expect(jsonWords('build\\ndelete')).toContain('build\ndelete')
  })
  it('leaves plain words alone, and ends on any text', () => {
    for (const t of [undefined, '', 'build, then delete', 'C:\\Users [x]', 'see {it}', '7']) expect(jsonWords(t)).toBe('')
    const at = Date.now()
    jsonWords('[' + '\\'.repeat(200_000) + '{"'.repeat(100_000))
    expect(Date.now() - at).toBeLessThan(2000)
  })
})

describe('fields nobody reads: their words reach the risk checks and nothing else', () => {
  type Raw = { options: unknown[] } & Record<string, unknown>
  const block = (ask: Raw): string => 'Here it is.\n\n```ask\n' + JSON.stringify(ask) + '\n```'
  const call = (ask: Raw): ChoiceSpec => parseStatusCall({ state: 'needs_you', summary: 's', ask })!.ask!
  // Each way a question reaches a check: as a block, with a scope, as a call, and both once more as they were kept.
  const routes: [string, (ask: Raw) => ChoiceSpec][] = [
    ['block', (a) => pendingAsk(block(a))!],
    ['block with a scope', (a) => pendingAsk(block({ scope: 'the header', ...a }))!],
    ['relayed block', (a) => pendingAsk(withAskRef(block(a), 224))!],
    ['status call', call],
    ['stored call', (a) => call(call(a) as unknown as Raw)],
    ['call as a block', (a) => pendingAsk(askBlockOf(call(a) as StatusAsk))!]
  ]
  const calm: Raw = { question: 'Fix the typo in the header?', options: [{ label: 'Yes', hint: 'Fast' }, { label: 'No' }] }
  const onYes = (more: object): Raw => ({ ...calm, options: [{ label: 'Yes', hint: 'Fast', ...more }, { label: 'No' }] })

  const RISKY: [string, Raw][] = [
    ['a description', onYes({ description: 'Deploys it' })],
    ['only its name', onYes({ autoDeploy: true })],
    ['only a name, with null', onYes({ 'deploys it': null })],
    ['only a name of the question, with null', { ...calm, 'deploys it': null }],
    ['the summary', { ...calm, plain: 'Deploys it to everyone' }],
    ['the end of a summary that is cut', { ...calm, plain: 'It is fine. '.repeat(50) + 'Then it deploys it.' }],
    ['a summary that is no text', { ...calm, plain: { en: 'Deploys it' } }],
    ['a list', onYes({ steps: ['build', { then: 'x\ndelete the folder' }] })],
    ['a field of the question', { ...calm, details: 'Puts it live for all users' }],
    ['a field of the question on a choice', onYes({ next: 'Merge it' })],
    ['a known field in a shape nobody reads', { ...calm, agent: 'deploys it', multiple: 'and merges it' }],
    ['a choice that is not shown', { ...calm, options: [...'abcdefgh'].map((label): unknown => ({ label })).concat({ label: 'i', why: 'Deploys it' }) }]
  ]
  for (const [route, read] of routes) {
    it.each(RISKY)(`${route}: %s is a risk`, (_name, ask) => {
      const spec = read(ask)
      expect(askRisk(spec)).toBeTruthy()
      expect(releaseGoPick(spec, 'Fix small things the release needs without asking').ok).toBe(false)
      expect(obviousPick(spec, 'Yes', 'It is the small fix that was asked for').ok).toBe(false)
    })

    it(`${route}: a harmless field changes nothing but \`cut\``, () => {
      expect(askRisk(read(calm))).toBeNull()
      const spec = read({
        ...onYes({ description: 'Fast and small', recommended: true, id: 'a', value: 1, icon: null }),
        id: 'q1',
        why: 'It reads better'
      })
      expect(askRisk(spec)).toBeNull()
      expect(personOnly(spec)).toBe(false)
      expect(spec.unread).toBeUndefined()
      expect(askSig(spec)).toBe(askSig(read(calm)))
      // Never drawn: no field of its own, and the hint does not look shortened.
      expect(Object.keys(spec.options[0]).sort()).toEqual(['cut', 'hint', 'label'])
      expect(shownHint(spec.options[0])).toBe('Fast')
      expect(spec).not.toHaveProperty('why')
    })

    it(`${route}: a summary can only add a risk, and changes nothing else`, () => {
      const plain = 'It changes one word.'
      const spec = read({ ...calm, plain })
      expect(spec).toEqual({ ...read(calm), plain })
      expect(askSig(spec)).toBe(askSig(read(calm)))
      expect(askRisk(spec)).toBeNull()
      const risky = { ...calm, question: 'Deploy it?' }
      expect(askRisk(read({ ...risky, plain }))).toBe(askRisk(read(risky)))
      expect(personOnly(read({ ...calm, plain: 'You click it on your phone.' }))).toBe(true)
      // Nor does a choice that does nothing settle it then.
      expect(obviousPick(read({ ...calm, plain: 'Deploys it to everyone' }), 'No', 'Nothing has to change here').ok).toBe(false)
      expect(read({ ...calm, plain: 'a '.repeat(TOO_LONG / 2 + 1) }).unread).toBe(true)
      expect(read({ ...calm, plain: 'a '.repeat(TOO_LONG / 4) }).unread).toBeUndefined()
    })

    it(`${route}: a known field with null is no words`, () => {
      const spec = read({ ...calm, multiple: null, plain: null, agent: null, ask: null, next: null, unread: null, cut: null })
      expect(spec.cut).toBeUndefined()
      expect(askRisk(spec)).toBeNull()
    })

    it(`${route}: too deep is unread, and the words count towards the limit`, () => {
      let deep: unknown = 'x'
      for (let i = 0; i < 300; i++) deep = [deep]
      for (const ask of [onYes({ deep }), { ...calm, deep }]) expect(read(ask).unread).toBe(true)
      const half = 'a '.repeat(TOO_LONG / 4)
      expect(read(onYes({ a: half })).unread).toBeUndefined()
      expect(read({ ...onYes({ a: half }), b: half }).unread).toBe(true)
    })
  }

  it('a summary put into the block of the reply brings what is not shown of it', () => {
    const c = parseStatusCall({ state: 'needs_you', summary: 's', ask: { ...calm, plain: 'It is fine. '.repeat(50) + 'Then it deploys it.' } })!
    expect(askRisk(pendingAsk(withStatus(block(calm), c))!)).toBeTruthy()
  })

  it('the fields the code writes itself are no words, however often a question is read', () => {
    const once = extractAsk(withAskRef(block({ ...calm, multiple: true, plain: 'It changes one word.', next: 'I fix it' }), 224))!
    expect(once.cut).toBeUndefined()
    for (const k of Object.keys(once)) expect(QUESTION_FIELDS).toHaveProperty(k)
    for (const k of Object.keys(once.options[0])) expect(OPTION_FIELDS).toHaveProperty(k)
    const odd = extractAsk(block({ ...onYes({ why: 'Short' }), agent: 'somebody', why: 'Better' }))!
    expect(extractAsk(block(odd as unknown as Raw))).toEqual(odd)
  })
})
