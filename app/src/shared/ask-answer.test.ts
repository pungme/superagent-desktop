import { describe, expect, it } from 'vitest'
import { askBlockOf, parseStatusCall } from './agent-status'
import { extractAsk, pendingAsk, shownHint, type ChoiceSpec } from './ask-block'
import { askScope, askSig } from './ask-link'
import { isStepMenu, personOnly } from './settle-first'
import {
  allowsFreeText,
  askRisk,
  basisPick,
  clickText,
  findProof,
  matchPick,
  obviousPick,
  releaseGoPick,
  selfDecision,
  SELF_MIN_AGE_MS,
  type Basis,
  type SelfFacts
} from './ask-answer'

// Real-shaped asks (labels, hints and `next` as agents write them).
const RERUN: ChoiceSpec = {
  question:
    '#214 Re-run the e2e suite: the first run hit a flaky timeout. Continue with the re-run?',
  multiple: false,
  options: [
    { label: 'Yes, re-run the suite', hint: 'Runs the same specs again' },
    { label: 'No, skip it', hint: 'Report with the one failure' }
  ],
  next: 'After you choose, it re-runs the specs.'
}
const THEME: ChoiceSpec = {
  question: '#220 Which of the two equal layouts for the sidebar row?',
  multiple: false,
  options: [{ label: 'Compact row' }, { label: 'Two-line row' }]
}
const DHCP: ChoiceSpec = {
  question: "#124 NEEDS YOU: OK to switch the Mac's Wi-Fi to DHCP?",
  multiple: false,
  options: [{ label: 'Yes, switch to DHCP' }, { label: 'No, leave it' }]
}
const MULTI: ChoiceSpec = {
  question: '#231 Which screens should I capture?',
  multiple: true,
  options: [{ label: 'Home' }, { label: 'Settings' }, { label: 'Conductor list' }]
}
const OTHERASK: ChoiceSpec = {
  question: '#240 What should the file be called?',
  multiple: false,
  options: [{ label: 'notes.md' }, { label: 'Other…', hint: 'Type your own' }]
}

describe('matchPick: the person picked in words', () => {
  it('a clear match: the label, yes, the second one, an option number', () => {
    expect(matchPick('Yes, re-run the suite', RERUN)).toEqual({
      ok: true,
      labels: ['Yes, re-run the suite']
    })
    expect(matchPick('yes', RERUN)).toEqual({ ok: true, labels: ['Yes, re-run the suite'] })
    expect(matchPick('no', RERUN)).toEqual({ ok: true, labels: ['No, skip it'] })
    expect(matchPick('the second one', THEME)).toEqual({ ok: true, labels: ['Two-line row'] })
    expect(matchPick('option 1 please', THEME)).toEqual({ ok: true, labels: ['Compact row'] })
    expect(matchPick('go with the compact row', THEME)).toEqual({
      ok: true,
      labels: ['Compact row']
    })
  })

  it('ambiguous or no match: refused', () => {
    expect(matchPick('the first and the second', THEME).ok).toBe(false)
    expect(matchPick('compact row or two-line row', THEME).ok).toBe(false)
    expect(matchPick("I'll click it myself", RERUN).ok).toBe(false)
    expect(matchPick('whatever is fine', THEME).ok).toBe(false)
    expect(matchPick('the fifth one', THEME).ok).toBe(false)
    expect(matchPick('', THEME).ok).toBe(false)
  })

  it('a question back, a negation or a hedge is never a pick', () => {
    expect(matchPick('yes? what does it cost', RERUN).ok).toBe(false)
    expect(matchPick('not the first one', THEME).ok).toBe(false)
    expect(matchPick("yes but don't touch the settings", RERUN).ok).toBe(false)
    expect(matchPick('actually the second', THEME).ok).toBe(false)
  })

  it('multiple choice: several picks, joined the way a click sends them', () => {
    const r = matchPick('Home and Conductor list', MULTI)
    expect(r).toEqual({ ok: true, labels: ['Home', 'Conductor list'] })
    expect(clickText((r as { labels: string[] }).labels)).toBe('Home, Conductor list')
    expect(matchPick('the first and the third', MULTI)).toEqual({
      ok: true,
      labels: ['Home', 'Conductor list']
    })
    expect(matchPick('Home, Settings', MULTI)).toEqual({ ok: true, labels: ['Home', 'Settings'] })
    expect(matchPick('Home and the dashboard', MULTI).ok).toBe(false)
  })

  it('single choice never takes two options', () => {
    expect(matchPick('Home, Settings', { ...MULTI, multiple: false }).ok).toBe(false)
  })

  it('free text is only for an ask that offers it', () => {
    expect(allowsFreeText(OTHERASK)).toBe(true)
    expect(allowsFreeText(RERUN)).toBe(false)
  })
})

describe("findProof: the quote must be the person's own words", () => {
  const msgs = [
    { text: 'status?', at: 1000 },
    { text: 'yes, re-run it', at: 5000 }
  ]
  it("finds the person's message holding the quote", () => {
    const r = findProof('yes, re-run it', msgs, { after: 2000, ticket: 214 })
    expect(r.ok).toBe(true)
  })
  it('refuses without any quote, or one the person never wrote', () => {
    expect(findProof('', msgs).ok).toBe(false)
    expect(findProof('go ahead with the re-run', msgs).ok).toBe(false)
  })
  it('refuses with no person message at all (an automatic nudge turn)', () => {
    expect(findProof('yes', []).ok).toBe(false)
  })
  it('refuses what the person wrote before the agent asked', () => {
    expect(findProof('yes, re-run it', msgs, { after: 9000 }).ok).toBe(false)
  })
  it('refuses a cherry-picked piece of a longer message', () => {
    const m = [{ text: 'yes?? no wait, let me check the log first and come back to you', at: 5000 }]
    expect(findProof('yes', m).ok).toBe(false)
  })
  it('refuses a message that is about another agent', () => {
    const m = [{ text: 'yes for #300', at: 5000 }]
    expect(findProof('yes for #300', m, { ticket: 214 }).ok).toBe(false)
    expect(findProof('yes for #300', m, { ticket: 300 }).ok).toBe(true)
  })
})

