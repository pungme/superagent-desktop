import { rowsWithAnswers } from '../main/pending-person-messages'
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
    'merge it', 'merge #102', 'Merge #102 into main', 'yes, merge WD-231', 'push #102 to main', 'can you merge it?',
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
  it.each(['stop asking, merge it', 'merge #102 and wait with #103', 'merge #102 instead of #103', 'merge them all except #103'])(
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
  it.each(['stop asking', 'wait with #103', 'stop #103', "don't wait", 'thanks', 'ok', 'continue', 'close #102', 'merge #103', "don't merge #103", 'hold #103 and close #104', 'tell me when it is done', 'danke 👍'])(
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
    for (const t of ['merge them all', 'merge and release everything'])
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
    'merge it and tell me when it is done', 'merge #102 and let me know if it fails', 'merge it as soon as possible',
    'merge #102 first', 'merge #102 once again', 'I looked at it. Merge it',
    // The 25 of the re-check of 1a28050e (those not above).
    'Merge #102 please', 'ok merge #102', 'go ahead and merge #102', 'merge #102 right now', 'merge #102 now, thanks', 'please merge #102 into main', 'merge #102 and release it', 'land #102',
    'yes merge', 'merge #102, looks good', 'looks good to me, merge it', 'tests pass, merge it', 'merge #102. Then close it.', 'merge #102 and then start #103', 'merge #102 when you can',
    'bitte merge #102', 'merge #102 jetzt', 'ja merge it', 'merge them all now', 'I checked it, merge #102', 'squash and merge #102', 'merge #102 already', 'merge #102!!',
    'Merge and close the agent', "#102: merge it", '#102 is ready, merge it', "don't merge #103, merge #102", 'you can merge #102', 'Merge #102.\nThanks 👍', 'merge #102 and #103 into the main branch',
    'merge #102 and cut a beta', 'merge #102 und sag mir bescheid', 'passt, merge #102 und schließe es', 'merge #102\nhold #103', 'merge #102 nach main', 'ja, merge #102 bitte'
  ])('a plain order stays a go: %s', (t) => expect(at(t)).toBe(1))
  it.each([
    'ask me before you merge #103', 'show me #103 before you merge it', "I'll merge #103 myself", 'merge #103 tomorrow', 'tell me when you merge it', 'see you tomorrow',
    'show me the login page', 'why did you not ask me before you merged?', 'can I merge it?', 'after the update the sidebar looks wrong in dark mode'
  ])('no go, and not plain, so an earlier one has to be asked again: %s', (t) => {
    expect(at(t)).toBeNull()
    expect(at('merge #102', t)).toBeNull()
  })
  it('a yes with a limit is no go; a plain yes still is', () => {
    const yes = (text: string, question = 'Merge #102 into main (1 commit)?'): number | null =>
      at({ text, answers: { agent: '#102', question, binds: true } })
    for (const t of ['yes', 'yes, do it', 'ok, and tell me when it is done']) expect(yes(t)).toBe(1)
    for (const t of ['yes, tomorrow', 'ok once the tests pass', 'yes, but ask me before', 'yes, after the beta', 'Merge after the beta']) expect(yes(t)).toBeNull()
    expect(yes('yes', 'Merge #102 after the beta?')).toBeNull()
  })
  // 2027-01-02, re-check of 1a28050e: only a message that is a plain order from end to end is a go (`isPlainOrder`).
  it.each([
    'Merge #102. Only when I say so.', 'Merge #102. But only after the beta.', 'Ask me first. Then merge #102.', 'check with me first, then merge #102', 'merge #102? ask me', 'merge #102 is off',
    'Anna will merge #102', 'frag mich vorher, dann merge #102', 'merge #102 nur mit meinem OK', 'avoid merging #102', 'avoid merging it',
    'Merge #102.\nOnly when I say so.', 'Merge #102\n\nBut the beta goes out first', 'Merge #102. Thanks. Ah, Anna wants to see it.', 'Merge #102 now. Or rather Monday.', 'Merge #102! The beta has to be out though.',
    'I am still testing. Merge #102.', 'Wait for Anna\nMerge #102', 'merge #102?', 'merge it, ok?', 'merge #102...', 'merge #102 (after the beta)', 'merge #102 into the beta branch', 'merge main into #102',
    'merge #103 first, then merge #102', 'close #103, then merge #102', 'tell me when it is done, then merge #102', '"merge #102"', 'great merge of #102', '#102 is not ready', 'merge #102 and', 'mergé #102',
    "don't merge #103 and #102", 'hold #103 and #102', 'merge #103, not #102', 'merge #102 tell me when you are ready', 'merge #102 if possible', 'merge #102 ✋', 'merge #102 ❌', 'tell me then can I merge it?',
    'Merge #102. Aber nur wenn Anna ok sagt.', 'Merge #102.\nErst am Montag.', 'Zeig mir erst die Bilder. Dann merge #102.', 'Anna soll #102 mergen', 'merge #102 vielleicht', 'merge #102, oder?', 'bitte #102 nicht mergen',
    'merge #102, stop #103 first', 'close #102, merge them all', 'merge #103, #102 looks good', 'merge them all, keep #102', 'can you merge #102? no',
    'Merge #102. Ich sage wann.', 'Kein Merge von #102', 'merge #102 sobald die Tests durch sind', 'merge #102 gegen Abend'
  ])('not plain from end to end, so no go and an earlier one is off: %s', (t) => {
    expect(at(t)).toBeNull()
    expect(at('merge #102', t)).toBeNull()
    expect(at('merge it', t)).toBeNull()
    for (const binds of [true, undefined])
      expect(at({ text: t, answers: { agent: '#102', question: 'Merge #102 into main?', ...(binds ? { binds } : {}) } })).toBeNull()
  })
  it('plain orders the code cannot tell from a limit lead to a question', () => {
    for (const t of ['merge everything that is done', 'only merge #102', 'hold on, merge #102 now', 'fix the typo and merge it', 'merge #102, once it is merged start #103', 'merge it even if CI is red', 'merge #102 before the beta', 'merge #102, and ask me before you merge #103', 'merge 102'])
      expect(at(t), t).toBeNull()
  })
  it('a yes counts only when it is plain too, and its question offers the merge', () => {
    const yes = (text: string, question = 'Merge #102 into main (1 commit)?'): number | null =>
      at({ text, answers: { agent: '#102', question, binds: true } })
    for (const t of ['Yes', 'yes please', 'ok 👍', 'go ahead', 'yes, #102', 'sure, thanks', 'yes, looks good']) expect(yes(t), t).toBe(1)
    for (const t of ['yes. Anna has to see it', 'ok\nI will say when', 'yes, #103', 'yes?', 'ja, aber Anna zuerst', 'go and ask Anna', 'yes and no']) expect(yes(t), t).toBeNull()
    for (const q of ["Don't merge #102, and I'll merge it later?", "Not sure and I'll merge #102?", 'Keep #102 and never merge it?']) expect(yes('yes', q), q).toBeNull()
  })
  it('later words about something else leave a go standing', () => {
    for (const t of ['continue', 'close #102', 'release a beta', 'hold #103'])
      expect(at('merge #102', t), t).toBe(1)
  })
  // Notes A to C of the re-check of b09d8538. A change of mind has no fixed words: whatever is not plain counts as one.
  it.each([
    'I changed my mind', 'But only once Anna has looked at every picture', 'I take that back', 'one moment', 'actually no', 'doch nicht', 'Anna wants to see it first', 'hmm, not sure', 'the beta goes first', 'scrap that',
    'that was for #103', 'I meant #103', 'only #103', '#103 first', 'oops, wrong one', 'undo', 'pause', 'there is a bug in it', 'when the tests pass', 'are you sure?', '?', '...', '✋', 'lieber nicht', 'moment', 'Anna zuerst',
    'ich hab es mir anders überlegt', 'aber erst wenn Anna alles gesehen hat bitte', 'the sidebar looks wrong in dark mode', 'thanks. One more thing, Anna is not happy', 'thanks\nhmm', 'x'.repeat(3000)
  ])('said after the go and not plain, so it asks again: %s', (t) => {
    for (const go of ['merge #102', 'merge it', 'merge them all']) {
      expect(at(go), go).toBe(1)
      expect(at(go, t), go).toBeNull()
      expect(at(go, t, 'thanks'), go).toBeNull()
      // A new go after it stands.
      expect(at(go, t, 'ok, merge #102'), go).toBe(3)
    }
    expect(at({ text: 'Merge #102', answers: { agent: '#102', question: 'Merge #102 into main?', binds: true } }, t)).toBeNull()
  })
  it('an answer to another agent leaves the go standing, unless it speaks of this one', () => {
    const other = (text: string): PersonMessage => ({ text, answers: { agent: '#103', question: 'Merge #103 into main?', binds: true } })
    for (const t of ['Not yet', 'No', 'yes', 'Merge it']) expect(at('merge #102', other(t)), t).toBe(1)
    for (const t of ['No, and not #102 either', 'Merge #103 before #102', 'No, Anna first']) expect(at('merge #102', other(t)), t).toBeNull()
  })
  it('a yes is a go only when its whole question is "shall I merge it?"', () => {
    const q = (question: string, text = 'yes', agent: string | null = '#102'): PersonMessage => ({ text, answers: { agent, question, ...(agent ? { binds: true as const } : {}) } })
    for (const t of [
      'Shall I merge #102?', 'Shall I merge #102 (3 commits)?', 'Merge #102 into main?', 'Merge #102 into the main branch (1 commit)?', 'Merge it?', 'Should I merge it now?', 'OK to merge #102?', 'Okay to merge WD-231 into main?',
      'Want me to merge #102?', 'Do you want me to merge #102 into main and close it?', 'Can I merge #102?', 'Merge #102 and #103 into main?', 'Merge and close #102?'
    ]) {
      expect(at(q(t)), t).toBe(1)
      expect(at(q(t, 'Yes please')), t).toBe(1)
      expect(at({ text: 'yes', replyTo: { role: 'assistant', text: t } }), t).toBe(1)
    }
    for (const t of [
      'Is it risky to merge #102?', "Do we need Anna's ok to merge #102?", 'Should Anna merge #102?', 'Do you want to merge #102 yourself?', 'Did somebody merge #102?', 'Is it too early to merge #102?', 'Shall I ask you first and then merge #102?',
      'Shall I merge main into #102?', 'Shall I merge #102 into the beta branch?', 'Shall I write the plan to merge #102?', 'Can you merge #102?', 'Shall I wait to merge #102?', 'Merge #102 (needs Anna first)?', 'Merge #102 into main (1 commit, after the review)?',
      'Anna is not done. Merge #102?', 'Merge #102 into main? Anna is not done.', 'Merge #102 or #103?', 'Merge #102 after the beta?', 'Merge #103 instead of #102?', 'Merge #102? Or wait?', 'Soll Anna #102 mergen?', 'Hold #102?', 'Shall Anna look first?'
    ]) {
      expect(at(q(t)), t).toBeNull()
      expect(at(q(t, 'yes', null)), t).toBeNull()
      expect(at({ text: 'Yes', replyTo: { role: 'assistant', text: t } }), t).toBeNull()
      // And a yes to it after a go may be the change of mind.
      expect(at('merge #102', q(t)), t).toBeNull()
      expect(at('merge #102', q(t, 'ja')), t).toBeNull()
      // A tapped label that is the order itself keeps working.
      expect(at(q(t, 'Merge #102')), t).toBe(1)
    }
    // A yes that merges only #103 says nothing about #102.
    expect(at(q('Merge #103 into main?', 'yes', null))).toBeNull()
  })
  it("a yes to the merge tool's own question, which holds the agent's title", () => {
    const own = 'Merge WD-231: Fix the header, finally into the branch spring (2 commits)?'
    const yes = (question: string, text = 'yes'): unknown => mergeGoOf([{ text, at: 1, answers: { agent: '#102', question, binds: true } }], REF, 0, undefined, own)
    expect(yes(own)).toEqual({ at: 1, loose: false })
    expect(yes(own.replace('(2 commits)', '(3 commits)'))).toEqual({ at: 1, loose: false })
    expect(yes(own, 'yes, but Anna first')).toBeNull()
    expect(yes(own.replace('Merge', 'Should Anna merge'))).toBeNull()
  })
  // Notes 1, 2, 4 and the picture of the check of 458b39b1.
  describe('an "ok" counts only under a plain merge question', () => {
    const HOLD = 'I will hold #102 until Anna has looked.'
    const row = (text: string, o: Partial<PersonMessage> = {}): PersonMessage => ({ text, at: 3, ...o })
    const after = (m: PersonMessage): unknown => mergeGoOf([{ text: 'merge #102', at: 1 }, m], REF)
    const AGREES = ['ok', 'Yes', 'yes please', 'go ahead', 'sure, thanks', '👍', 'please', 'continue', 'perfect', 'looks good', 'ja', 'klar', 'ok, hold #103', 'do it', 'now', '#102', '.']
    it.each(AGREES)('%s', (t) => {
      // Tied to the words, quoting them, or only said after them; with a "?" or without.
      for (const said of [HOLD, 'Hold #102 for now', 'Anna wants to look first.', 'OK to leave #102 alone for now', 'Shall Anna look first?', 'On it.']) {
        expect(after(row(t, { answers: { agent: null, question: said } })), said).toBeNull()
        expect(after(row(t, { answers: { agent: '#102', question: said, binds: true } })), said).toBeNull()
        expect(after(row(t, { replyTo: { role: 'assistant', text: said } })), said).toBeNull()
        expect(after(row(t, { heard: { text: said, at: 2 } })), said).toBeNull()
        // The question of an older card, while other words came since.
        expect(after(row(t, { answers: { agent: null, question: 'Merge #102 into main?' }, heard: { text: said, at: 2 } })), said).toBeNull()
      }
    })
    it('said before the go, those words do not touch it', () => {
      expect(mergeGoOf([{ text: 'merge #102', at: 2 }, { text: 'ok', at: 3, heard: { text: HOLD, at: 1 } }], REF)).toEqual({ at: 2, loose: false })
    })
    const NEUTRAL = ['thanks', 'danke 👍', 'hold #103', 'please hold #103', 'close #102', "don't wait", 'stop asking', 'merge #103 and close #104']
    // Note 2 of the check of ec967329: held back, it needs a fresh go whatever follows.
    it.each(NEUTRAL)('"%s" after words that may hold this agent back: a fresh go is needed', (t) => {
      for (const said of [
        HOLD, 'Hold #102 for now', 'Anna wants to look first.', 'On it.\nBut I will hold it until Anna has looked.', 'Anna found a bug in #102.',
        'WD-231 waits for Anna.', 'I will merge only #103 for now.', 'I do #103 first, the rest waits.', 'I wait for #103.', 'Not until #103 is merged.', '#103 is merged. The other one is on hold.',
        'On it, merging #102 after the beta.', 'Merging #102 now? Anna is not happy.',
        '```ask\n{"question":"Hold it for Anna?","agent":102,"options":[{"label":"Yes"},{"label":"No"}]}\n```'
      ]) {
        expect(after(row(t, { heard: { text: said, at: 2 } })), said).toBeNull()
        // Also when other words came after them, and a fresh go counts.
        const told = [{ text: said, at: 2 }, { text: 'On it.', at: 2.5 }]
        expect(after(row(t, { heard: told[1], told })), said).toBeNull()
        expect(mergeGoOf([{ text: 'merge #102', at: 1 }, { text: 'merge #102', at: 3, told }, row(t, { at: 4 })], REF), said).toEqual({ at: 3, loose: false })
      }
    })
    it.each(NEUTRAL)('"%s" after words that do not: the go stands', (t) => {
      for (const said of ['On it.', 'On it, merging #102 now.', 'Ok, I am merging #102 into main now.', 'I will hold #103 until Anna has looked.', '#103 is ready.', 'Merged #103 into main.', '- **#103** is in review.\n- #104 is done.',
        '#103 asks:\n```ask\n{"question":"Merge #103?","agent":103,"options":[{"label":"Merge #103"},{"label":"Not yet"}]}\n```'])
        expect(after(row(t, { heard: { text: said, at: 2 } })), said).toEqual({ at: 1, loose: false })
    })
    // Finding 1 of the check of 525e2c67: an answer about the other agent passed over these.
    describe('a hold, or "only the other one", whatever the person answers', () => {
      const talk = (said: string, answer: string, more: string[] = []): unknown => {
        const all: [string, string][] = [['user', 'merge #102'], ['assistant', said], ['user', answer], ...more.map((t): [string, string] => ['user', t])]
        const rows = rowsWithAnswers(all.map(([kind, text], i) => ({ ts: (i + 1) * 1000, data: JSON.stringify({ kind, text }) })))
        return mergeGoOf(rows.filter((r) => r.d.kind === 'user').map(({ d, at, answers, heard, told }) => ({ text: d.text!, at, answers, heard, told })), REF)
      }
      it.each([
        'I will merge only #777 for now.', '#777 first, then the rest.', 'On hold.', 'I will hold that one.', '#777 is ready. Merge both?', 'Starting with #777.', '#777 has priority.', '#777 is next.', 'I merge #777 today.',
        'Let me do #777.', 'I take #777 now and look at the sidebar later.', 'Merge only #777 for now?', 'Merge #777 first?', 'I will hold it. Merge #777?', '#777 is ready. The sidebar one waits. Merge #777?',
        'Nur #777 heute.', '#777 is ready, that one waits.', 'I will hold #777 and the sidebar one.', 'I will hold it.\n```ask\n{"question":"Merge #777?","agent":777,"options":[{"label":"Yes"},{"label":"No"}]}\n```',
        '```ask\n{"question":"Merge only #777 for now?","agent":777,"options":[{"label":"Yes"},{"label":"No"}]}\n```'
      ])('%s', (said) => {
        for (const answer of ['ok', 'yes', 'Yes', 'thanks', '👍', 'merge #777', 'close #778', 'hold #777', 'continue']) {
          expect(talk(said, answer), answer).toBeNull()
          expect(talk(said, answer, ['merge #102']), answer).toEqual({ at: 4000, loose: false })
        }
      })
      it.each(['#777 is ready. Merge #777?', 'Merge #777 into main (3 commits)?', '#777 is ready. Merge it?', '```ask\n{"question":"Merge #777?","agent":777,"options":[{"label":"Yes"},{"label":"No"}]}\n```'])(
        "another agent's question leaves the go standing: %s", (said) => expect(talk(said, 'yes')).toEqual({ at: 1000, loose: false })
      )
      // Findings 1 and 2 of the check of f45f316c: free words behind "until", and a yes to a question that holds the rest back.
      it.each([
        'I will hold #777 until Anna has looked at both.', 'I will hold #777 until tomorrow and the header one as well.', 'I will hold #777 until Anna has looked and do the same with the header agent.',
        'I will hold #777 till Monday like the rest.', 'I will hold #777 until everyone has looked.', 'Holding #777 until the beta is out and everything else with it.', 'I will hold #777 until the freeze is over (that means every merge)',
        'Merge #777 and wait with the header agent?', 'Keep the header one back and merge #777?', 'Shall I do #777 today and the header tomorrow?', 'Start with #777?', 'Soll #777 vor dem Header rein?', '#777 asks: Which blue?'
      ])('%s', (said) => {
        for (const answer of ['ok', 'yes', 'thanks', 'hold #777', 'merge #777']) {
          expect(talk(said, answer), answer).toBeNull()
          expect(talk(said, answer, ['merge #102']), answer).toEqual({ at: 4000, loose: false })
        }
      })
      it('a yes to such a question on a card older than the go', () => {
        const yes = (question: string): unknown => mergeGoOf([{ text: 'merge #102', at: 1 }, { text: 'yes', at: 2, answers: { agent: '#777', question, binds: true } }], REF)
        expect(yes('Merge #777 and wait with the header agent?')).toBeNull()
        expect(yes('Merge #777?')).toEqual({ at: 1, loose: false })
      })
      // Finding 3: every text of an ask block counts.
      const YN = [{ label: 'Yes' }, { label: 'No' }]
      const asks = (more: object, answer = 'Yes'): unknown => talk('```ask\n' + JSON.stringify({ question: 'Merge #777 into main?', agent: 777, options: YN, ...more }) + '\n```', answer)
      it.each([
        ['scope', { scope: 'only this one, the header one waits' }], ['scope without a known word', { scope: 'the header agent is parked' }], ['next', { next: 'The header one waits until tomorrow' }],
        ['hint', { options: [{ label: 'Yes', hint: 'the rest waits' }, { label: 'No' }] }], ['label', { options: [{ label: 'Yes' }, { label: 'Yes, and park the header one' }] }],
        ['plain words', { plain: 'The header one is held back.' }], ['another field', { note: 'header parked' }], ['an object', { scope: { header: 'parked' } }], ['question', { question: 'Merge #777 and hold the header one?' }],
        ['another question', { question: 'Which blue?' }], ['this agent named', { scope: '#102 waits' }]
      ])('a hold in the block: %s', (_name, more) => {
        for (const answer of ['Yes', 'ok', 'thanks']) expect(asks(more, answer), answer).toBeNull()
      })
      // Finding 1 of the check of 3fdc1457: a hold in one run with a digit in it, as other readers pass unknown fields on.
      it.each([
        'header-parked-v2', 'header/on-hold/2', 'header2later', 'nur-diese-1', '1st', 'v2(header_waits)', 'commit 1a2b3c4-header-waits', '{"header2":"parked"}', '{"v2":["header","waits"]}', '{"header":{"state":"parked","n":1}}', '{"header":"parked","commit":"1a2b3c4"}', '["header-parked",1]'
      ])('a hold in one run: %s', (held) => {
        const json = held.startsWith('{') ? [JSON.parse(held) as object] : []
        for (const more of [{ scope: held }, { next: held }, { cut: held }, { note: held }, { options: [{ label: 'Yes', hint: held }, { label: 'No' }] }, { options: [{ label: 'Yes', cut: held }, { label: 'No' }] }, { options: [{ label: 'Yes' }, { label: held }] }, ...json, ...json.map((scope) => ({ scope }))])
          for (const answer of ['Yes', 'thanks']) expect(asks(more, answer), JSON.stringify(more) + answer).toBeNull()
      })
      it('a button that holds the rest back, on a card older than the go', () => {
        const older = (label: string): unknown => {
          const card = '```ask\n' + JSON.stringify({ question: 'Merge #777 into main?', agent: 777, options: [{ label }, { label: 'Both' }] }) + '\n```'
          const rows = rowsWithAnswers([['assistant', card], ['user', 'merge #102'], ['user', label]].map(([kind, text], i) => ({ ts: (i + 1) * 1000, data: JSON.stringify({ kind, text }) })))
          return mergeGoOf(rows.filter((r) => r.d.kind === 'user').map(({ d, at, answers, heard, told }) => ({ text: d.text!, at, answers, heard, told })), REF)
        }
        for (const t of ['Header waits', 'Header later', '#777 today, header tomorrow', 'Park the header agent', 'Only #777']) expect(older(t), t).toBeNull()
        for (const t of ['Yes', 'Merge #777', 'Not yet', 'No']) expect(older(t), t).toEqual({ at: 2000, loose: false })
      })
      it('a plain block leaves the go standing', () => {
        for (const more of [{}, { scope: 'commit 1a2b3c4' }, { scope: 'branch main, version v2.1.40-beta.3, build 12' }, { next: 'I merge it into main.' }, { options: [{ label: 'Merge #777' }, { label: 'Not yet' }] }])
          for (const answer of ['ok', 'thanks', 'hold #778']) expect(asks(more, answer), JSON.stringify(more) + answer).toEqual({ at: 1000, loose: false })
      })
      it('the person puts the rest off in the answer', () => {
        for (const t of ['yes, only that one for now', 'yes, the others later', 'yes, just that one', 'yes but nothing else today', 'ja, sonst nichts']) expect(talk('Merge #777?', t), t).toBeNull()
      })
    })
    it("an answer to another agent's question does not pass over a hold in the same words", () => {
      const light = (text: string): unknown => after(row('Light', { answers: { agent: '#103', question: 'Which blue?', binds: true }, heard: { text, at: 2 } }))
      expect(light(`${HOLD} #103 asks: Which blue?`)).toBeNull()
      // Only a merge question of another agent is known to be harmless.
      expect(light('#103 asks: Which blue?')).toBeNull()
      // A button that is no plain answer may hold the rest back, whatever stands above it.
      expect(light('#103 is ready.')).toBeNull()
    })
    it('the merge question itself, heard as text or as a block', () => {
      const q = 'Merge #102 into main (3 commits)?'
      for (const text of [q, `All green. ${q}`, '```ask\n' + JSON.stringify({ question: q, options: [{ label: 'Yes' }, { label: 'No' }] }) + '\n```'])
        expect(mergeGoOf([row('yes', { answers: { agent: '#102', question: q, binds: true }, heard: { text, at: 2 } })], REF)).toEqual({ at: 3, loose: false })
      for (const text of [`${q} Not today.`, `${q} Yes means no.`])
        expect(mergeGoOf([row('yes', { answers: { agent: '#102', question: q, binds: true }, heard: { text, at: 2 } })], REF)).toBeNull()
    })
  })
  it('the title of an agent gives it no other name', () => {
    for (const ref of ['#102 Review of #777', '#102 WD-231 Review of #777 and WD-777']) {
      for (const t of ['merge #777', 'merge WD-777', 'merge #777 into main and close it']) expect(mergeGoAt([{ text: t, at: 1 }], ref), t).toBeNull()
      expect(mergeGoAt([{ text: 'merge #102', at: 1 }], ref)).toBe(1)
      expect(mergeGoAt([{ text: 'merge #102', at: 1 }, { text: 'hold #777', at: 2 }], ref)).toBe(1)
    }
    expect(mergeGoAt([{ text: 'merge WD-231', at: 1 }], '#102 WD-231 Review of #777')).toBe(1)
  })
  it.each(['Light or dark mode', "Don't merge twice", 'Stop the header', 'Wait for the login', 'Show it tomorrow', 'Why does it crash? Fix it', 'Review of #777', 'Merge button (3 commits)', 'nothing, a test', 'Ask before closing', 'Blue. Green', 'Login…'])(
    "a typed yes to the tool's own question works whatever the title says: %s",
    (title) => {
      const q = `Merge #102 WD-231: ${title} into the main branch (2 commits)?`
      const said = (text: string, question = q, own = q, agent: string | null = null): unknown => mergeGoOf([{ text, at: 1, answers: { agent, question } }], REF, 0, undefined, own)
      for (const t of ['yes', 'Yes', 'ok, thanks', 'go ahead', 'Merge it', 'Merge #102']) expect(said(t), t).toEqual({ at: 1, loose: false })
      // Only that very question, and only a plain yes.
      for (const t of ['yes, but Anna first', 'yes tomorrow', 'not yet', 'yes, #103']) expect(said(t), t).toBeNull()
      for (const other of [`Should Anna ${q}`, `${q} Yes means no.`, q.replace('Merge', "Don't merge"), q.replace('#102', '#103')]) expect(said('yes', other), other).toBeNull()
      // The question of another agent is no go for this one.
      expect(said('yes', q.replace('#102 WD-231', '#103'), q.replace('#102 WD-231', '#103'))).toBeNull()
      // By its title alone it covers one merge, and none when the title names somebody else.
      const bare = `Merge ${title} into the main branch?`
      expect(said('yes', bare, bare)).toEqual(title.includes('#777') ? null : { at: 1, loose: true })
    }
  )
  it('a picture or a quote without words after the go asks again; a notice does not', () => {
    const after = (m: PersonMessage): number | null => at('merge #102', m)
    expect(after({ text: '' })).toBeNull()
    expect(after({ text: '', replyTo: { role: 'assistant', text: 'I will merge #102 now.' } })).toBeNull()
    expect(after({ text: '', source: 'superagent' })).toBe(1)
    expect(after({ text: '[Superagent] #103 went idle', source: 'superagent' })).toBe(1)
    expect(at('merge #102', { text: '' }, 'merge #102')).toBe(3)
  })
  it('"then", "dann" and "afterwards" count only before what comes next', () => {
    for (const t of ['merge #102 then', 'merge #102, then.', 'merge #102 dann', 'merge #102 afterwards', 'merge #102 afterwards, thanks', 'merge #102 then please', 'merge #102 dann\ndanke', 'merge #102 and then']) {
      expect(at(t), t).toBeNull()
      expect(at('merge #102', t), t).toBeNull()
    }
    for (const t of ['merge #102 then close it', 'merge #102. Then start #103', 'merge #102 and then tell me', 'merge #102 afterwards close it', 'merge #102 and let me know afterwards']) expect(at(t), t).toBe(1)
  })
  it('50 KB of repeated words are read at once', () => {
    const bits = ['tell me then ', 'merge it, ', "don't ", 'ask me ', 'i will ', 'merge #102 and ', '#102, ', '@', 'if it ', '\n', '> ', 'not merge ', '. ', ' ', '👍', 'push ', 'yes ']
    const long = (b: string): string => b.repeat(Math.ceil(50_000 / b.length))
    const t0 = performance.now()
    for (const b of bits) {
      expect(at(long(b)), b).toBeNull()
      expect(at(`merge #102 ${long(b)}x`), b).toBeNull()
      // Just under the caps, where every pattern runs.
      for (const n of [590, 1990]) at(long(b).slice(0, n), { text: 'yes', answers: { agent: '#102', question: `${long(b).slice(0, n)}?` } })
      expect(at({ text: 'yes', answers: { agent: '#102', question: `${long(b)}?` } }), b).toBeNull()
    }
    // 102 readings; each was up to 16 s.
    expect(performance.now() - t0).toBeLessThan(3000)
  })
  it('is used up by the merge it was given for', () => {
    const said = [{ text: 'merge #102', at: 5 }]
    expect(mergeGoAt(said, REF, 5)).toBeNull()
    expect(mergeGoAt([...said, { text: 'merge #102 again', at: 9 }], REF, 5)).toBe(9)
  })
})
