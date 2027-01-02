import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import {
  guardBrief,
  mergeGoAt,
  mergeGoOf,
  personAsked,
  personMessages,
  personWordsOf,
  stateChangeIn,
  stateChangeMatch,
  type PersonMessage
} from './conductor-guard'

/**
 * Every brief the guard refused on 2026-11-30 (40 of them), trimmed to the sentence that tripped
 * it and scrubbed of paths and names, with the person's own words at the time.
 */
const REAL = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/guard-refusals-2026-11-30.json'), 'utf8')
) as { title: string; refusedAs: string; brief: string; personWords: string }[]

const isRelease = (t: string): boolean => /^Release beta\.\d+/.test(t)

describe('the send guard on the briefs it refused on 2026-11-30', () => {
  it('has all forty', () => expect(REAL).toHaveLength(40))

  it('sends every one of them with the words the person had written', () => {
    const refused = REAL.filter((c) => !guardBrief(c.brief, c.personWords).ok)
    expect(refused.map((c) => c.title)).toEqual([])
  })

  it('lets plain work through even when the person said nothing about releasing', () => {
    const refused = REAL.filter((c) => !isRelease(c.title) && stateChangeMatch(c.brief))
    // The one left reads like an instruction on its own ("…, then cut a release without anyone
    // looking"); it is a story about the past, and the person's words granted it that day anyway.
    expect(refused.map((c) => `${c.title}: ${stateChangeMatch(c.brief)?.phrase}`)).toEqual([
      "Conductor verifies agents' work: cut a release"
    ])
  })

  it("accepts the four layout briefs to #175 (the board item's case)", () => {
    const layout = REAL.filter((c) =>
      /^New (?:request|layout fix) in the area you know/.test(c.title)
    )
    expect(layout).toHaveLength(5)
    for (const c of layout) expect(guardBrief(c.brief, '').ok).toBe(true)
  })

  it('still stops a real release brief when the person did not ask for one, naming the phrase', () => {
    const releases = REAL.filter((c) => isRelease(c.title))
    const caught = releases.filter((c) => !guardBrief(c.brief, '').ok)
    // beta.83's excerpt says only "follow its release steps"; the other three name the act.
    expect(caught.map((c) => c.title)).toEqual([
      'Release beta.80',
      'Release beta.81 now',
      'Release beta.82'
    ])
    const r = guardBrief(releases[0].brief, '')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.match.phrase).toBe('Cut the Superagent desktop beta')
      expect(r.why).toContain(`"${r.match.phrase}"`)
    }
  })
})

describe('what counts as asking for a release', () => {
  const blocked = [
    ['Release beta.84.', 'Release beta.84'],
    ['Please release beta.84 now.', 'release beta.84'],
    ['Then cut a quick beta.', 'cut a quick beta'],
    ['Bump the version to 2.1.3-beta.84 and push.', 'Bump the version to 2.1.3-beta.84'],
    ['When the tests pass, deploy to prod.', 'deploy to prod'],
    ['Build and upload it to TestFlight.', 'upload it to TestFlight'],
    ['Then merge it into main.', 'merge it into main'],
    ['Move WD-231 to todo.', 'Move WD-231'],
    ['- publish the new release', 'publish the new release']
  ]
  it.each(blocked)('%s → "%s"', (text, phrase) => {
    const m = stateChangeMatch(text)
    expect(m?.phrase).toBe(phrase)
  })

  const fine = [
    'Fix the min widths. Push to main.',
    'Push to main, no release.',
    'Measure in the release build (swift build -c release).',
    'Free its simulators and release its build slots.',
    'On a release card, the +N tile after the release pictures is empty.',
    'Card text wraps one word per line ("Go: / release / to / prod").',
    'Before it offers the user a merge to main, run a review.',
    'Make it match only real intent: cut, tag or publish a release, or deploy.',
    'Show screenshots and ASK before deploying.',
    'Commit, no version bump.',
    "Do not change the ticket's status, tags or dates.",
    'Fix the header. Never deploy anything.',
    'Each status dot moves with its card.',
    'Get select, trim and delete under 8 ms.',
    'Remove its working folder and local branch after a grace period.'
  ]
  it.each(fine)('not a request: %s', (text) => expect(stateChangeMatch(text)).toBeNull())

  it('keeps the one-word answer for older callers', () => {
    expect(stateChangeIn('Move WD-231 to todo')).toBe('a ticket or board change')
    expect(stateChangeIn('Check what is built and report.')).toBeNull()
  })
})