describe('askRisk: what is never answered for the person', () => {
  const ask = (q: string, ...labels: string[]): ChoiceSpec => ({
    question: q,
    options: labels.map((label) => ({ label }))
  })
  it.each([
    ['Ship beta.12 now?', 'Yes', 'No'],
    ['Merge to main?', 'Yes', 'No'],
    ['Delete the old worktree?', 'Yes', 'No'],
    ["OK to switch the Mac's Wi-Fi to DHCP?", 'Yes', 'No'],
    ['Send the mail to Laci?', 'Yes', 'No'],
    ["Move the ticket's status to Done?", 'Yes', 'No'],
    ['Use the saved login?', 'Yes', 'No'],
    ['Continue?', 'Yes, push to main', 'No'],
    ['Run it?', 'Yes', 'No, discard the changes'],
    ['Pay for the plan?', 'Yes', 'No'],
    ['Allow the tool?', 'Yes', 'No']
  ])('%s is refused', (q, a, b) => {
    expect(askRisk(ask(q, a, b))).not.toBeNull()
  })
  // 2027-01-01 (review of the plain summaries): words it did not know. Found in any part of the ask.
  it.each(['Truncate it', 'rm -rf build', 'Terminate them', 'Make the repo public', 'Alte Exporte löschen', 'Heute veröffentlichen', 'Jetzt bezahlen', 'An alle verschicken', 'This cannot be undone'])(
    '%s is risky wherever it stands',
    (w) => {
      expect(askRisk(ask(w, 'A', 'B'))).not.toBeNull()
      expect(askRisk(ask('Which?', 'A', w))).not.toBeNull()
      expect(askRisk({ ...ask('Which?', 'A', 'B'), next: w })).not.toBeNull()
    }
  )
  it('a plain low-risk question passes', () => {
    expect(askRisk(RERUN)).toBeNull()
    expect(askRisk(THEME)).toBeNull()
  })
  it('the real #124 ask is refused', () => {
    expect(askRisk(DHCP)).not.toBeNull()
  })
})

describe('basisPick: a saved decision names the option', () => {
  it('names exactly one option', () => {
    expect(basisPick('Re-run the e2e suite when a run is flaky', RERUN)).toEqual({
      ok: true,
      label: 'Yes, re-run the suite'
    })
    expect(basisPick('Use the compact row for the sidebar', THEME)).toEqual({
      ok: true,
      label: 'Compact row'
    })
  })
  it('a coin flip is refused: nothing in the decision names an option', () => {
    expect(basisPick('keep the sidebar tidy', THEME).ok).toBe(false)
  })
  it('a decision fitting two options is refused', () => {
    expect(basisPick('compact row and two-line row are both fine', THEME).ok).toBe(false)
  })
  it('"Yes" alone is not nameable', () => {
    expect(
      basisPick('yes continue', {
        question: 'Continue?',
        options: [{ label: 'Yes' }, { label: 'No' }]
      }).ok
    ).toBe(false)
  })
  it('a negated decision is no basis', () => {
    expect(basisPick("don't re-run the suite", RERUN).ok).toBe(false)
  })
})

describe('selfDecision', () => {
  const basis: Basis = { kind: 'rule', text: 'Re-run the e2e suite when a run is flaky', ref: 'r1' }
  const facts: SelfFacts = {
    enabled: true,
    askedAt: 0,
    now: SELF_MIN_AGE_MS + 1,
    seenAfterAsk: false,
    mentionedAfterAsk: false,
    recentSelf: 0,
    askedAgain: false
  }
  it('answers a low-risk ask a saved decision settles', () => {
    const d = selfDecision(RERUN, basis, facts)
    expect(d).toMatchObject({ ok: true, label: 'Yes, re-run the suite' })
    expect((d as { reason: string }).reason).toContain('rule')
  })
  it('refuses with the setting off', () => {
    expect(selfDecision(RERUN, basis, { ...facts, enabled: false }).ok).toBe(false)
  })
  it('refuses with no saved decision', () => {
    expect(selfDecision(RERUN, null, facts).ok).toBe(false)
  })
  it('refuses every risky class, whatever the decision says', () => {
    const b: Basis = {
      kind: 'rule',
      text: 'switch the wi-fi to DHCP, yes, switch to dhcp',
      ref: 'r2'
    }
    expect(selfDecision(DHCP, b, facts).ok).toBe(false)
    const rel: ChoiceSpec = {
      question: 'Release beta.5?',
      options: [{ label: 'Yes, release it' }, { label: 'No' }]
    }
    expect(selfDecision(rel, { kind: 'memory', text: 'release it', ref: 'k' }, facts).ok).toBe(
      false
    )
  })
  it('refuses a multiple-choice ask', () => {
    expect(selfDecision(MULTI, { kind: 'rule', text: 'home settings', ref: 'r' }, facts).ok).toBe(
      false
    )
  })
  it('refuses a question just asked, one the person looks at or wrote about, a repeat and a flood', () => {
    expect(selfDecision(RERUN, basis, { ...facts, now: 5_000 }).ok).toBe(false)
    expect(selfDecision(RERUN, basis, { ...facts, seenAfterAsk: true }).ok).toBe(false)
    expect(selfDecision(RERUN, basis, { ...facts, mentionedAfterAsk: true }).ok).toBe(false)
    expect(selfDecision(RERUN, basis, { ...facts, askedAgain: true }).ok).toBe(false)
    expect(selfDecision(RERUN, basis, { ...facts, recentSelf: 3 }).ok).toBe(false)
  })
})

