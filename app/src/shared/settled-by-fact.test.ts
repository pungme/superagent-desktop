/**
 * 2026-12-31, #807: the agent asked who fixes the review's findings; the Conductor wrote "A fact that settles your
 * question …" and the agent ended with "Done." An agent that closes it with agent_status is heard already; one that
 * only writes it left the question open, in the card and on the phone. When it is not clear, the question stays.
 */
import { describe, expect, it } from 'vitest'
import { askThread, type ThreadRow } from './ask-link'

const ASK = 'It is on two branches.\n\n```ask\n{"question":"Who fixes the findings?","options":[{"label":"You fix them"},{"label":"The other agent fixes them"}]}\n```'
const FACT = 'A fact that settles your question about who fixes the review findings: #819 took over your work and has been fixing them since midnight. So there is nothing left to choose.\n\nOne last thing, read-only: compare your branch with the newer one. Then you are finished.'
const DONE = 'Done. The comparison is written, and my part ends here.'
const closed = (...rows: [who: 'agent' | 'conductor' | 'notice', text: string][]): string | undefined =>
  askThread([
    { kind: 'assistant', text: ASK, at: 1 },
    ...rows.map(([who, text], i): ThreadRow => ({
      kind: who === 'agent' ? 'assistant' : 'user',
      text,
      at: i + 2,
      ...(who === 'conductor' ? { conductor: true } : who === 'notice' ? { notice: true } : {})
    }))
  ])[0].closed

describe('a question the Conductor settled with a fact', () => {
  it('is over once the agent says it is done', () => {
    expect(closed(['conductor', FACT], ['agent', 'I compare them now.'], ['agent', DONE])).toBe('resolved')
    expect(closed(['conductor', 'Your question is settled: #819 fixes them.'], ['agent', '**Done.** Nothing left.'])).toBe('resolved')
  })

  it.each<[string, [who: 'agent' | 'conductor' | 'notice', text: string][]]>([
    ['the agent has not said it is done', [['conductor', FACT], ['agent', 'I compare them now.']]],
    ['done with a side task only, nothing settled', [['conductor', 'Fix the two pictures first.'], ['agent', DONE]]],
    ['the agent is done before any fact', [['agent', DONE], ['conductor', FACT]]],
    ['a fact that settles it only later', [['conductor', 'Once #819 is merged, that settles your question. Go on with the pictures.'], ['agent', DONE]]],
    ['a fact that does not settle it', [['conductor', 'This does not settle your question: the person still picks.'], ['agent', DONE]]],
    ['a part of it', [['conductor', 'That settles your question only partly.'], ['agent', DONE]]],
    ['the Conductor asks whether it does', [['conductor', 'Does that settle your question? #819 fixes them.'], ['agent', DONE]]],
    ['settled, but the person still has to pick', [['conductor', 'A fact that settles your question about the branch. The person still has to pick who fixes them.'], ['agent', DONE]]],
    ['another question', [['conductor', 'This settles the question of #819, not yours.'], ['agent', DONE]]],
    ['a notice says the words', [['notice', `[Superagent] ${FACT}`], ['agent', DONE]]],
    ['the agent says it still waits', [['conductor', FACT], ['agent', 'Done. The comparison is written. My question still stands: who fixes them?']]],
    ['the agent needs the person', [['conductor', FACT], ['agent', 'Done with the comparison.\n\nNEEDS YOU: who fixes them']]],
    ['not done', [['conductor', FACT], ['agent', 'Not done yet, the comparison is missing.']]],
    ['half done', [['conductor', FACT], ['agent', 'Done with the first half, the rest follows.']]]
  ])('stays open: %s', (_n, rows) => expect(closed(...rows)).toBeUndefined())

  it('the next question is a new one: an old fact does not settle it', () => {
    const rows: ThreadRow[] = [
      { kind: 'assistant', text: ASK, at: 1 },
      { kind: 'user', text: FACT, at: 2, conductor: true },
      { kind: 'assistant', text: ASK.replace('Who fixes the findings?', 'Merge it?'), at: 3 },
      { kind: 'assistant', text: DONE, at: 4 }
    ]
    expect(askThread(rows).map((a) => a.closed)).toEqual(['superseded', undefined])
  })
})
