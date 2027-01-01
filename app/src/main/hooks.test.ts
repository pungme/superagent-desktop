import { describe, it, expect } from 'vitest'
import {
  everyToolHook,
  mergeCoveHooks,
  removeCoveHooks,
  backgroundCapBeforeTool,
  setBackgroundCountProbe
} from './hooks'
import { UNTRUSTED_READ_TOOLS } from './guardrail'
import { MAX_BACKGROUND_TASKS } from '../shared/bg-tasks'

const SCRIPT = '/Users/x/Library/Application Support/SuperAgent/cove-hook.sh'

it('Ship check’s conversation is asked about every tool, once each', () => {
  const [mine] = everyToolHook(SCRIPT, 'darwin').PreToolUse as { matcher: string }[]
  const [all] = mergeCoveHooks({}, SCRIPT, 'darwin').hooks!.PreToolUse as { matcher: string }[]
  // How Claude Code reads a matcher: a name or names between bars are exact, anything else is searched for.
  const hears = (m: string, t: string): boolean => new RegExp(m === all.matcher ? `^(?:${m})$` : m).test(t)
  for (const t of ['Bash', 'Read', 'Monitor', 'WebFetch', 'WebSearch', 'Task', 'Skill', 'mcp__claude_ai_Gmail__send', 'mcp__cove-browser__ship_look', 'mcp__cove-browser__browser_click', 'SomethingNew'])
    expect([hears(mine.matcher, t), hears(all.matcher, t)].filter(Boolean), t).toHaveLength(1)
})

describe('mergeCoveHooks', () => {
  it('adds all events to an empty settings object', () => {
    const out = mergeCoveHooks({}, SCRIPT, 'darwin')
    expect(Object.keys(out.hooks!)).toEqual([
      'SessionStart',
      'UserPromptSubmit',
      'Notification',
      'Stop',
      'SubagentStop',
      'PreToolUse',
      'PermissionRequest'
    ])
  })

  it('installs the PreToolUse gate with a matcher and stays idempotent', () => {
    const out = mergeCoveHooks({}, SCRIPT, 'darwin')
    const pre = out.hooks!.PreToolUse as Array<{ matcher?: string; hooks: unknown[] }>
    expect(pre).toHaveLength(1)
    // Gates the machine-acting tools and the web-read tool that taints the turn.
    expect(pre[0].matcher).toContain('Bash')
    // Search too, for a chat whose repos are links it would pass over.
    for (const tool of ['Grep', 'Glob', 'Edit'])
      expect(new RegExp(`^(?:${pre[0].matcher})$`).test(tool)).toBe(true)
    for (const op of ['accounts', 'search', 'read', 'draft'])
      expect(new RegExp(pre[0].matcher!).test(`mcp__cove-browser__mail_${op}`)).toBe(true)
    expect(pre[0].matcher).toContain('mcp__cove-browser__browser_read_page')
    expect(
      new RegExp(`^(?:${pre[0].matcher})$`).test('mcp__cove-browser__browser_upload_file')
    ).toBe(true)
    // What an invoices agent reads of a stranger's page marks the turn: classified alone, the hook never ran for it (#883).
    const readers = [...UNTRUSTED_READ_TOOLS].filter((t) => t.includes('__invoices_'))
    expect(readers).toEqual(expect.arrayContaining(['mcp__cove-browser__invoices_look', 'mcp__cove-browser__invoices_open']))
    for (const tool of UNTRUSTED_READ_TOOLS) expect(new RegExp(`^(?:${pre[0].matcher})$`).test(tool), tool).toBe(true)
    // Its other tools are not in it.
    for (const tool of ['invoices_finish', 'invoices_openx', 'browser_click']) expect(new RegExp(`^(?:${pre[0].matcher})$`).test(`mcp__cove-browser__${tool}`), tool).toBe(false)
    // Running twice must not duplicate it.
    const twice = mergeCoveHooks(out, SCRIPT, 'darwin')
    expect((twice.hooks!.PreToolUse as unknown[]).length).toBe(1)
  })

  it('registers the Ask-mode PermissionRequest hook with a long timeout', () => {
    const out = mergeCoveHooks({}, '/x/cove-hook.sh', 'darwin')
    const entries = out.hooks!.PermissionRequest as {
      hooks: { command: string; timeout: number }[]
    }[]
    expect(entries).toHaveLength(1)
    expect(entries[0].hooks[0].command).toBe("sh '/x/cove-hook.sh' PermissionRequest 1790")
    expect(entries[0].hooks[0].timeout).toBe(3580)
  })

  it("preserves the user's existing hooks on the same event", () => {
    const existing = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] }
    }
    const out = mergeCoveHooks(existing, SCRIPT, 'darwin')
    const stop = JSON.stringify(out.hooks!.Stop)
    expect(stop).toContain('echo mine')
    expect(stop).toContain('cove-hook.sh')
    expect((out.hooks!.Stop as unknown[]).length).toBe(2)
  })

  it('is idempotent — running twice does not duplicate Superagent entries', () => {
    const once = mergeCoveHooks({}, SCRIPT, 'darwin')
    const twice = mergeCoveHooks(once, SCRIPT, 'darwin')
    expect((twice.hooks!.Stop as unknown[]).length).toBe(1)
  })

  it('preserves unrelated top-level settings keys', () => {
    const out = mergeCoveHooks({ model: 'opus', theme: 'dark' }, SCRIPT, 'darwin')
    expect(out.model).toBe('opus')
    expect(out.theme).toBe('dark')
  })

  it('quotes the script path so spaces (Application Support) do not break the shell', () => {
    const out = mergeCoveHooks({}, SCRIPT, 'darwin')
    const cmd = (out.hooks!.Stop as { hooks: { command: string }[] }[])[0].hooks[0].command
    // The path has a space; it must be quoted.
    expect(cmd).toContain(`'${SCRIPT}'`)
    expect(cmd).toBe(`sh '${SCRIPT}' Stop`)
  })
})