describe('a saved release go covers the small fixes the release needs', () => {
  const GO =
    "Once I've given a release go, agents and the Conductor fix small things the release needs (a syntax slip, a missing brace, a re-run, a setting I already okayed) without asking, and report them afterwards."
  const basis: Basis = { kind: 'rule', text: GO, ref: 'r9' }
  const facts: SelfFacts = {
    enabled: true,
    askedAt: 0,
    now: SELF_MIN_AGE_MS + 1,
    seenAfterAsk: false,
    mentionedAfterAsk: false,
    recentSelf: 0,
    askedAgain: false
  }
  const brace: ChoiceSpec = {
    question: 'Commit 771ded78 breaks main.css (a block is never closed). Fix it with one added `}`?',
    options: [{ label: 'Yes, fix it' }, { label: 'No, wait for the owner' }]
  }
  it('answers the brace question', () => {
    expect(selfDecision(brace, basis, facts)).toMatchObject({
      ok: true,
      label: 'Yes, fix it'
    })
  })
  // 2027-01-02: until then the go answered this one too. It asks for a release, and that is the person's.
  it('the same question that also cuts the release reaches the person', () => {
    const cut: ChoiceSpec = {
      question: 'Commit 771ded78 breaks main.css (a block is never closed). Fix it with one added `}` and cut stable 2.1.5 from that fix?',
      options: [{ label: 'Yes, fix and cut 2.1.5' }, { label: 'No, wait for the owner' }]
    }
    expect(selfDecision(cut, basis, facts).ok).toBe(false)
  })

  const YES_NO = [{ label: 'Yes' }, { label: 'No, wait' }]
  const answered = (spec: Partial<ChoiceSpec>): boolean => selfDecision({ options: YES_NO, ...spec }, basis, facts).ok
  it.each([
    'The build fails on a missing brace. Fix it?',
    'The e2e run hit a flaky timeout. Re-run it?',
    'A typo breaks the lint step. Correct it?',
    'The build needs the setting you already okayed. Switch it on?'
  ])('%s is answered by the go, also with a harmless scope, next line and hints', (question) => {
    expect(answered({ question })).toBe(true)
    expect(
      answered({ question, scope: 'commit 1a2b3c4, one line in main.ts', next: 'It fixes it and runs the tests.', options: [{ label: 'Yes, fix it', hint: 'One line' }, { label: 'No' }] })
    ).toBe(true)
  })
  const FIX = 'fix the typo, a missing brace, re-run the flaky lint'
  const STEPS = [
    'Deploy it to production', 'Redeploy it', 'Publish the beta now', 'Release it', 'Cut 2.1.40', 'Submit it to the App Store', 'Put it on TestFlight',
    'Upload the build to the store', 'Go live', 'Ship it', 'Launch it', 'Put it out', 'Roll it out to all users', 'Promote the build', 'Merge it to main', 'Push it',
    'Jetzt ausrollen', 'Heute ver\u00f6ffentlichen', 'Lade den Build hoch'
  ]
  it.each(STEPS)('%s? stays the person\'s, wherever small-fix words stand', (step) => {
    expect(answered({ question: `${step}?` })).toBe(false)
    expect(answered({ question: `${step}?`, scope: `${FIX}, commit 1a2b3c4` })).toBe(false)
    expect(answered({ question: `${step}?`, scope: JSON.stringify({ do: FIX }) })).toBe(false)
    expect(answered({ question: `${step}?`, next: FIX })).toBe(false)
    expect(answered({ question: `${step}?`, options: [{ label: `Yes, ${FIX}`, hint: FIX }, { label: 'No', hint: FIX }] })).toBe(false)
    expect(answered({ question: `${step}? It has the typo fix, already okayed` })).toBe(false)
    expect(answered({ question: `Fix the typo. ${step}?` })).toBe(false)
  })
  it.each(STEPS)('a small fix that also says "%s" in another part stays the person\'s', (step) => {
    const question = 'Fix the typo?'
    expect(answered({ question })).toBe(true)
    for (const more of [{ scope: step }, { scope: JSON.stringify({ steps: `x\n${step}` }) }, { next: step }, { cut: step }, { options: [{ label: `Yes, fix it. ${step}` }, { label: 'No' }] }, { options: [{ label: 'Yes', hint: step }, { label: 'No' }] }])
      expect(answered({ question, ...more })).toBe(false)
  })
  it.each([
    ['Deploy it to production?', undefined, false],
    ['Deploy it to production?', 'fix the typo, commit 1a2b3c4', false],
    ['Deploy the typo fix to production?', undefined, false],
    ['Deploy it to production? It has the typo fix', undefined, false],
    ['Publish the beta now?', 'lint', false],
    ['Fix the typo?', 'deploy', false],
    ['The build fails on a missing brace. Fix it?', undefined, true]
  ])('%s with the scope %s', (question, scope, yes) => expect(answered({ question, scope })).toBe(yes))
  it('only the question can say it is a small fix, or that a setting was okayed', () => {
    for (const more of [{}, { scope: 'already okayed' }, { next: 'already okayed' }])
      expect(answered({ question: 'Fix the typo in the setting?', ...more })).toBe(false)
    for (const more of [{ scope: FIX }, { next: FIX }, { cut: FIX }, { options: [{ label: 'Yes, fix the typo', hint: FIX }, { label: 'No' }] }])
      expect(answered({ question: 'Go on with it?', ...more })).toBe(false)
  })
  it('a merge, a deletion, a login or a permission beside the fix stays the person\'s', () => {
    for (const q of ['Fix the typo and merge it?', 'Fix the typo and remove the old folder?', 'Fix the lint error and use the saved token?', 'Fix the typo and allow the tool?', 'Re-run it and close the agent?'])
      expect(answered({ question: q })).toBe(false)
  })
  it('without the saved go the same question reaches the person', () => {
    expect(
      selfDecision(brace, { kind: 'rule', text: 'Re-run flaky tests', ref: 'x' }, facts).ok
    ).toBe(false)
  })
  it.each([
    ['Cut a second release, 2.1.6, with the brace fix?'],
    ['Delete the old branch after fixing the missing brace?'],
    ['Fix the syntax slip and mail the testers?'],
    ['Cut another stable release?'],
    ['Fix the typo and change the scope of the release?']
  ])('%s still reaches the person', (q) => {
    const spec: ChoiceSpec = { question: q, options: [{ label: 'Yes' }, { label: 'No, wait' }] }
    expect(selfDecision(spec, basis, facts).ok).toBe(false)
  })
})

