import { describe, expect, it } from 'vitest'
import {
  orderAgents,
  filterCounts,
  inFilter,
  waitingReasons,
  AGENT_FILTERS,
  FILTER_LABEL,
  isAgentFilter,
  type AgentFilter,
  groupSessions,
  humanApproval,
  plainText,
  type ConductorSession
} from './conductor'

const s = (over: Partial<ConductorSession>): ConductorSession => ({
  chatId: Math.random().toString(36),
  title: 'T',
  ticket: null,
  summary: '',
  status: 'idle',
  updatedAt: 1,
  ...over
})

describe('plainText', () => {
  it('strips markdown to plain words', () => {
    expect(plainText("**What's live** `npm test` ![image](x.png) and [a link](http://a)")).toBe(
      "What's live npm test image and a link"
    )
  })
})

describe('humanApproval', () => {
  it('says edit with the file name and keeps the raw text behind it', () => {
    expect(humanApproval('Edit e2e/conductor.spec.ts', 'Edit').line).toBe('Wants to edit e2e/conductor.spec.ts')
  })
  it('says what a script is for, skipping its setup', () => {
    const r = humanApproval("source ~/.nvm/nvm.sh; python3 - <<'E'\nprint(1)\nE", 'Bash')
    expect(r.line).toBe('Wants to run a Python script')
    expect(r.command).toContain('python3')
  })
})

describe('groupSessions', () => {
  it('groups by state (Done only when it reported finished, never for a mere summary), and filters by query', () => {
    const list = [
      s({ title: 'a', status: 'needs-you' }),
      s({ title: 'b', status: 'working' }),
      s({ title: 'c', summary: 'ok', state: 'done' }),
      s({ title: 'd', summary: 'I looked at it.' }),
      s({ title: 'w', state: 'waiting' }),
      s({ title: 'e', status: 'closed' })
    ]
    expect(groupSessions(list).map((g) => g.key)).toEqual([
      'needs-you',
      'working',
      'waiting',
      'done',
      'idle',
      'closed'
    ])
    expect(groupSessions(list, 'c').map((g) => g.key)).toEqual(['done'])
    // Stopped without a finished report: Stopped, never Done and never Waiting.
    expect(groupSessions(list, 'd').map((g) => g.key)).toEqual(['idle'])
  })
})

import { agentTopic, guessTopic } from './conductor'
describe('agentTopic', () => {
  const t = (title: string, icon?: string): string => agentTopic({ title, summary: '', icon })
  it('guesses from the title, ignoring the ticket key', () => {
    expect(t('WD-412 Campaign list crash')).toBe('bug')
    expect(t('WD-404 Downpayment flow')).toBe('backend')
    expect(t('Release notes')).toBe('release')
    expect(t('Creator Discovery')).toBe('research')
    expect(t('Something odd')).toBe('feature')
    expect(t('')).toBe('default')
    expect(t('New chat')).toBe('default')
  })
  it('lets the Conductor override, and ignores an unknown override', () => {
    expect(t('Fix the header', 'docs')).toBe('docs')
    expect(t('Fix the header', 'nonsense')).toBe('bug')
    expect(t('Fix the header', 'phone')).toBe('phone')
  })
})

