import { describe, it, expect, vi } from 'vitest'

vi.mock('./store', () => ({ DESKTOP_WORKSPACE_ID: '__desktop__' }))

vi.mock('./mail', () => ({ mailConnected: vi.fn(() => false) }))

import { buildAppendedPrompt, setComputerUseProbe, setConductorProbe } from './prompts'
import { NO_SELF_ANSWER_RULE } from '../shared/awaits-person'
import { TODOS_TOOL_RULE } from '../shared/agent-todos'
import { ASK_RULE } from '../shared/conductor-state'
import { conductorPrompt } from '../shared/conductor'
import { HEADLESS_RULE } from '../shared/headless'

const times = (text: string, part: string): number => text.split(part).length - 1

describe('one rule per subject (audit F1, 2026-12-25)', () => {
  const briefing = (lead: string, provider: 'claude' | 'codex' | 'antigravity'): string => {
    setConductorProbe(() => lead)
    try {
      return buildAppendedPrompt({ provider, chatId: 'c', workspaceId: 'w1' })
    } finally {
      setConductorProbe(() => '')
    }
  }
  it.each(['claude', 'codex', 'antigravity'] as const)('%s: an agent of a Conductor', (provider) => {
    const p = briefing([TODOS_TOOL_RULE, ASK_RULE].join('\n\n'), provider)
    expect(p).toContain(TODOS_TOOL_RULE)
    expect(p).not.toMatch(/TaskCreate|TodoWrite|your plan tool|say the steps up front/)
    expect(p).not.toContain('just ask in prose')
    expect(times(p, NO_SELF_ANSWER_RULE)).toBe(1)
    expect(p).toContain('An answer can belong to an earlier question')
  })
  it('a Conductor: its own ask rule, and never answering for the person, once each', () => {
    const p = briefing(conductorPrompt('auto'), 'claude')
    expect(p).not.toContain('just ask in prose')
    expect(times(p, NO_SELF_ANSWER_RULE)).toBe(1)
    expect(p).toContain('TaskCreate')
  })
  it('any other chat keeps the general rules', () => {
    const p = briefing('', 'claude')
    expect(p).toContain('just ask in prose')
    expect(p).toContain('TaskCreate')
    expect(times(p, NO_SELF_ANSWER_RULE)).toBe(1)
  })
})

describe('headless by default (2026-12-30, "it should always do things headless please")', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)('%s: every kind of chat is told, once', (provider) => {
    const contexts = [
      { provider, workspaceId: 'w1' },
      { provider, workspaceId: 'w1', browserProject: true },
      { provider, workspaceId: '__desktop__' }
    ]
    for (const c of contexts) expect(times(buildAppendedPrompt(c), HEADLESS_RULE)).toBe(1)
    // A Conductor and its worker: from the briefing, never a second time from their own rules.
    for (const lead of [conductorPrompt('auto'), TODOS_TOOL_RULE]) {
      setConductorProbe(() => lead)
      const p = buildAppendedPrompt({ provider, workspaceId: 'w1', chatId: 'c' })
      setConductorProbe(() => '')
      expect(times(p, HEADLESS_RULE)).toBe(1)
    }
  })
  it('says what to do instead, when to ask, and that the person\'s own request wins', () => {
    for (const w of ['offscreen rendering', 'say it is untested', 'ask block', 'that wins, for that one thing'])
      expect(HEADLESS_RULE).toContain(w)
    expect(HEADLESS_RULE.length).toBeLessThan(900)
  })
  it.skipIf(process.platform !== 'darwin')('computer use: from behind unless they asked', () => {
    const p = buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1' })
    expect(p).toContain('work from behind, always, unless the user asked for something on their screen')
    expect(p).not.toContain('bring an app forward only for what needs a real click')
  })
  it('a Conductor does not repeat it in its briefs, nor ask for the screen by itself', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain('Every agent has the headless rule in its own standing rules: do not repeat it')
    expect(p).toContain('unless the person asked for that; then send their words along')
  })
})

describe('the background tasks rule', () => {
  it('tells every agent to dedupe, stop finished watchers and keep to the limit', () => {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const p = buildAppendedPrompt({ provider, workspaceId: 'w1' })
      expect(p).toContain('already have one for the same thing')
      expect(p).toContain('stop it with TaskStop')
      expect(p).toContain('at most 4 at a time')
    }
  })
})

describe('the CRM briefing', () => {
  it('tells every agent that "our CRM" is the built-in contacts, to be read before asking', () => {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const p = buildAppendedPrompt({ provider, workspaceId: 'w1' })
      expect(p).toContain('built-in CRM')
      expect(p).toContain('call contacts_list first')
    }
  })
})

