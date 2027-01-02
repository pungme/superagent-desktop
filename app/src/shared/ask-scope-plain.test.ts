import { describe, expect, it } from 'vitest'
import { withStatus } from './agent-status'
import { askImagesIn } from './agent-images'
import { askRisk } from './ask-answer'
import { extractAsk, pendingAsk, type ChoiceSpec } from './ask-block'
import { askedIn, askSig, type ThreadAsk } from './ask-link'
import { ASK_RULE } from './conductor-state'

/** A question with a scope ("For: …"), a plain summary and pictures: each keeps its own meaning beside the others. */
const ASK: ChoiceSpec = {
  question: 'Carry on with this one?',
  scope: 'commit 1a2b3c4, the pricing page',
  plain: 'This decides how the pricing page looks.',
  options: [{ label: 'Carry on' }, { label: 'Leave it' }]
}
const block = (s: ChoiceSpec): string => '```ask\n' + JSON.stringify(s) + '\n```'

describe('scope, plain summary and pictures in one question', () => {
  it('the card gets both, as they were written', () => {
    expect(pendingAsk('Ready.\n\n' + block(ASK))).toMatchObject({ scope: ASK.scope, plain: ASK.plain, question: ASK.question, options: ASK.options })
  })

  it('the summary is no part of what is agreed to; the scope is', () => {
    expect(askSig({ ...ASK, plain: 'Other words.' })).toBe(askSig(ASK))
    expect(askSig({ ...ASK, scope: 'commit 9f8e7d6, the pricing page' })).not.toBe(askSig(ASK))
  })

  it('a risky scope counts whatever the summary says, and a summary never makes one safe', () => {
    expect(askRisk(ASK)).toBeNull()
    for (const plain of [undefined, 'Nothing can go wrong here.'])
      expect(askRisk({ ...ASK, plain, scope: 'deploy commit 1a2b3c4 to production' })).toBe('a release or deploy')
  })

  it('the summary of agent_status goes only to the question with the same scope', () => {
    const own = { ...ASK, plain: undefined }
    const call = (scope: string): string =>
      withStatus('Ready.\n\n' + block(own), { state: 'needs_you', summary: 's', ask: { ...ASK, question: ASK.question!, scope } })
    expect(extractAsk(call(ASK.scope!))).toMatchObject({ scope: ASK.scope, plain: ASK.plain })
    expect(extractAsk(call('another commit'))?.plain).toBeUndefined()
  })

  it('pictures come along when the same scope is asked again, never to another commit', () => {
    const put = (s: ChoiceSpec, text: string, closed?: 'superseded'): ThreadAsk =>
      ({ at: 1, spec: s, text: text + block(s), ...(closed ? { closed } : {}) }) as ThreadAsk
    const first = put(ASK, '![Settings](/m/settings.png)\n\n', 'superseded')
    const shown = (s: ChoiceSpec): string[] => askedIn([first, put(s, '')]).flatMap((t) => askImagesIn(t).map((i) => i.src))
    expect(shown(ASK)).toEqual(['/m/settings.png'])
    expect(shown({ ...ASK, scope: 'commit 9f8e7d6, the pricing page' })).toEqual([])
  })

  it('agents are told about all three', () => {
    for (const w of ['"scope"', 'an answer covers that scope only', 'carries its pictures', 'add "plain"', 'It replaces nothing'])
      expect(ASK_RULE).toContain(w)
  })
})
