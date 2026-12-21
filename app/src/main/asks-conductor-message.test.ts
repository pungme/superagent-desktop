/**
 * 2026-12-21, #590: the agent asked "Update them too?", the Conductor then sent it a side task
 * (stored `via: 'conductor'`), the agent answered that and wrote more text. The person had picked
 * nothing, yet the Conductor's relayed copy greyed out "No longer open: #590 moved on" (Mac and
 * phone: the phone shows the Mac's `asks.views`, the same `ledger.viewOf`). A relayed copy closes
 * only when that ask is answered or withdrawn, never because the agent or the Conductor wrote more.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./conductor-store', () => ({
  conductorOfMain: vi.fn(),
  conductorOfWorker: vi.fn(),
  listSessions: vi.fn(() => [])
}))
vi.mock('./store', () => ({
  getDb: vi.fn(),
  kvGet: vi.fn(),
  kvSet: vi.fn(),
  tailChatTexts: vi.fn(() => [])
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))

import { threadRows } from './asks'
import { askRef, askThread, mayAnswer, personWordsIn, settledLine } from '../shared/ask-link'
import { createAskLedger, type AskInChat, type LedgerData } from './ask-ledger'
import { extractAsk, type ChoiceSpec } from '../shared/ask-block'

const ASK = {
  question:
    'Two places still show the old coding demo: the animation in the "One chat for everything" section, and the GitHub README pictures. Update them too?',
  multiple: false,
  options: [
    { label: 'Update both', hint: 'Same everyday demo across the whole page and the README' },
    { label: 'Only the animation', hint: 'The README stays as it is' },
    { label: 'Leave them', hint: 'Done as it is' }
  ]
}
const askText =
  'The real PDF, slides and permit form are live on superagent.computer.\n\n```ask\n' +
  JSON.stringify(ASK) +
  '\n```'
const SPEC = extractAsk(askText) as ChoiceSpec

/** #590's chat as the store keeps it (chat_events rows), oldest first. */
const row = (ts: number, kind: 'user' | 'assistant', d: Record<string, unknown>) => ({
  ts,
  kind,
  data: JSON.stringify({ kind, ...d })
})
const base = [
  row(1000, 'assistant', { id: 'a1', text: askText }),
  // The Conductor's side task, routed into the agent's chat.
  row(2000, 'user', {
    id: 'u1',
    from: 'ios',
    via: 'conductor',
    text: 'Two things in your shots to fix before the animation and the README. In report-dark.png the sidebar has blank white rows.'
  }),
  row(2100, 'assistant', { id: 'a2', text: "I'll check the two files exactly as they are now." }),
  row(
    2200,
    'assistant',
    {
      id: 'a3',
      text: 'There was nothing broken to re-shoot.\n\nREADY TO CHECK: the shots are fine as they are'
    }
  ),
  row(2300, 'assistant', {
    id: 'a4',
    text: 'The sidebars were never broken. Whether to also update the leftover animation and the README is still waiting on you.'
  })
]

function ledgerOver(rows: ReturnType<typeof row>[]) {
  const thread = askThread(threadRows(rows))
  const asks: AskInChat[] = thread.map((a) => ({
    spec: a.spec,
    at: a.at,
    ...(a.answerText != null ? { nextText: a.answerText } : {}),
    ...(a.closed ? { closed: a.closed } : {}),
    ...(a.closedAt != null ? { closedAt: a.closedAt } : {})
  }))
  const last = thread[thread.length - 1]
  let saved: LedgerData = { records: {}, links: {} }
  const ledger = createAskLedger({
    load: () => saved,
    save: (d) => (saved = d),
    workersOf: (id) =>
      id === 'main'
        ? [{ chatId: 'w590', ticket: 590, title: 'Landing consumer use cases', closed: false }]
        : null,
    asksIn: (id) => (id === 'w590' ? asks : []),
    // conductor-tools' pendingAskOf: the newest ask of the same thread, while not closed.
    openAsk: (id) => (id === 'w590' && last && !last.closed ? last.spec : undefined),
    deliver: async () => ({ ok: true }),
    changed: () => undefined,
    now: () => 9000
  })
  // The Conductor's relayed copy, with the hidden reference, written right after the ask.
  const copy = {
    chatId: 'main',
    at: 1500,
    spec: {
      ...SPEC,
      question: `#590 Landing consumer use cases: ${SPEC.question}`,
      ask: askRef(590, SPEC)
    } as ChoiceSpec
  }
  return { thread, view: ledger.viewOf(copy) }
}

describe("#590: the agent writes after its ask, the person never answered (2026-12-21)", () => {
  it('a message the Conductor routed in is marked as the Conductor, not the person', () => {
    const rows = threadRows(base)
    expect(rows[1]).toMatchObject({ kind: 'user', conductor: true })
    expect(rows[1].notice).toBeUndefined()
  })

  it('the ask stays open in the agent chat, and the relayed copy stays clickable (Mac and phone)', () => {
    const { thread, view } = ledgerOver(base)
    expect(thread).toHaveLength(1)
    expect(thread[0].closed).toBeUndefined()
    expect(view.state).toBe('open')
    expect(mayAnswer(view)).toBe(true)
    expect(settledLine(view)).toBe('')
  })

  it("the person's own pick still closes it, and the copy reads the choice", () => {
    const { thread, view } = ledgerOver([
      ...base,
      row(3000, 'user', { id: 'u2', from: 'ios', text: 'Update both' })
    ])
    expect(thread[0].closed).toBe('answer')
    expect(view).toMatchObject({ state: 'answered', choice: ['Update both'] })
  })

  it("the Conductor passing on the person's pick closes it too", () => {
    const { thread } = ledgerOver([
      ...base,
      row(3000, 'user', { id: 'u2', from: 'ios', via: 'conductor', text: 'Only the animation' })
    ])
    expect(thread[0].closed).toBe('answer')
  })

  it('the agent asking the same question again (what #590 really did) keeps the copy open', () => {
    const reasked = [
      ...base.slice(0, 4),
      row(2250, 'assistant', { id: 'a3b', text: 'Nothing was broken.\n\n' + askText.split('\n\n')[1] }),
      base[4]
    ]
    const { thread, view } = ledgerOver(reasked)
    expect(thread).toHaveLength(2)
    expect(thread[0].closed).toBe('superseded')
    expect(thread[1].closed).toBeUndefined()
    expect(view.state).toBe('open')
    expect(mayAnswer(view)).toBe(true)
  })

  it("the person's words passed on by the Conductor are the person", () => {
    const said = (text: string) =>
      ledgerOver([...base, row(3000, 'user', { id: 'u3', from: 'ios', via: 'conductor', text })]).thread[0]
    expect(said('The person: "Update both". Go ahead.')).toMatchObject({ closed: 'answer' })
    expect(said('The person, in answer to your question: "No man, show the real results"').closed).toBe(
      'resolved'
    )
    expect(personWordsIn('Review passed with notes. Fix these before landing')).toBeNull()
    expect(personWordsIn("The person's own words (verbatim): > hi")).not.toBeNull()
  })

  it('the agent withdrawing it closes it', () => {
    const { view } = ledgerOver([
      ...base,
      row(3000, 'assistant', { id: 'a5', text: 'Leaving them.\n\nASK WITHDRAWN' })
    ])
    expect(view.state).toBe('gone')
  })
})