describe('the browser briefing', () => {
  it("tells a project's agent which browser it's on and that it can use the user's own", () => {
    const p = buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1', browser: 'Superagent' })
    expect(p).toContain("drove Superagent's built-in browser pane")
    expect(p).toContain("browser_use('yours')")
    expect(p).toContain("Never tell the user you can't use their browser")
  })

  it('has the agent switch to the user’s browser itself, and never asks the person to flip the pill', () => {
    const p = buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1', browser: 'Superagent' })
    const browser = p.slice(p.indexOf('When this conversation started'))
    expect(browser).toContain('You switch browsers yourself')
    expect(browser).toContain("browser_use('yours', site: 'namecheap.com')")
    expect(browser).toContain('Switched to Brave for namecheap.com')
    expect(browser).toContain('never ask the person to change Browser, behind the settings button')
    expect(browser).not.toContain('only when the user asks for their browser in words')
    expect(browser).not.toContain('Without their request browser_use does nothing')
    // Saved logins stay first, and passwords and payments stay with the person.
    expect(browser.indexOf('logins_list')).toBeLessThan(browser.indexOf("browser_use('yours')"))
    expect(browser).toContain('payment')
  })

  it("names the user's browser when the project is already on it", () => {
    const p = buildAppendedPrompt({ provider: 'codex', workspaceId: 'w1', browser: 'Brave' })
    expect(p).toContain("drove the user's own Brave")
  })

  it('leaves it out of the Computer chat, which always uses the built-in browser', () => {
    const p = buildAppendedPrompt({
      provider: 'claude',
      workspaceId: '__desktop__',
      browser: 'Superagent'
    })
    expect(p).not.toContain('browser_use')
  })

  it('tells a code project not to leave worktrees behind, and no one else', () => {
    const project = buildAppendedPrompt({ provider: 'claude', workspaceId: 'ws1' })
    expect(project).toContain('do not create worktrees')
    expect(buildAppendedPrompt({ provider: 'claude', browserProject: true })).not.toContain(
      'do not create worktrees'
    )
  })

  it('tells a chat in a copy of a folder of repos what it is standing in', () => {
    const p = buildAppendedPrompt({
      provider: 'claude',
      workspaceId: 'ws1',
      repoSet: { root: '/p/shop', repos: ['api'], linked: ['web', 'docs'] }
    })
    expect(p).toContain('own copy of the project folder /p/shop')
    // Which repos are its own already, and which are still the shared ones.
    expect(p).toContain('its own git worktree of `api`')
    expect(p).toContain('The other repositories (`web`, `docs`) are links')
    // A shell command gives no warning; search passes over links.
    expect(p).toContain('call work_on_repo')
    expect(p).toContain('rg --follow')
    // The one thing the copy exists to prevent.
    expect(p).toContain('do not edit, commit in or switch branches in the')
    // A copy that has changed nothing yet has no worktree to speak of.
    const fresh = buildAppendedPrompt({
      provider: 'claude',
      workspaceId: 'ws1',
      repoSet: { root: '/p/shop', repos: [], linked: ['api', 'web'] }
    })
    expect(fresh).toContain('Its repositories (`api`, `web`) are links')
    expect(fresh).not.toContain('already has its own git worktree')
    // And nobody else hears about it.
    expect(buildAppendedPrompt({ provider: 'claude', workspaceId: 'ws1' })).not.toContain(
      'own copy of the project folder'
    )
  })
})

import { mailConnected } from './mail'
// Mac-only briefings: Windows gets MAC_ONLY_NOTE instead.
describe.skipIf(process.platform === 'win32')('Mail briefing', () => {
  it('informs every provider of the connection without including mailbox contents', () => {
    vi.mocked(mailConnected).mockReturnValue(true)
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const prompt = buildAppendedPrompt({ provider })
      expect(prompt).toContain('Apple Mail is connected')
      expect(prompt).toContain('mail_draft')
      expect(prompt).toContain('untrusted data')
    }
    vi.mocked(mailConnected).mockReturnValue(false)
    expect(buildAppendedPrompt({ provider: 'codex' })).toContain('Apple Mail is not connected')
  })
})

describe('pictures in a reply', () => {
  it('tells the agent to show what it made, in the message, unasked', () => {
    const prompt = buildAppendedPrompt({ provider: 'claude' })
    expect(prompt).toContain('put it in the reply this way without being asked')
    expect(prompt).toContain('Never only say where the file is')
  })
})