describe("the person's words grant only what they asked for", () => {
  it('reads a go generously, and a no as no', () => {
    expect(
      personAsked('maybe can we cut a quick beta version please').has('a deploy or release')
    ).toBe(true)
    expect(personAsked('release what is done and close the agent').has('a deploy or release')).toBe(
      true
    )
    expect(personAsked('Ship now, fix after').has('a deploy or release')).toBe(true)
    expect(personAsked('no release please, just fix it').has('a deploy or release')).toBe(false)
    expect(personAsked("don't deploy yet").has('a deploy or release')).toBe(false)
  })
  it('a release the person asked for covers landing it on main, not a ticket change', () => {
    expect(guardBrief('Then merge it into main.', 'cut the beta please').ok).toBe(true)
    expect(guardBrief('Move WD-231 to todo.', 'cut the beta please').ok).toBe(false)
    expect(guardBrief('Release beta.84.', 'cut the beta please').ok).toBe(true)
    expect(guardBrief('Release beta.84.', 'the layout is broken').ok).toBe(false)
  })
})

/** The whole briefs (not committed: the person's real chats), when this Mac has them. */
const FULL = join(__dirname, '../../../.superagent/keep/conductor-smarter/guard-refusals-full.json')
describe.skipIf(!existsSync(FULL))('the whole real briefs (local only)', () => {
  it('sends all forty with the words the person had written', () => {
    const all = JSON.parse(readFileSync(FULL, 'utf8')) as {
      title: string
      brief: string
      personWords: string
    }[]
    const refused = all.filter((c) => !guardBrief(c.brief, c.personWords).ok)
    expect(refused.map((c) => `${c.title}: ${stateChangeMatch(c.brief)?.phrase}`)).toEqual([])
    const noWords = all.filter((c) => !isRelease(c.title) && stateChangeMatch(c.brief))
    expect(noWords.map((c) => `${c.title}: ${stateChangeMatch(c.brief)?.phrase}`)).toEqual([
      "Conductor verifies agents' work: cut a release"
    ])
  })
})

describe('a go given as an answer (2026-12-04: "Yes, build and submit 1.0.6" was refused four times)', () => {
  const brief = 'Release 1.0.6: build it and upload it to TestFlight, then submit it to the App Store.'
  const go = (events: Parameters<typeof personMessages>[0]) => {
    const c = personMessages(events)
    return guardBrief(brief, c.join('\n'), c)
  }

  it('a typed message', () => {
    expect(go([{ text: 'please build 1.0.6 and submit for review' }]).ok).toBe(true)
  })
  it('a tapped option label, with and without its hint', () => {
    expect(go([{ text: 'Yes, build and submit 1.0.6' }]).ok).toBe(true)
    expect(go([{ text: 'Build 1.0.6 and submit for review' }]).ok).toBe(true)
    expect(go([{ text: 'Yes, build and submit 1.0.6 — recommended, goes to App Store review' }]).ok).toBe(true)
  })
  it('a quoted reply, as the agent sees it and as it is stored', () => {
    const q = 'Ready to ship 1.0.6. Build it and submit it for review?'
    expect(
      go([{ text: `> Replying to your earlier message:\n> "${q}"\n\nYes, go ahead` }]).ok
    ).toBe(true)
    expect(go([{ text: 'Yes', replyTo: { role: 'assistant', text: q } }]).ok).toBe(true)
  })
  it('a bare yes without a question quoted is not a go', () => {
    expect(go([{ text: 'Yes' }]).ok).toBe(false)
    expect(go([{ text: 'Yes', replyTo: { role: 'assistant', text: 'Build 1.0.6 and submit.' } }]).ok).toBe(false)
  })
  it('the agent\'s own text and notices never count', () => {
    expect(personWordsOf({ text: 'Build and submit 1.0.6', source: 'superagent' })).toBeNull()
    expect(personWordsOf({ text: '[Conductor] Yes, build and submit 1.0.6' })).toBeNull()
    expect(go([{ text: '[Superagent] build and submit 1.0.6' }]).ok).toBe(false)
    // the quoted question alone is not the person speaking
    expect(
      go([{ text: '> Replying to your earlier message:\n> "Submit 1.0.6?"\n\nlet me think about it' }]).ok
    ).toBe(false)
  })
  it('a go for one release does not cover another', () => {
    const c = personMessages([{ text: 'Yes, build and submit 1.0.5' }])
    const r = guardBrief(brief, c.join('\n'), c)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.why).toContain('one release, not the next')
  })
  it('a refusal names the phrase, the messages compared and never asks to reword', () => {
    const r = guardBrief(brief, 'status?', ['status?'])
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.why).toContain(`"${r.match.phrase}"`)
      expect(r.why).toContain('1) "status?"')
      expect(r.why).toContain('do not ask them to rewrite')
      expect(r.why).toContain('offer the change as an ask option')
    }
  })
})