/** Titles and the start of their briefs, as the Conductor wrote them on 2026-11-29. */
describe('guessTopic on real agents', () => {
  const cases: [string, string, string][] = [
    [
      'Agent status: stop marking unfinished as Done',
      "Bug in the Superagent desktop app's Conductor (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app; status logic in shared/conductor.ts, conductor-store.ts, the watcher that writes summaries/needs-you in conductor-tools.ts, and ConductorPanel grouping).",
      'bug'
    ],
    [
      'Right topic icon for each agent',
      "Bug in the Superagent desktop app's Conductor (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app): agent topic icons are often the neutral fallback when they shouldn't be.",
      'bug'
    ],
    [
      'Account switch on usage limit',
      'Bug in the Superagent desktop app (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app; read CLAUDE.md "Accounts and connectors", src/main/accounts.ts, the usage/limit detection',
      'bug'
    ],
    [
      'Fix broken Conductor styling',
      'URGENT regression in the Superagent desktop app (repo /Users/pungme/HOBBY/superagent/superagent-desktop, app/): the whole Conductor Agents list renders UNSTYLED: raw default grey HTML buttons',
      'bug'
    ],
    [
      'Release beta.80',
      'The user said "Yes, release beta.80". Cut the Superagent desktop beta 2.1.3-beta.80 from current origin/main',
      'release'
    ],
    [
      'Submit iOS build to TestFlight',
      'The user explicitly asked: "Release new TestFlight please". Build and submit a new TestFlight build of the iOS companion app (repo /Users/pungme/HOBBY/superagent/superagent-ios; read README.md',
      'release'
    ],
    [
      'Release next beta',
      'Cut the next beta of the Superagent desktop app, following superagent-desktop/CLAUDE.md "Releasing".',
      'release'
    ],
    [
      'UI/UX polish pass on every screen',
      'Do a full UI/UX polish pass of the Superagent desktop app (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app) on every page, because the user keeps finding misalignments one by one.',
      'design'
    ],
    [
      'Open agent shows it is one of many',
      'Design and build the look of an OPENED agent in the Superagent desktop app\'s Conductor (the inspector / "Live beside Conductor" pane: components/SessionInspector.tsx, ConductorPanel.tsx, CSS in assets/main.css',
      'design'
    ],
    [
      'Conductor message motion',
      "In the Superagent desktop app's Conductor view (ConductorPanel agents list with the spine/wires from the Conductor chat to each agent), make the user feel like a conductor: when the Conductor sends or instructs an agent the interaction animates",
      'design'
    ],
    [
      'WD-79 Creators discovery',
      'If i want to do something like this. what do i have to do. plan it please and tell me which repo i have to touch',
      'research'
    ],
    [
      'Why the campaign list is empty',
      'Investigate why advertisers see an empty campaign list on Ingenia test. Compare with dev.',
      'research'
    ],
    [
      'Keep Superagent lightweight on CPU',
      'Make the Superagent desktop app (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app; read CLAUDE.md "Performance notes", session-git.ts, the perf specs under e2e/perf) provably lightweight, so it is never the reason a Mac is busy.',
      'performance'
    ],
    [
      'iPhone transcript jumps on scroll-up',
      'In the iOS companion app (/Users/pungme/HOBBY/superagent/superagent-ios), the user reports that the conversation JUMPS when they scroll up to load older messages (the view moves, they lose their place).',
      'phone'
    ],
    [
      'Conductor on the iPhone app',
      'Bring the Conductor to the iOS companion app (repo: /Users/pungme/HOBBY/superagent/superagent-ios; read its PARITY.md, PLAN.md, README.md first',
      'phone'
    ],
    [
      'Verify main before next beta',
      'Independent verification of the desktop app on current origin/main (repo /Users/pungme/HOBBY/superagent/superagent-desktop, app/) before any beta is cut.',
      'test'
    ],
    [
      'analytics',
      'we have reliability score Aug vs Sep calculation somewhere can u check',
      'backend'
    ],
    [
      'Estimated progress per agent',
      'Feature for the Superagent desktop app\'s Conductor (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app): each agent shows an estimated progress, e.g. "56% done", on its card',
      'feature'
    ],
    [
      'Auto-clean old closed agents',
      'Build automatic cleanup of old finished Conductor agents in the Superagent desktop app',
      'feature'
    ],
    [
      'Sidebar shortcut clashes with 1Password',
      "Bug in the Superagent desktop app (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app): the shortcut ⌘\\ that collapses/expands the left sidebar (View menu item; see CLAUDE.md \"Conductor\" note about ⌘\\ and App.tsx 'cove:toggle-sidebar') never reaches Superagent for the user because 1Password's system-wide shortcut takes it.",
      'bug'
    ],
    [
      'Motion Design',
      "Prompt:  Make a dynamic 30-second motion graphics video that shows what an incredible motion designer you are, like it's your showreel for a résumé.",
      'design'
    ],
    [
      'Auto-continue stalled agents',
      'Build "Conductor keeps worker sessions going" in the Superagent desktop app (Conductor logic, not the sidebar/session-pane styling, which session #106 is doing; avoid touching components/Sidebar.tsx and the session inspector CSS).',
      'feature'
    ],
    [
      'Approval strip shows the command',
      'In the Superagent desktop app\'s Conductor chat (repo /Users/pungme/HOBBY/superagent/superagent-desktop/app; ConductorEscalations.tsx and any compact approval strips/cards in ConductorPanel, the compact agents column and the phone overview), an approval request reads only "Marketing #104 wants to run a command".',
      'feature'
    ],
    [
      'Show system notices differently',
      'In the Superagent desktop app\'s Conductor chat, messages that Superagent itself injects for the Conductor agent (they start with "[Superagent] ..." e.g. "[Superagent] The session \\"Conductor on the iPhone app\\" went idle and Conductor did not send it on.',
      'feature'
    ],
    [
      'Next/previous in image viewer',
      'In the Superagent desktop app, when you click an image in a chat it opens enlarged in the image viewer/lightbox, but you can only see that one picture. Verify it by hand.',
      'feature'
    ],
    ['Docs for the relay', 'Write the README for the relay setup and update the notes.', 'docs']
  ]
  for (const [title, brief, want] of cases)
    it(`${title} → ${want}`, () => expect(guessTopic(title, brief)).toBe(want))

  it('weights the brief over a word in its tail', () => {
    // "tests" in the last line of a feature brief does not make it a test agent.
    expect(
      guessTopic('Pinned chats', 'Add pinning to the chat list.\nUnit tests, typecheck and vitest.')
    ).toBe('feature')
  })
  it('ignores words inside paths and links', () => {
    expect(
      guessTopic('Board', 'Move it to https://x.dev/design/bug and /Users/a/release-notes/')
    ).toBe('feature')
  })
})

