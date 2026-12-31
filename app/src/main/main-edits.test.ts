import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./store', () => ({ getDb: () => ({}), getChatIdBySession: (s: string) => ({ sMain: 'main', sWorker: 'worker' })[s] ?? null }))
vi.mock('./conductor-store', () => ({ conductorOfMain: (_: unknown, id: string) => (id === 'main' ? { workspaceId: 'w' } : null) }))

import { EventEmitter } from 'node:events'
import { mainEditNote, mainTurnOver, watchMainEdits } from './main-edits'

const edit = (session: string, f: string, more = {}): string =>
  mainEditNote({ session_id: session, tool_name: 'Edit', tool_input: { file_path: f }, ...more })

describe('a Conductor that keeps editing in one turn', () => {
  beforeEach(() => mainTurnOver('main'))

  it('is reminded once, at the third edit, and never blocked', () => {
    expect(edit('sMain', '/p/a.ts')).toBe('')
    expect(edit('sMain', '/p/b.ts')).toBe('')
    const out = JSON.parse(edit('sMain', '/p/c.ts')).hookSpecificOutput
    expect(out.hookEventName).toBe('PreToolUse')
    expect(out.additionalContext).toContain('/p/a.ts, /p/b.ts, /p/c.ts')
    expect(out).not.toHaveProperty('permissionDecision')
    expect(edit('sMain', '/p/d.ts')).toBe('')
  })
  it('counts each turn afresh', () => {
    edit('sMain', '/p/a.ts')
    edit('sMain', '/p/b.ts')
    mainTurnOver('main')
    expect(edit('sMain', '/p/c.ts')).toBe('')
  })
  it('a Stop ends the count: the process exits and no turn_end comes', () => {
    const bus = new EventEmitter()
    watchMainEdits(bus)
    for (const f of ['a', 'b', 'c', 'd']) edit('sMain', `/p/${f}.ts`)
    bus.emit('exit', { chatId: 'main', deliberate: true })
    expect(edit('sMain', '/p/a.ts') + edit('sMain', '/p/b.ts')).toBe('')
    expect(edit('sMain', '/p/c.ts')).toContain('3 file edits')
  })
  it('an agent, a helper inside the turn and an unknown session are left alone', () => {
    for (let i = 0; i < 5; i++) {
      expect(edit('sWorker', '/p/a.ts')).toBe('')
      expect(edit('sMain', '/p/a.ts', { agent_id: 'h' })).toBe('')
      expect(edit('nobody', '/p/a.ts')).toBe('')
    }
    expect(edit('sMain', '/p/a.ts')).toBe('')
  })
})
