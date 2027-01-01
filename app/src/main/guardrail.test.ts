import { describe, it, expect, beforeEach } from 'vitest'
import {
  classifyTool,
  gateDecision,
  markTainted,
  clearTurn,
  promptSubmitted,
  trustTurn,
  isTainted,
  toolPreview
} from './guardrail'
import { continueMessage, mainContinueMessage } from '../shared/keep-until-done'
import { WATCH_MESSAGE_PREFIX } from '../shared/watch-message'

const S = 'sess-1'

beforeEach(() => {
  clearTurn(S)
  clearTurn('other')
})

describe('classifyTool', () => {
  it('flags the web-read tool as taint', () => {
    expect(classifyTool('mcp__cove-browser__browser_read_page')).toBe('taint')
  })
  it('flags machine-acting tools as gate', () => {
    for (const t of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
      expect(classifyTool(t)).toBe('gate')
  })
  it('gates sending a file from this Mac to a page, once a page has been read', () => {
    const upload = 'mcp__cove-browser__browser_upload_file'
    expect(classifyTool(upload)).toBe('gate')
    expect(gateDecision(S, upload)).toBe('allow')
    markTainted(S)
    expect(gateDecision(S, upload)).toBe('ask')
    expect(toolPreview(upload, { paths: ['/Users/me/notes.txt'] })).toContain('/Users/me/notes.txt')
    // Going to another site's frame is said on the card.
    expect(
      toolPreview(upload, { paths: ['/Users/me/notes.txt'], frame: 'up.example.com' })
    ).toMatch(/a frame from up\.example\.com[\s\S]*notes\.txt/)
    // The rest of the new browser tools act on the page, not on the machine.
    for (const t of ['select_option', 'scroll', 'hover', 'drag', 'dialog', 'back', 'reload'])
      expect(classifyTool(`mcp__cove-browser__browser_${t}`)).toBe('allow')
  })
  it('leaves read-only / unknown tools as allow', () => {
    for (const t of ['Read', 'Grep', 'Glob', 'mcp__cove-browser__browser_screenshot', 'TodoWrite'])
      expect(classifyTool(t)).toBe('allow')
  })
})

describe('gateDecision', () => {
  it('allows shell when the turn never read the web', () => {
    expect(gateDecision(S, 'Bash')).toBe('allow')
  })
  it('asks for shell once the turn is tainted', () => {
    markTainted(S)
    expect(gateDecision(S, 'Bash')).toBe('ask')
    expect(gateDecision(S, 'Write')).toBe('ask')
  })
  it('never gates read-only tools even when tainted', () => {
    markTainted(S)
    expect(gateDecision(S, 'Read')).toBe('allow')
    expect(gateDecision(S, 'mcp__cove-browser__browser_read_page')).toBe('allow')
  })
  it('stops asking after the user trusts the turn', () => {
    markTainted(S)
    expect(gateDecision(S, 'Bash')).toBe('ask')
    trustTurn(S)
    expect(gateDecision(S, 'Bash')).toBe('allow')
  })
  it('re-arms on a new turn (clearTurn)', () => {
    markTainted(S)
    trustTurn(S)
    clearTurn(S)
    expect(isTainted(S)).toBe(false)
    // A fresh turn that reads the web again must gate again.
    markTainted(S)
    expect(gateDecision(S, 'Bash')).toBe('ask')
  })
  it('keeps taint per-session — one session cannot gate another', () => {
    markTainted(S)
    expect(gateDecision('other', 'Bash')).toBe('allow')
  })
})

describe('toolPreview', () => {
  it('shows the shell command', () => {
    expect(toolPreview('Bash', { command: 'rm -rf /tmp/x' })).toBe('rm -rf /tmp/x')
  })
  it('shows a Monitor command whole, and says so when anything is cut (re-review, 2026-12-27)', () => {
    const cmd = 'tail -f log; ' + '#'.repeat(300) + '\nrm -rf build'
    expect(toolPreview('Monitor', { command: cmd })).toBe(`Monitor: ${cmd}`)
    expect(toolPreview('Monitor', { command: 'a'.repeat(20_000) + '; rm -rf x' })).toMatch(
      /10 more characters are not shown here\.$/
    )
    const cutBits: [string, unknown][] = [
      ['WebFetch', { url: 'https://example.com/' + 'a'.repeat(5000) }],
      ['mcp__cove-browser__mail_draft', { to: ['a@example.com'], subject: 's'.repeat(5000) }],
      [
        'mcp__cove-browser__mail_draft_many',
        { drafts: Array.from({ length: 200 }, (_, i) => ({ to: [`p${i}@example.com`], subject: 'Hello' })) }
      ]
    ]
    for (const [tool, input] of cutBits)
      expect(toolPreview(tool, input), tool).toMatch(/\d+ more characters are not shown here\.$/)
    const nine = Array.from({ length: 9 }, (_, i) => ({ to: [`p${i}@example.com`], subject: 'Hi' }))
    expect(toolPreview('mcp__cove-browser__mail_draft_many', { drafts: nine })).toContain('p8@example.com')
  })
  it('names the file for writes/edits', () => {
    expect(toolPreview('Write', { file_path: '/a/b.ts' })).toBe('Write /a/b.ts')
    expect(toolPreview('Edit', { file_path: '/a/b.ts' })).toBe('Edit /a/b.ts')
  })
  it('degrades gracefully on missing input', () => {
    expect(toolPreview('Bash', {})).toBe('(shell command)')
    expect(toolPreview('Bash', undefined)).toBe('(shell command)')
  })
})

it('treats mail metadata and bodies as untrusted and gates drafting after a read', () => {
  for (const name of ['accounts', 'search', 'read'])
    expect(classifyTool(`mcp__cove-browser__mail_${name}`)).toBe('taint')
  markTainted(S)
  expect(gateDecision(S, 'mcp__cove-browser__mail_draft')).toBe('ask')
})

describe('"Until done" sends the agent on after it read a page or a mail', () => {
  it('a command still asks: only a prompt that is not its own message ends the taint', () => {
    for (const text of [continueMessage('your last message says there is more to do'), mainContinueMessage('x', 2)]) {
      promptSubmitted(S, 'look at that page')
      markTainted(S)
      promptSubmitted(S, text)
      expect(gateDecision(S, 'Bash')).toBe('ask')
      promptSubmitted(S, 'go ahead with it')
      expect(gateDecision(S, 'Bash')).toBe('allow')
    }
  })
  it('"allow the rest of this turn" does not reach into the turn the mode starts', () => {
    markTainted(S)
    trustTurn(S)
    promptSubmitted(S, continueMessage('x'))
    expect(gateDecision(S, 'Bash')).toBe('ask')
  })
  it('a prompt with no readable text is a new turn, as before', () => {
    markTainted(S)
    promptSubmitted(S, undefined)
    expect(isTainted(S)).toBe(false)
  })
})

describe('a message from the Watch after a page or a mail was read (R2)', () => {
  it.each([WATCH_MESSAGE_PREFIX + 'carry on', 'A note in front.\n\n' + WATCH_MESSAGE_PREFIX + 'carry on'])('a command still asks', (text) => {
    markTainted(S)
    trustTurn(S)
    promptSubmitted(S, text)
    expect(gateDecision(S, 'Bash')).toBe('ask')
    promptSubmitted(S, 'carry on')
    expect(gateDecision(S, 'Bash')).toBe('allow')
  })
  it('nor does a notice in a turn the Watch started', () => {
    markTainted(S)
    promptSubmitted(S, '[Superagent] A job ended.', true)
    expect(gateDecision(S, 'Bash')).toBe('ask')
  })
})