describe('a go covers the versions it names', () => {
  it.each(['Release 2.1.1 and release 2.1.2.', 'Release 2.1.1. Then release 2.1.2.', 'Release 2.1.1 and 2.1.2.'])('not one more: %s', (b) => {
    expect(guardBrief(b, 'Release 2.1.1.').ok).toBe(false)
  })
  it('a version only mentioned does not hold it up', () => {
    expect(guardBrief('Release 2.1.2. The one before, 2.1.1, failed in CI.', 'Release 2.1.2.').ok).toBe(true)
  })
})

describe('the go to merge one agent (mergeGoAt)', () => {
  const REF = '#102 WD-231'
  const at = (...texts: (string | Omit<PersonMessage, 'at'>)[]): number | null =>
    mergeGoAt(texts.map((t, i) => ({ ...(typeof t === 'string' ? { text: t } : t), at: i + 1 })), REF)
  it.each([
    'merge it', 'merge #102', 'Merge #102 into main', 'yes, merge WD-231', 'push #102 to main', 'can you merge it?', 'merge everything that is done',
    'merge #102, not #103', 'land it', 'release #102', 'Merge and close #102', "don't wait, merge it"
  ])('yes: %s', (t) => expect(at(t)).toBe(1))
  it.each([
    'close #102', 'merge #103', 'merge #1021', "don't merge #102", 'do not merge yet', 'merge #103, not #102', 'why did you merge it?', 'is #102 merged?',
    'look at the merge conflict in #102', 'after the merge, check #102', '#101 is merged, now look at #102', 'release a beta', 'ok', 'never push to main',
    '[Superagent] merge #102'
  ])('no: %s', (t) => expect(at(t)).toBeNull())
  it('a later no takes it back, a later yes gives it again', () => {
    expect(at('merge #102', "don't merge it")).toBeNull()
    expect(at('merge #102', "don't merge #103")).toBe(1)
    expect(at("don't merge it", 'ok merge it now')).toBe(2)
  })
  it('a pick belongs to the agent whose question it answered', () => {
    const pick = (agent: string): PersonMessage => ({ text: 'Merge into main', answers: { agent, question: 'Merge it?', binds: true } })
    expect(at(pick('#102'))).toBe(1)
    expect(at(pick('#720'))).toBeNull()
    expect(at({ text: 'merge it', answers: { agent: null, question: '', unclear: true } })).toBeNull()
    expect(at({ text: 'Yes', replyTo: { role: 'assistant', text: 'Merge #102 into main?' } })).toBe(1)
    expect(at({ text: 'Yes', replyTo: { role: 'assistant', text: 'Merge #103 into main?' } })).toBeNull()
  })
  it.each([
    'nobody should merge #102', 'cancel, merge #103 instead of #102', 'merge #103 after #102', '#102 is done, merge #103', 'merge them all except #102',
    'stop, wait', 'merge it, wait, no', 'hold on, merge it', "you can't merge #102", '#102 and #103 look good, merge it', 'wait for CI on #102'
  ])('no go for #102: %s', (t) => expect(at(t)).toBeNull())
  it.each(['stop asking, merge it', 'hold on, merge #102 now', 'merge #102 and wait with #103', 'cancel, merge #102 instead of #103', 'merge them all except #103'])(
    'a go for #102: %s',
    (t) => expect(at(t)).toBe(1)
  )
  it.each(['stop, wait', 'hold on', 'not yet', 'cancel', 'wait with #102', 'cancel that', 'never mind', 'no', 'stop merging', 'wait, the icon is off'])(
    'taken back by a later: %s',
    (t) => {
      expect(at('merge #102', t)).toBeNull()
      expect(at('merge it', t)).toBeNull()
    }
  )
  it.each(['stop asking', 'keep finishing it man stop asking', 'wait with #103', 'stop #103', "don't wait", 'the cancel button in settings is grey', 'did it stop?', 'thanks'])(
    'still stands after: %s',
    (t) => expect(at('merge #102', t)).toBe(1)
  )
  it('a "not yet" to the question of another agent is about that one', () => {
    const no = (agent: string): PersonMessage => ({ text: 'Not yet', answers: { agent, question: 'Merge it?', binds: true } })
    expect(at('merge #102', no('#103'))).toBe(1)
    expect(at('merge #102', no('#102'))).toBeNull()
  })
  it('words that name nobody: one merge, "both" two, "them all" each of them', () => {
    const go = (text: string, others: number, question?: string): unknown =>
      mergeGoOf([{ text, at: 5, ...(question ? { answers: { agent: null, question } } : {}) }], REF, 0, { at: 5, others })
    expect(go('merge it', 0)).toEqual({ at: 5, loose: true })
    expect(go('merge it', 1)).toBeNull()
    expect(go('merge both', 1)).toEqual({ at: 5, loose: true })
    expect(go('merge both', 2)).toBeNull()
    for (const t of ['merge them all', 'merge and release everything', 'merge everything that is done'])
      expect(go(t, 7)).toEqual({ at: 5, loose: false })
    expect(go('merge all of it', 1)).toBeNull()
    expect(go('merge it', 0, '#102 and #103 are ready.')).toBeNull()
    expect(go('merge them', 1, '#102 and #103 are ready.')).toEqual({ at: 5, loose: false })
    expect(go('merge them', 0, '#103 and #104 are ready.')).toBeNull()
    expect(go('merge it', 3, '#102 is ready.')).toEqual({ at: 5, loose: false })
    // An older one than the one that was spent is no second go.
    expect(mergeGoOf([{ text: 'merge it', at: 3 }], REF, 0, { at: 5, others: 1 })).toBeNull()
  })
  it('a typed yes is the go its question offered', () => {
    const yes = (question: string, agent: string | null = null): number | null =>
      at({ text: 'yes', answers: { agent, question, ...(agent ? { binds: true as const } : {}) } })
    expect(yes('Merge #102 into main (1 commit)?', '#102')).toBe(1)
    expect(yes('Merge #102 and #103 into main?')).toBe(1)
    expect(yes('Close #102?', '#102')).toBeNull()
    expect(yes('Merge #103 into main?', '#103')).toBeNull()
    expect(yes('Merge #102 now or after the beta?', '#102')).toBeNull()
  })
  // Review of a2a12741, finding 2: an order with a limit is no go, and takes an earlier one back.
  it.each([
    'ask me before you merge #102', 'show me #102 before you merge it', "I'll merge #102 myself", 'merge #102 when I say so', 'merge #102 tomorrow',
    'ask me before you merge it', 'tell me before merging #102', 'before you merge #102, show me', 'merge #102 later', 'merge it after I looked', 'merge #102 once I am back',
    'merge it if I say yes', 'let me merge #102', 'let me look at it first', 'not until I have seen it', 'check with me first', 'merge #102 once the tests pass',
    "merge it as soon as I'm back", 'once the tests pass', "as soon as I'm back", 'once the tests pass, merge #102', 'if the tests pass, merge it', 'merge #102, but only after the beta',
    'merge #102, but ask me first', 'merge #102 and ask me first', 'merge #102 once #101 is in', 'merge #102 after the beta', 'I would merge #102 tomorrow', 'I want to look at #102 before you merge it',
    'show me #102, then merge it', 'always ask me before a merge', 'maybe tomorrow', 'merge it on my word', 'I’ll merge #102 myself', 'don’t merge #102', 'can I look before you merge it?',
    'not today', 'merge it soon', 'ask first', 'this needs my ok first', 'need to check #102 first', 'give me a minute, then merge it', 'we should merge #102 next', 'nicht mergen',
    'merge #102 in an hour', 'tomorrow, merge #102', 'merge #102 and #103 tomorrow',
    'frag mich bevor du #102 mergst', 'zeig mir #102 bevor du es merged', 'merge #102 wenn ich es sage', 'merge #102 morgen', 'merge #102 später', 'merge #102 sobald ich zurück bin',
    'ich merge #102 selbst', 'merge #102 noch nicht', 'merge #102 nicht', 'lass mich erst schauen'
  ])('limited, so no go and an earlier one is off: %s', (t) => {
    expect(at(t)).toBeNull()
    expect(at('merge #102', t)).toBeNull()
    expect(at('merge it', t)).toBeNull()
    // The go was used by a merge: these words are no fresh one.
    expect(mergeGoAt([{ text: 'merge #102', at: 1 }, { text: t, at: 2 }], REF, 1)).toBeNull()
  })
  it.each([
    'merge it', 'merge #102 and close it', 'merge them all', 'yes, merge it', 'can you merge it?', 'could you merge #102 please?', 'merge it now', 'I want you to merge #102',
    'merge it and tell me when it is done', 'merge #102 and let me know if it fails', 'merge it, if it fails ping me', 'merge #102, once it is merged start #103', 'merge it as soon as possible',
    'merge it even if CI is red', 'merge #102 first', 'merge it after all', 'merge #102 once again', 'merge #102 before you merge #103', 'merge #102 before the beta', 'I looked at it. Merge it',
    'I tested it after the update, merge it', 'fix the typo and merge it', 'merge #102, and ask me before you merge #103', 'merge #102 nach main', 'ja, merge #102 bitte'
  ])('a plain order stays a go: %s', (t) => expect(at(t)).toBe(1))
  it.each([
    'ask me before you merge #103', 'show me #103 before you merge it', "I'll merge #103 myself", 'merge #103 tomorrow', 'tell me when you merge it', 'see you tomorrow',
    'show me the login page', 'why did you not ask me before you merged?', 'can I merge it?', 'after the update the sidebar looks wrong in dark mode'
  ])('says nothing against #102: %s', (t) => {
    expect(at(t)).toBeNull()
    expect(at('merge #102', t)).toBe(1)
  })
  it('a yes with a limit is no go; a plain yes still is', () => {
    const yes = (text: string, question = 'Merge #102 into main (1 commit, after the review)?'): number | null =>
      at({ text, answers: { agent: '#102', question, binds: true } })
    for (const t of ['yes', 'yes, do it', 'ok, and tell me when it is done']) expect(yes(t)).toBe(1)
    for (const t of ['yes, tomorrow', 'ok once the tests pass', 'yes, but ask me before', 'yes, after the beta', 'Merge after the beta']) expect(yes(t)).toBeNull()
    expect(yes('yes', 'Merge #102 after the beta?')).toBeNull()
  })
  it('is used up by the merge it was given for', () => {
    const said = [{ text: 'merge #102', at: 5 }]
    expect(mergeGoAt(said, REF, 5)).toBeNull()
    expect(mergeGoAt([...said, { text: 'merge #102 again', at: 9 }], REF, 5)).toBe(9)
  })
})