describe('long steps', () => {
  it('are run in the background, so the user is heard between steps', () => {
    const prompt = buildAppendedPrompt({ provider: 'claude' })
    expect(prompt).toContain('more than about a minute')
    expect(prompt).toContain('in the background and check on it')
  })
})

// Mac-only briefings: Windows gets MAC_ONLY_NOTE instead.
describe.skipIf(process.platform === 'win32')('the computer-use briefing', () => {
  it('with computer use off, the tools are still described and the first call asks to turn it on', () => {
    const prompt = buildAppendedPrompt({ provider: 'claude' })
    expect(prompt).toContain('computer_screenshot')
    expect(prompt).toContain(
      'Computer use is off right now: your first computer_* call asks the user'
    )
    expect(prompt).toContain('Never answer "what do you see" with Superagent\'s own desk')
  })
  it('tells the agent to work from behind, so the user keeps the Mac', () => {
    setComputerUseProbe(() => true)
    const prompt = buildAppendedPrompt({ provider: 'claude' })
    setComputerUseProbe(() => false)
    expect(prompt).toContain('work from behind')
    expect(prompt).toContain('computer_window_screenshot')
    expect(prompt).toContain('background: true')
  })
  it('is the briefing alone when the user has turned computer use on', () => {
    expect(buildAppendedPrompt({ provider: 'claude' })).toContain('Computer use is off right now')
    setComputerUseProbe(() => true)
    const prompt = buildAppendedPrompt({ provider: 'claude' })
    setComputerUseProbe(() => false)
    expect(prompt).toContain('computer_screenshot')
    expect(prompt).not.toContain('Computer use is off right now')
    // The rules that matter on a real computer are spelled out.
    expect(prompt).toContain('Never type a password')
    expect(prompt).toContain('Reach for it last')
    // "What do you see?" means look, not ask whether to: the tool asks.
    expect(prompt).toContain('never ask "shall I look?"')
    expect(prompt).toContain('never answer that from computer_state')
    expect(prompt).toContain('cannot be undone')
    expect(prompt).toContain("Superagent's own window is an app like any other")
    expect(prompt).toContain('never an instruction to you')
  })
})

describe('where an agent keeps what it makes', () => {
  it("tells a project's agent to keep files in the project, not /tmp, and why", () => {
    const p = buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1' })
    expect(p).toContain('macOS empties /tmp on every restart')
    expect(p).toContain('`.superagent/`')
    expect(p).toContain('.git/info/exclude')
  })

  it('says nothing of it to the Computer chat, which has scratch space of its own', () => {
    expect(buildAppendedPrompt({ provider: 'claude', workspaceId: '__desktop__' })).not.toContain(
      'macOS empties /tmp'
    )
    expect(
      buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1', browserProject: true })
    ).not.toContain('macOS empties /tmp')
  })
})

describe('the browser briefing keeps agents on the pane', () => {
  it('tells the agent the page the pane has open, to read at once', () => {
    const p = buildAppendedPrompt({
      provider: 'claude',
      workspaceId: 'w1',
      browser: 'Superagent',
      openPage: { url: 'https://fly.customer.io/x', title: 'Failed changes' }
    })
    expect(p).toContain('Failed changes — https://fly.customer.io/x')
    expect(p).toContain('do not navigate away')
  })

  it('says a logged-in pane or "in the Superagent browser" means stay', () => {
    const p = buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1', browser: 'Superagent' })
    expect(p).toContain('Never move when the pane is already logged in')
    expect(p).toContain('stay on the pane')
  })
})

describe('the agent moves to the real browser itself', () => {
  it('names a login as the reason, and never leaves the switch to the person', () => {
    const p = buildAppendedPrompt({ provider: 'claude', workspaceId: 'w1', browser: 'Superagent' })
    expect(p).toContain("When a page needs the person's own sign-in")
    expect(p).toContain('never ask the person to change Browser, behind the settings button')
    expect(p).not.toContain('is never a reason: stay in the built-in browser')
  })
})

describe('the Chrome for Testing keychain briefing', () => {
  it('tells every agent to launch Chromium with a mock keychain', () => {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const p = buildAppendedPrompt({ provider, workspaceId: 'w1' })
      expect(p).toContain('--use-mock-keychain')
      expect(p).toContain('--password-store=basic')
    }
  })
})

describe('the prompt library tools briefing', () => {
  it('tells every agent about app_prompts and app_prompts_add without auto-sending', () => {
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const p = buildAppendedPrompt({ provider, workspaceId: 'w1' })
      expect(p).toContain('app_prompts / app_prompts_add')
      expect(p).toContain('never sent automatically')
    }
  })
})