describe('orderAgents', () => {
  const list = [
    s({ title: 'idle old', updatedAt: 1 }),
    s({ title: 'work', status: 'working', updatedAt: 2 }),
    s({ title: 'ask', status: 'needs-you', updatedAt: 0 }),
    s({ title: 'idle new', updatedAt: 9 }),
    s({ title: 'gone', status: 'closed' })
  ]
  it('puts Needs you, then Working, then the rest by recency', () => {
    expect(orderAgents(list, 'active').map((x) => x.title)).toEqual([
      'ask',
      'work',
      'idle new',
      'idle old'
    ])
  })
  it('puts Ready to check right after Needs you, above Working, Waiting and Done (2026-12-17)', () => {
    const all = [
      s({ title: 'fin', status: 'idle', state: 'done', updatedAt: 9 }),
      s({ title: 'wait', status: 'idle', state: 'waiting', stateWhy: 'CI', updatedAt: 8 }),
      s({ title: 'soon', status: 'idle', state: 'later', updatedAt: 7 }),
      s({ title: 'work', status: 'working', updatedAt: 6 }),
      s({ title: 'check', status: 'idle', state: 'ready', updatedAt: 1 }),
      s({ title: 'ask', status: 'needs-you', state: 'needs-you', updatedAt: 0 })
    ]
    expect(orderAgents(all, 'active').map((x) => x.title)).toEqual([
      'ask',
      'check',
      'work',
      'soon',
      'wait',
      'fin'
    ])
    const g = [{ id: 'g1', name: 'Group', by: 'person', at: 1, members: [all[0].chatId, all[3].chatId] }]
    // Custom groups sit below Needs you and Ready to check: both wait on the person.
    expect(orderAgents(all, 'active', '', undefined, g as never).map((x) => x.title)).toEqual([
      'ask',
      'check',
      'work',
      'fin',
      'soon',
      'wait'
    ])
  })
  it('filters Needs you and Closed, and a search under All looks through everything', () => {
    expect(orderAgents(list, 'needs').map((x) => x.title)).toEqual(['ask'])
    expect(orderAgents(list, 'closed').map((x) => x.title)).toEqual(['gone'])
    expect(orderAgents(list, 'active', 'gon').map((x) => x.title)).toEqual(['gone'])
  })
  it('a search inside a segment stays inside it', () => {
    expect(orderAgents(list, 'stopped', 'idle').map((x) => x.title)).toEqual([
      'idle new',
      'idle old'
    ])
    expect(orderAgents(list, 'working', 'gon')).toEqual([])
    expect(orderAgents(list, 'stopped', 'new').map((x) => x.title)).toEqual(['idle new'])
  })
})

