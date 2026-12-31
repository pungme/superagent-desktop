import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The real hook server, asked as Claude Code and Antigravity ask it. Nothing here runs a command. */
const h = vi.hoisted(() => ({ cwd: '' }))
vi.mock('./util', async (real) => ({ ...(await real<object>()), broadcastToWindows: () => undefined }))
vi.mock('./store', () => ({
  tailChatEvents: () => [],
  tailChatTexts: () => [],
  getDb: () => ({}),
  kvGet: () => null,
  kvSet: () => undefined,
  getChatIdBySession: (s: string) => (s === 'S' ? 'chat' : null),
  getChat: (id: string) => (id === 'chat' ? { id, cwd: h.cwd, workspaceId: 'w' } : null),
  getChatProvider: () => 'claude'
}))
import { hookBus, resolveGate, startHookServer } from './hooks'
import { isTainted, markTainted } from './guardrail'
import { WATCH_MESSAGE_PREFIX } from '../shared/watch-message'
import { forgetWatchTurnsForTests, noteSend, orderFromMain } from './watch-turn'

type Card = { requestId: string; preview: string; kind: string; why?: string }
const cards: Card[] = []
let answer = false
let trustRest = false
let base = ''
beforeAll(async () => {
  h.cwd = mkdtempSync(join(tmpdir(), 'watch-gate-'))
  mkdirSync(join(h.cwd, '.git'))
  writeFileSync(join(h.cwd, '.git/HEAD'), 'ref: refs/heads/feature\n')
  writeFileSync(join(h.cwd, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }))
  hookBus.on('approval', (c: Card) => {
    cards.push(c)
    resolveGate(c.requestId, answer, trustRest, 'desktop')
  })
  base = await startHookServer()
})
beforeEach(() => {
  cards.length = 0
  answer = trustRest = false
  forgetWatchTurnsForTests()
})
const post = async (path: string, body: object): Promise<string> =>
  (await fetch(`${base}/${path}`, { method: 'POST', headers: { 'x-cove-workspace': 'w' }, body: JSON.stringify(body) })).text()
const claude = (command: string, tool = 'Bash'): Promise<string> =>
  post('PreToolUse', { session_id: 'S', tool_name: tool, tool_input: { command }, cwd: h.cwd })
const agy = (CommandLine: string, mode = 'bypassPermissions'): Promise<string> =>
  post(`AgyPreToolUse?mode=${mode}&chat=chat`, { conversationId: 'c', stepIdx: 1, toolCall: { name: 'run_command', args: { CommandLine } } })

describe('in a turn an Apple Watch message started', () => {
  beforeEach(() => noteSend('chat', { watch: true }))
  it('a release asks on the guard card with its own reason, and a no stops it', async () => {
    expect(await claude('git push origin main')).toContain('"permissionDecision":"deny"')
    expect(cards).toHaveLength(1)
    expect(cards[0].kind).toBe('guardrail')
    expect(cards[0].why).toContain('Apple Watch')
    expect(cards[0].preview).toMatch(/^# Started from your Apple Watch.*\n[\s\S]*git push origin main/)
  })
  it('a yes is for this one command, also when it was given for the turn', async () => {
    answer = trustRest = true
    markTainted('S')
    expect(await claude('npm publish')).toBe('')
    expect(await claude('npm publish')).toBe('')
    expect(cards).toHaveLength(2)
    // …and it did not wave through what the page may have planted.
    expect(await claude('ls')).toBe('')
    expect(cards).toHaveLength(3)
    expect(cards[2].why).toBeUndefined()
    await post('UserPromptSubmit', { session_id: 'S', prompt: WATCH_MESSAGE_PREFIX + 'carry on' })
    expect(isTainted('S')).toBe(true)
    forgetWatchTurnsForTests()
    await post('UserPromptSubmit', { session_id: 'S', prompt: 'mine' })
    expect(isTainted('S')).toBe(false)
  })
  it('ordinary work asks nothing', async () => {
    for (const c of ['ls', 'npm test', 'git commit -m "release notes"', 'git push', 'git merge origin/main']) expect([c, await claude(c)]).toEqual([c, ''])
    expect(cards).toEqual([])
  })
  it('sees a script written in the turn, and leaves an old one its clean-up', async () => {
    writeFileSync(join(h.cwd, 'new.sh'), 'rm -rf out\n')
    writeFileSync(join(h.cwd, 'old.sh'), 'rm -rf out\n')
    utimesSync(join(h.cwd, 'old.sh'), 1, 1)
    expect(await claude('bash new.sh')).toContain('deny')
    expect(cards).toHaveLength(1)
  })
  it('a second Watch message does not make the scripts of the first one old (X1)', async () => {
    writeFileSync(join(h.cwd, 'tidy.sh'), 'rm -rf build\n')
    await new Promise((r) => setTimeout(r, 30))
    noteSend('chat', { watch: true })
    expect(await claude('bash tidy.sh')).toContain('deny')
    orderFromMain('chat', 'chat') // a second brief
    noteSend('chat', { conductor: true })
    expect(await claude('bash tidy.sh')).toContain('deny')
    // The person's own words end it, and the next Watch message begins anew.
    noteSend('chat', { person: true })
    noteSend('chat', { watch: true })
    expect(await claude('bash tidy.sh')).toBe('')
  })
  it("asks for another program's tool that merges", async () => {
    expect(await claude('', 'mcp__github__merge_pull_request')).toContain('deny')
    expect(await claude('', 'mcp__github__list_releases')).toBe('')
    for (const t of ['mcp__vercel__promote', 'mcp__supabase__drop_table', 'mcp__github__push_files', 'RemoteTrigger'])
      expect([t, await claude('', t)]).toEqual([t, expect.stringContaining('deny')])
  })
  it('asks when it cannot read the command, and before another agent (W1, W4)', async () => {
    for (const c of ['$CMD origin main', 'f() { ls; }; f', 'claude -p "release it"', 'bash gone.sh']) {
      expect([c, await claude(c)]).toEqual([c, expect.stringContaining('deny')])
      expect([c, await agy(c)]).toEqual([c, expect.stringContaining('deny')])
    }
    writeFileSync(join(h.cwd, 'long.sh'), 'ls\n'.repeat(140_000))
    expect(await claude('bash long.sh')).toContain('deny')
  })
  it('asks Antigravity the same, and a yes does not lift plan mode', async () => {
    expect(await agy('git push origin main')).toContain('deny')
    answer = true
    expect(JSON.parse(await agy('git push origin main'))).toEqual({ decision: 'allow' })
    expect(await agy('git push origin main', 'plan')).toContain('deny')
    expect(await agy('npm test')).toContain('allow')
    expect(cards).toHaveLength(3)
  })
})

it('asks nothing in any other turn', async () => {
  for (const c of ['git push origin main', '$CMD x', 'f() { ls; }; f', 'claude -p x']) expect([c, await claude(c)]).toEqual([c, ''])
  expect(await claude('', 'RemoteTrigger')).toBe('')
  noteSend('chat', { watch: true })
  noteSend('chat', { person: true })
  expect(await claude('git push origin main')).toBe('')
  expect(cards).toEqual([])
})