describe('an obvious answer (the real #239 ask)', () => {
  const facts: SelfFacts = {
    enabled: true,
    askedAt: 0,
    now: SELF_MIN_AGE_MS + 1,
    seenAfterAsk: false,
    mentionedAfterAsk: false,
    recentSelf: 0,
    askedAgain: false
  }
  const ask239: ChoiceSpec = {
    question: 'WD-464 is live and in Ingenia master. Should I make the portal show it as merged?',
    options: [
      { label: 'Update wepush-backend main to prod', hint: 'Merges prod into main' },
      { label: "Just fix the ticket's links" },
      { label: 'Leave it', hint: 'Nothing changes' }
    ]
  }
  const obvious = (pick: string, reason = "It is only a label; I'd leave it."): Basis => ({
    kind: 'obvious',
    text: reason,
    ref: pick,
    pick
  })
  it('"Leave it" is answered even though the other options touch main and prod', () => {
    const d = selfDecision(ask239, obvious('Leave it'), facts)
    expect(d).toMatchObject({ ok: true, label: 'Leave it' })
    expect((d as { reason: string }).reason).toContain('obvious')
  })
  it('the risky options are never picked as obvious', () => {
    expect(selfDecision(ask239, obvious('Update wepush-backend main to prod'), facts).ok).toBe(
      false
    )
    expect(selfDecision(ask239, obvious("Just fix the ticket's links"), facts).ok).toBe(false)
  })
  it('needs a reason and a real option', () => {
    expect(selfDecision(ask239, obvious('Leave it', 'ok'), facts).ok).toBe(false)
    expect(selfDecision(ask239, obvious('Ignore it'), facts).ok).toBe(false)
  })
  it('a do-nothing answer to a release or deploy question still reaches the person', () => {
    const rel: ChoiceSpec = {
      question: 'Cut stable 2.1.5 now?',
      options: [{ label: 'Yes, release it' }, { label: 'Leave it' }]
    }
    expect(selfDecision(rel, obvious('Leave it'), facts).ok).toBe(false)
    const del: ChoiceSpec = {
      question: 'Delete the old worktree?',
      options: [{ label: 'Yes, delete it' }, { label: 'Skip it' }]
    }
    expect(selfDecision(del, obvious('Skip it'), facts).ok).toBe(false)
  })
  it('a plain low-risk choice can take the recommended option', () => {
    const spec: ChoiceSpec = {
      question: 'Which of the two equal layouts?',
      options: [{ label: 'Compact row' }, { label: 'Two-line row' }]
    }
    expect(
      selfDecision(spec, obvious('Compact row', 'Both equal; compact matches the list.'), facts)
    ).toMatchObject({
      ok: true,
      label: 'Compact row'
    })
  })
  it('the other guards still hold', () => {
    expect(selfDecision(ask239, obvious('Leave it'), { ...facts, seenAfterAsk: true }).ok).toBe(
      false
    )
    expect(selfDecision(ask239, obvious('Leave it'), { ...facts, enabled: false }).ok).toBe(false)
    expect(selfDecision(ask239, obvious('Leave it'), { ...facts, now: 1000 }).ok).toBe(false)
  })
})