describe('agent filters', () => {
  const list = [
    s({ title: 'w1', status: 'working', state: 'working' }),
    s({ title: 'slot', status: 'idle', state: 'waiting', stateWhy: 'build slot' }),
    s({ title: 'slot2', status: 'idle', state: 'waiting', stateWhy: 'build slot' }),
    s({ title: 'ci', status: 'idle', state: 'waiting', stateWhy: 'CI' }),
    s({ title: 'old idle', status: 'idle' }),
    s({ title: 'ask', status: 'needs-you', state: 'needs-you' }),
    s({ title: 'soon', status: 'idle', state: 'later' }),
    s({ title: 'fin', status: 'idle', state: 'done' }),
    s({ title: 'gone', status: 'closed', state: 'closed' })
  ]
  it('counts each segment by the card state, All without Closed', () => {
    expect(filterCounts(list)).toEqual({
      active: 8,
      working: 1,
      later: 1,
      waiting: 3,
      ready: 0,
      needs: 1,
      done: 1,
      stopped: 1,
      closed: 1
    })
  })
  it('each segment shows just its state', () => {
    const t = (f: AgentFilter): string[] => orderAgents(list, f).map((x) => x.title)
    expect(t('working')).toEqual(['w1'])
    expect(t('needs')).toEqual(['ask'])
    expect(t('later')).toEqual(['soon'])
    expect(t('done')).toEqual(['fin'])
    expect(t('closed')).toEqual(['gone'])
    expect(t('waiting').sort()).toEqual(['ci', 'slot', 'slot2'])
    expect(t('stopped')).toEqual(['old idle'])
    expect(t('active')).not.toContain('gone')
  })
  it('a closed row never counts as another state', () => {
    const c = s({ status: 'closed', state: 'done' })
    expect(inFilter(c, 'closed')).toBe(true)
    expect(inFilter(c, 'done')).toBe(false)
    expect(inFilter(c, 'active')).toBe(false)
  })
  it('sums what Waiting waits on, most first', () => {
    expect(waitingReasons(list)).toBe('2 build slot · 1 CI')
  })
  it('knows its own keys', () => {
    expect(AGENT_FILTERS.map((f) => FILTER_LABEL[f])).toEqual([
      'All',
      'Working',
      'Later',
      'Waiting',
      'Ready to check',
      'Needs you',
      'Done',
      'Stopped',
      'Closed'
    ])
    expect(isAgentFilter('waiting')).toBe(true)
    expect(isAgentFilter('nope')).toBe(false)
  })
})

import { sameLine, dedupeParagraphs } from './conductor'
import { stepLine } from './chat-now'
describe('one line per source on a card', () => {
  const text = 'Prefix covered. Now the e2e spec.'
  it('sees the live line and the summary as the same line', () => {
    expect(sameLine(text, text)).toBe(true)
    expect(
      sameLine('prefix covered. now the e2e spec', '**Prefix covered.** Now the e2e spec!')
    ).toBe(true)
    expect(sameLine('Prefix covered', text)).toBe(true)
    expect(sameLine('Running the tests', text)).toBe(false)
    expect(sameLine('', text)).toBe(false)
  })
  it('a message that repeats itself is shown once', () => {
    expect(dedupeParagraphs(`${text}\n\n${text}`)).toBe(text)
    expect(dedupeParagraphs(`${text} ${text}`)).toBe(text)
    expect(dedupeParagraphs('A first.\n\nA second.')).toBe('A first.\n\nA second.')
  })
  it('the live line is the step, never the reply being written', () => {
    expect(stepLine([{ kind: 'user' }, { kind: 'say', text }])).toBeUndefined()
    expect(
      stepLine([
        { kind: 'user' },
        { kind: 'say', text },
        { kind: 'tool', verb: 'Bash', about: 'Run the e2e spec' }
      ])
    ).toBe('Run the e2e spec')
    expect(stepLine([{ kind: 'user' }, { kind: 'think' }])).toBe('Thinking')
  })
})

describe('a held agent (Queued)', () => {
  // 2026-12-21, "the queue doesnt show up here?": a held agent has never run, so its state is
  // Stopped; it was folded away below Done. It sorts right under Working and is not Stopped.
  const held = s({ chatId: 'held', status: 'idle', state: 'idle', queued: true, updatedAt: 1 })
  const working = s({ chatId: 'w', status: 'working', state: 'working', updatedAt: 2 })
  const waiting = s({ chatId: 'wt', status: 'idle', state: 'waiting', updatedAt: 3 })
  const done = s({ chatId: 'd', status: 'idle', state: 'done', updatedAt: 4 })
  const stopped = s({ chatId: 'st', status: 'idle', state: 'idle', updatedAt: 5 })

  it('sorts after Working and before Waiting, Done and Stopped', () => {
    const ids = orderAgents([stopped, done, waiting, held, working], 'active').map((x) => x.chatId)
    expect(ids).toEqual(['w', 'held', 'wt', 'd', 'st'])
  })

  it('sorts the same with custom groups', () => {
    const groups = [{ id: 'g', name: 'G', by: 'person' as const, at: 1, members: ['held', 'd'] }]
    const ids = orderAgents([stopped, done, waiting, held, working], 'active', '', undefined, groups).map(
      (x) => x.chatId
    )
    expect(ids.indexOf('held')).toBe(ids.indexOf('w') + 1)
  })

  it('is not counted as Stopped', () => {
    expect(inFilter(held, 'stopped')).toBe(false)
    expect(inFilter(stopped, 'stopped')).toBe(true)
    expect(filterCounts([held, stopped]).stopped).toBe(1)
    expect(filterCounts([held, stopped]).active).toBe(2)
  })
})