describe('removeCoveHooks', () => {
  it('round-trips: merge then remove leaves the original user hooks', () => {
    const original = {
      model: 'opus',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] }
    }
    const merged = mergeCoveHooks(original, SCRIPT, 'darwin')
    const restored = removeCoveHooks(merged)
    expect(restored.hooks!.Stop).toEqual(original.hooks.Stop)
    expect(restored.model).toBe('opus')
  })

  it('drops event arrays that become empty', () => {
    const merged = mergeCoveHooks({}, SCRIPT, 'darwin')
    const restored = removeCoveHooks(merged)
    expect(restored.hooks).toEqual({})
  })

  it('passes through an unexpected non-array hook value instead of dropping it', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: `sh '${SCRIPT}' Stop` }] }],
        // A shape Superagent doesn't produce — must survive an uninstall untouched.
        Custom: { weird: true }
      }
    } as unknown as Parameters<typeof removeCoveHooks>[0]
    const restored = removeCoveHooks(settings)
    expect((restored.hooks as Record<string, unknown>).Custom).toEqual({ weird: true })
    // The Superagent-only Stop entry is still stripped (array becomes empty → dropped).
    expect(restored.hooks!.Stop).toBeUndefined()
  })
})

describe('the background task cap in the PreToolUse hook', () => {
  it('gates Monitor, so a new one can be refused', () => {
    const out = mergeCoveHooks({}, SCRIPT, 'darwin')
    const pre = out.hooks!.PreToolUse as Array<{ matcher?: string }>
    expect(new RegExp(`^(?:${pre[0].matcher})$`).test('Monitor')).toBe(true)
  })

  it('denies a new background Bash or Monitor when the chat is full, by the chat count', () => {
    const counts: Record<string, number> = { full: MAX_BACKGROUND_TASKS, roomy: 1 }
    setBackgroundCountProbe((id) => counts[id] ?? 0)
    const bg = { command: 'gh run watch', run_in_background: true }
    expect(backgroundCapBeforeTool('Bash', bg, 'full')).toContain('TaskStop')
    expect(backgroundCapBeforeTool('Monitor', { command: 'x' }, 'full')).toContain(
      `already have ${MAX_BACKGROUND_TASKS}`
    )
    expect(backgroundCapBeforeTool('Bash', bg, 'roomy')).toBeNull()
    expect(backgroundCapBeforeTool('Bash', { command: 'ls' }, 'full')).toBeNull()
    expect(backgroundCapBeforeTool('Bash', bg, null)).toBeNull()
  })
})