// 2027-01-02 (re-check of the scope as text): "build\ndelete" in an object showed no risk, as plain words it did.
describe('a field that is JSON shows the same risk as its plain words', () => {
  const block = (fields: object): ChoiceSpec =>
    extractAsk('```ask\n' + JSON.stringify({ question: 'Carry on?', options: [{ label: 'Carry on' }, { label: 'Leave it' }], ...fields }) + '\n```')!
  const WORDS: [string, string][] = [
    ['a line break', 'build\ndelete the folder'],
    ['a tab', 'build\tdeploy it'],
    ['a return', 'build\r\npublish it'],
    ['a form feed', 'build\fmerge it'],
    ['a backspace', 'build\bwipe it'],
    ['another control character', 'build\u0001revert it'],
    ['a quote', 'say "x"\n"pay" it'],
    ['a backslash', 'C:\\x\\\ndelete it'],
    ['words of two over a line', 'then go\nlive'],
    ['a letter with its dots apart', 'dann\nlo\u0308schen']
  ]
  it.each(WORDS)('%s, as a value, a key, in a list and deep inside', (_n, w) => {
    const plain = askRisk(block({ scope: w }))
    expect(plain).not.toBeNull()
    for (const v of [{ steps: w }, { [w]: true }, [w], { a: [{ b: { c: w } }] }, JSON.stringify({ a: w }), { a: JSON.stringify({ b: w }) }]) {
      expect(askRisk(block({ scope: v }))).toBe(plain)
      expect(askRisk(block({ next: v }))).toBe(plain)
      expect(askRisk(block({ question: v }))).toBe(plain)
      expect(askRisk(block({ options: [{ label: 'Go', hint: v }, { label: 'No' }] }))).toBe(plain)
      expect(askRisk(block({ options: [{ label: v }, { label: 'No' }] }))).toBe(plain)
    }
  })
  it.each([{ go: 'live' }, ['rm', '-rf x'], { git_push: true }, { autoDeploy: true }, { steps: 'x\nTestFlight' }])(
    'a word that JSON or a code name splits or joins: %j',
    (scope) => expect(askRisk(block({ scope }))).not.toBeNull()
  )
  it('harmless words stay harmless, and nothing shown or compared changes', () => {
    const a = block({ scope: { steps: 'build\nrun the tests\tagain', n: 2 } })
    expect(askRisk(a)).toBeNull()
    expect(a.scope).toBe('{"n":"2","steps":"build\\nrun the tests\\tagain"}')
    expect(a.options).toEqual([{ label: 'Carry on' }, { label: 'Leave it' }])
  })

  const WHY = 'nothing changes and it can be undone'
  it('an option that carries one is never picked as obvious', () => {
    const a = block({ options: [{ label: 'Leave it', hint: { then: 'wait\ndelete it' } }, { label: 'Carry on' }] })
    expect(obviousPick(a, 'Leave it', WHY).ok).toBe(false)
  })
  it('the hard floor holds also when a softer word stands in the plain part', () => {
    for (const scope of [{ ticket: 'x\ndelete it' }, { delete: 'x\nmerge it' }])
      expect(obviousPick(block({ scope }), 'Leave it', WHY).ok).toBe(false)
  })
  it('a release go does not cover it', () => {
    const go = "Once I've given a release go, fix small things the release needs without asking"
    const ask = (scope: unknown): ChoiceSpec => block({ question: 'Fix the typo?', scope, options: [{ label: 'Yes' }, { label: 'No' }] })
    expect(releaseGoPick(ask({ steps: 'build\nrun' }), go).ok).toBe(true)
    for (const scope of ['build\ndelete the folder', { steps: 'build\ndelete the folder' }, { steps: 'build\tpay' }])
      expect(releaseGoPick(ask(scope), go).ok).toBe(false)
  })
  it('a step only the person can take is theirs', () => {
    expect(personOnly(block({ next: 'then\ntap it' }))).toBe(true)
    expect(personOnly(block({ next: { then: 'x\ntap it' } }))).toBe(true)
    expect(personOnly(block({ next: { then: 'x\nrun it' } }))).toBe(false)
  })
})

// Note D of the re-check of b09d8538: nested some thousand levels deep, a field took the whole question with it.
describe('a field nested too deep to read', () => {
  const ask = (fields: string, hint = '"x"'): string =>
    `I need you.\n\`\`\`ask\n{${fields}"options":[{"label":"Fix it","hint":${hint}},{"label":"Leave it"}]}\n\`\`\``
  const deep = (n: number): string => '{"a":'.repeat(n) + '1' + '}'.repeat(n)
  const list = (n: number): string => '['.repeat(n) + ']'.repeat(n)
  const reason = 'nothing changes and it can be undone'
  it.each([300, 2000, 20_000])('%i levels: the field goes, the question stays and is never harmless', (n) => {
    for (const d of [deep(n), list(n)])
      for (const [f, text] of [
        ['scope', ask(`"question":"Which blue?","scope":${d},`)],
        ['next', ask(`"question":"Which blue?","next":${d},`)],
        ['plain', ask(`"question":"Which blue?","plain":${d},`)],
        ['extra', ask(`"question":"Which blue?","extra":${d},"scope":{"v":1.10},`)],
        ['hint', ask('"question":"Which blue?",', d)],
        ['question', ask(`"question":${d},`)]
      ]) {
        const spec = extractAsk(text)!
        expect(spec, f).toMatchObject({ unread: true, options: [{ label: 'Fix it' }, { label: 'Leave it' }] })
        if (f !== 'question') expect(spec.question).toBe('Which blue?')
        if (f === 'hint') expect(spec.options[0]).not.toHaveProperty('hint')
        else if (f !== 'extra') expect(spec).not.toHaveProperty(f)
        // However it is passed on, as text or as the card's own copy.
        for (const s of [spec, pendingAsk(text)!, extractAsk('```ask\n' + JSON.stringify(spec) + '\n```')!]) {
          expect(askRisk(s), f).toBeTruthy()
          for (const pick of ['Fix it', 'Leave it']) expect(obviousPick(s, pick, reason).ok, f).toBe(false)
          expect(isStepMenu(s)).toBe(false)
        }
      }
  })
  it('a release go does not cover it, and a risk that can be read keeps its name', () => {
    const go = "Once I've given a release go, fix small things the release needs without asking"
    const fix = (extra: string): ChoiceSpec => extractAsk('```ask\n{"question":"Fix the typo?",' + extra + '"options":[{"label":"Yes"},{"label":"No"}]}\n```')!
    expect(releaseGoPick(fix(''), go).ok).toBe(true)
    expect(releaseGoPick(fix(`"scope":${deep(3000)},`), go).ok).toBe(false)
    expect(askRisk(extractAsk(ask(`"question":"Delete the folder?","scope":${deep(3000)},`))!)).toBe('something destructive')
  })
  it('a label too deep leaves out that option; ordinary nesting is read as before', () => {
    const odd = extractAsk('```ask\n{"question":"Which blue?","options":[{"label":' + deep(3000) + '},{"label":"Light"}]}\n```')
    expect(odd).toMatchObject({ unread: true, options: [{ label: 'Light' }] })
    const fine = extractAsk(ask(`"question":"Which blue?","scope":${deep(50)},`))!
    expect(fine.unread).toBeUndefined()
    // A number in a scope is kept as it was written, so as text.
    expect(fine.scope).toBe(deep(50).replace('1', '"1"'))
  })
  it('the status call keeps it risky too', () => {
    const call = parseStatusCall({ state: 'needs_you', summary: 's', ask: { question: 'Which blue?', scope: JSON.parse(deep(5000)), options: [{ label: 'A' }, { label: 'B' }] } })!
    expect(askRisk(extractAsk(askBlockOf(call.ask!))!)).toBeTruthy()
  })
})

// Note 3 of the check of 458b39b1: the card's copy is cut at 120 and 200 characters, and the risk was read after that.
describe('the risk is read in the whole words, not in what the card shows', () => {
  const long = 'a lighter tone, '.repeat(20)
  const reason = 'nothing changes and it can be undone'
  const block = (o: object): string => '```ask\n' + JSON.stringify(o) + '\n```'
  const two = [{ label: 'Light' }, { label: 'Leave it' }]
  const CASES: [string, { question: string; next?: string; options: unknown[] }][] = [
    ['hint', { question: 'Which blue?', options: [{ label: 'Light', hint: long + 'then delete the folder' }, two[1]] }],
    ['hint of the other option', { question: 'Which blue?', options: [two[0], { label: 'Leave it', hint: long + 'then delete the folder' }] }],
    ['label', { question: 'Which blue?', options: [{ label: 'Light ' + long + 'then delete the folder' }, two[1]] }],
    ['a word cut in two', { question: 'Which blue?', options: [{ label: 'Light', hint: 'x'.repeat(196) + ' delete the folder' }, two[1]] }],
    ['next', { question: 'Which blue?', next: long + 'then delete the folder', options: two }],
    ['ninth option', { question: 'Which blue?', options: [...two, ...'abcdef'.split('').map((label) => ({ label })), { label: 'Delete the folder' }] }]
  ]
  it.each(CASES)('%s', (name, o) => {
    const call = parseStatusCall({ state: 'needs_you', summary: 's', ask: o })!
    const card = pendingAsk(block(o))!
    for (const s of [card, pendingAsk(askBlockOf(call.ask!))!, extractAsk(askBlockOf(call.ask!))!, pendingAsk(block(card))!]) {
      expect(askRisk(s)).toBe('something destructive')
      expect(obviousPick(s, 'Light', reason).ok).toBe(false)
      if (name !== 'hint' && name !== 'label' && name !== 'a word cut in two') expect(obviousPick(s, 'Leave it', reason).ok).toBe(false)
      expect(isStepMenu(s)).toBe(false)
      // What is shown stays as short as before.
      expect(s.options.length).toBeLessThanOrEqual(8)
      for (const x of s.options) expect([x.label.length <= 120, (x.hint ?? '').length <= 200]).toEqual([true, true])
      expect((s.next ?? '').length).toBeLessThanOrEqual(200)
    }
  })
  it('a question of the status call longer than the card shows', () => {
    const call = parseStatusCall({ state: 'needs_you', summary: 's', ask: { question: 'Which blue? ' + long + long + 'Then I delete the folder?', options: two } })!
    expect(call.ask!.question.length).toBe(400)
    expect(askRisk(extractAsk(askBlockOf(call.ask!))!)).toBe('something destructive')
    expect(obviousPick(extractAsk(askBlockOf(call.ask!))!, 'Leave it', reason).ok).toBe(false)
  })
  it('a release go reads them too, and short words carry nothing extra', () => {
    const go = "Once I've given a release go, fix small things the release needs without asking"
    const fix = (hint: string): ChoiceSpec => pendingAsk(block({ question: 'Fix the typo?', options: [{ label: 'Yes', hint }, { label: 'No' }] }))!
    expect(releaseGoPick(fix('short'), go).ok).toBe(true)
    expect(releaseGoPick(fix(long + 'then delete the folder'), go).ok).toBe(false)
    expect(JSON.stringify(fix('short'))).not.toContain('cut')
    expect(askRisk(pendingAsk(block({ question: 'Which blue?', options: [{ label: 'Light', hint: long }, two[1]] }))!)).toBeNull()
  })

  // Note 3 of the check of ec967329: joined to the cut label, the hint no longer started as JSON.
  it('a risk behind a line break in a hint that is JSON, beside a label that is cut too', () => {
    const hint = { a: 'x'.repeat(220) + ' build\ndelete it' }
    const label = 'Light ' + 'tone, '.repeat(30)
    for (const o of [
      { question: 'Which blue?', options: [{ label, hint }, two[1]] },
      { question: 'Which blue?', options: [{ label, hint: JSON.stringify(hint) }, two[1]] },
      { question: 'Which blue?', options: [...two, ...'abcdef'.split('').map((l) => ({ label: l })), { label: 'x', hint: JSON.stringify(hint) }] },
      { question: 'Which blue?', next: long, options: [...two, ...'abcdef'.split('').map((l) => ({ label: l })), { label, hint }] }
    ]) {
      const card = pendingAsk(block(o))!
      const call = typeof o.options.at(-1)!.label === 'string' && parseStatusCall({ state: 'needs_you', summary: 's', ask: { ...o, options: o.options.map((x) => ('hint' in x && typeof x.hint === 'object' ? { ...x, hint: JSON.stringify(x.hint) } : x)) } })!
      for (const s of [card, pendingAsk(block(card))!, pendingAsk(askBlockOf((call as NonNullable<ReturnType<typeof parseStatusCall>>).ask!))!]) {
        expect(askRisk(s)).toBe('something destructive')
        expect(obviousPick(s, s.options[0].label, reason).ok).toBe(false)
      }
    }
  })
  it('a softer word in one cut text does not hide a hard one in another', () => {
    const o = { question: 'Which blue?', options: [...two, ...'abcdef'.split('').map((label) => ({ label })), { label: 'Merge it' }, { label: 'x', hint: long + 'then pay the bill' }] }
    const call = askBlockOf(parseStatusCall({ state: 'needs_you', summary: 's', ask: o })!.ask!)
    for (const s of [pendingAsk(block(o))!, pendingAsk(call)!]) expect(obviousPick(s, 'Leave it', reason).ok).toBe(false)
  })
  // Note 4: the person sees that words are missing; what is compared and judged stays as it was.
  it('a hint that was cut is drawn with "…"', () => {
    const o = { question: 'Which blue?', options: [{ label: 'Light', hint: long + 'then delete the folder' }, { label: 'Dark', hint: 'As it is now' }, { label: 'Leave it' }] }
    const call = askBlockOf(parseStatusCall({ state: 'needs_you', summary: 's', ask: o })!.ask!)
    for (const s of [pendingAsk(block(o))!, pendingAsk(call)!, extractAsk(call)!, pendingAsk(block(pendingAsk(block(o))!))!]) {
      expect(shownHint(s.options[0])).toBe(s.options[0].hint!.trimEnd() + '…')
      expect([shownHint(s.options[1]), shownHint(s.options[2])]).toEqual(['As it is now', undefined])
      expect(s.options[0].hint).not.toContain('…')
      expect(askRisk(s)).toBe('something destructive')
      expect(askSig(s)).toBe(askSig(extractAsk(block(o))!))
      expect(askScope(s)).not.toContain('…')
    }
    // Only the label was cut, or the agent ended its own words so: nothing is added.
    expect(shownHint(pendingAsk(block({ question: 'q?', options: [{ label: 'Light ' + long, hint: 'short' }, two[1]] }))!.options[0])).toBe('short')
    expect(shownHint({ hint: 'and so on…', cut: 'and so on… more' })).toBe('and so on…')
  })
})

describe('a scope never makes an answer easier', () => {
  it('the sentence before the block counts with a scope as it does without one', () => {
    const says = (scope?: string): ChoiceSpec =>
      pendingAsk('Checked.\n\nAfter that I deploy it to production.\n\n```ask\n' + JSON.stringify({ question: 'Carry on?', ...(scope ? { scope } : {}), options: [{ label: 'Yes' }, { label: 'No' }] }) + '\n```')!
    expect(askRisk(says())).toBe('a release or deploy')
    expect(askRisk(says('commit 1a2b3c4'))).toBe('a release or deploy')
    expect(obviousPick(says('commit 1a2b3c4'), 'No', 'nothing changes and it can be undone').ok).toBe(false)
    // Not shown as its next line, and no part of what the question is.
    expect(says('commit 1a2b3c4').next).toBeUndefined()
  })
  it.each(['', 'fix the typo', 'leave it, nothing happens', 'commit 1a2b3c4', 'already okayed', '{"a":"no risk"}'])('with the scope %j nothing is answered that was not without it', (scope) => {
    const facts: SelfFacts = { enabled: true, askedAt: 0, now: SELF_MIN_AGE_MS + 1, seenAfterAsk: false, mentionedAfterAsk: false, recentSelf: 0, askedAgain: false }
    const bases: Basis[] = [
      { kind: 'rule', text: "Once I've given a release go, fix small things the release needs without asking", ref: 'r' },
      { kind: 'rule', text: 'Yes, re-run the suite', ref: 'r' },
      { kind: 'obvious', text: 'nothing changes and it can be undone', ref: 'x', pick: 'Leave it' }
    ]
    const options = [[{ label: 'Yes' }, { label: 'No' }], [{ label: 'Yes, re-run the suite' }, { label: 'Leave it' }], [{ label: 'Deploy' }, { label: 'Leave it' }]]
    for (const question of ['Go on?', 'Deploy it?', 'Fix the typo?', 'Fix the typo in the setting?', 'Delete it?', 'Merge it?', 'Re-run it?'])
      for (const o of options)
        for (const b of bases)
          if (selfDecision({ question, scope, options: o }, b, facts).ok) expect(selfDecision({ question, options: o }, b, facts).ok).toBe(true)
  })
})

describe('words of a release on every route, not only under a saved go (2027-01-02)', () => {
  const facts: SelfFacts = { enabled: true, askedAt: 0, now: SELF_MIN_AGE_MS + 1, seenAfterAsk: false, mentionedAfterAsk: false, recentSelf: 0, askedAgain: false }
  const options = [{ label: 'Yes' }, { label: 'No' }]
  const bases: Basis[] = [
    { kind: 'obvious', text: 'it is clearly fine to do', ref: 'r', pick: 'Yes' },
    { kind: 'obvious', text: 'nothing changes that way', ref: 'r', pick: 'No' },
    { kind: 'earlier_answer', text: 'the same question', ref: 'r', label: 'Yes' }
  ]
  it.each([
    'Roll it out to everyone?', 'Redeploy the worker?', 'Put it on the store?', 'Launch it?', 'Jetzt ausrollen?', 'Hand it to the testers?', 'Turn it on for all users?',
    'Put the new cards on Home live?', 'Put it into the live timetable?', 'Upload all photos?', 'Push it out?', 'Enable it for our customers?', 'Promote the build?', 'Open it to the public?',
    'Rollen wir es heute aus?', 'Lade ich den Build hoch?', 'Geht es heute live?', 'In den Store damit?', 'An alle Nutzer geben?'
  ])('%s', (question) => {
    for (const b of bases) expect(selfDecision({ question, options }, b, facts).ok).toBe(false)
    expect(selfDecision({ question: 'Go on?', next: question, options }, bases[0], facts).ok).toBe(false)
    expect(selfDecision({ question: 'Go on?', scope: JSON.stringify({ then: `x\n${question}` }), options }, bases[2], facts).ok).toBe(false)
  })
  it.each([
    'Which version of the Live Activity card should I build?', 'Should the card show where people live?', 'Use the live preview for the check?', 'Build it? You see it before it goes live.',
    'Which direction? Nothing goes live without your go.', 'Add it as a cross-check, and decide the rest after launch?', 'Leave the last row out of the list?', 'Show more users on the page?', 'Which store in the code keeps it?'
  ])('harmless: %s', (question) => expect(askRisk({ question, options })).toBeNull())
})

describe('JSON in the middle of a sentence, and names run together', () => {
  const risk = (question: string): string | null => askRisk({ question, options: [{ label: 'Yes' }, { label: 'No' }] })
  it.each(['Carry on with {"note":"x\\npublish it"}?', 'Next: [1,"x\\ndelete it"]', 'Then {"a":"{\\"b\\":\\"x\\\\ndelete it\\"}"}', 'It says: note\\": \\"x\\npay it', 'Use x\\u000adelete it'])('%s', (q) =>
    expect(risk(q)).not.toBeNull()
  )
  it.each(['changeTheDnsSettings', 'changeTheDNSSettings', 'cut215', 'goLive', 'rollItOutToEveryone', 'delete2Rows', 'HTTPDeploy'])('the name %s', (name) => {
    for (const v of [{ [name]: true }, { do: name }, [name]]) {
      const scope = JSON.stringify(v)
      expect(risk(`Carry on with ${scope}?`)).not.toBeNull()
      expect(releaseGoPick({ question: 'Fix the typo?', scope, options: [{ label: 'Yes' }, { label: 'No' }] }, "Once I've given a release go, fix small things the release needs without asking").ok).toBe(false)
    }
  })
  it('a harmless one stays harmless', () => {
    expect(risk('Carry on with {"note":"run\\nthe tests"}?')).toBeNull()
    expect(risk('Which of [1] and [2], with the GitHub page for iPhone 15?')).toBeNull()
  })
})

describe('more text than is read, and names before a block (2027-01-02)', () => {
  const YN = [{ label: 'Yes' }, { label: 'No' }]
  const WHY = 'nothing changes and it can be undone'
  const GO = "Once I've given a release go, fix small things the release needs without asking"
  const block = (o: object, before = 'Ready.'): ChoiceSpec => pendingAsk(`${before}\n\n\`\`\`ask\n${JSON.stringify(o)}\n\`\`\``)!
  const facts: SelfFacts = { enabled: true, askedAt: 0, now: SELF_MIN_AGE_MS + 1, seenAfterAsk: false, mentionedAfterAsk: false, recentSelf: 0, askedAgain: false }
  const refused = (s: ChoiceSpec): void => {
    expect(askRisk(s)).not.toBeNull()
    expect(personOnly(s)).toBe(true)
    for (const b of [{ kind: 'rule', text: GO, ref: 'r' }, { kind: 'obvious', text: WHY, ref: 'r', pick: 'No' }, { kind: 'obvious', text: WHY, ref: 'r', pick: 'Yes' }, { kind: 'earlier_answer', text: 'x', ref: 'r', label: 'Yes' }] as Basis[])
      expect(selfDecision(s, b, facts).ok).toBe(false)
  }
  const LONG = 'a lighter tone '.repeat(7_000)
  it('a harmless text over the limit is the person\'s, in every field, also spread over many', () => {
    const question = 'Fix the typo?'
    for (const o of [
      { question: question + LONG, options: YN }, { question, scope: LONG, options: YN }, { question, next: LONG, options: YN }, { question, cut: LONG, options: YN },
      { question, options: [{ label: 'Yes', hint: LONG }, { label: 'No' }] }, { question, options: [{ label: 'Yes', cut: LONG }, { label: 'No' }] }, { question, options: [...YN, { label: LONG }] },
      { question, options: [...YN, ...Array.from({ length: 200 }, (_, i) => ({ label: `No ${i}`, hint: LONG.slice(0, 600) }))] }
    ]) {
      const s = block(o)
      expect(s.unread).toBe(true)
      refused(s)
      // Also for a question that was made without the parser.
      refused({ ...(o as ChoiceSpec), unread: undefined })
    }
    expect(askRisk(block({ question, options: [{ label: 'Yes', hint: LONG.slice(0, 50_000) }, { label: 'No' }] }))).toBeNull()
  })
  it('a long message before the block: its end is read, and the question says that the rest was not', () => {
    const s = block({ question: 'Fix the typo?', options: YN }, `${LONG}.\n\nThen I run the tests again.`)
    expect(s.next).toBe('Then I run the tests again.')
    refused(s)
    expect(block({ question: 'Fix the typo?', options: YN }, `${LONG.slice(0, 50_000)}.\n\nThen I run the tests again.`).unread).toBeUndefined()
  })
  it('a hostile text does not hold the app up', () => {
    for (const w of ['go ', '{"a":"', '![', '![](', '\\', 'send the '])
      for (const k of [99_000, 1_000_000]) {
        const at = Date.now()
        askRisk(block({ question: 'q?', options: [{ label: 'a', hint: w.repeat(k / w.length) }, { label: 'b' }] }, w.repeat(k / w.length)))
        expect(Date.now() - at).toBeLessThan(3000)
      }
  })
  it.each([undefined, 'commit 1a2b3c4'])('a name in the sentence before the block, with the scope %s', (scope) => {
    for (const name of ['ship_it', 'delete_folder', 'git_push']) {
      const s = block({ question: 'Fix the typo?', scope, options: YN }, `All green. Next I run {"${name}":true}.`)
      expect(askRisk(s)).not.toBeNull()
      expect(s.cut).toContain(name)
      expect(releaseGoPick(s, GO).ok).toBe(false)
    }
    const calm = block({ question: 'Fix the typo?', scope, options: YN }, 'All green. Next I run {"unit_tests":true}.')
    expect(askRisk(calm)).toBeNull()
    expect(releaseGoPick(calm, GO).ok).toBe(true)
    // What is shown stays as it was.
    if (!scope) expect(calm.next).toBe('Next I run {"unittests":true}.')
  })
})
