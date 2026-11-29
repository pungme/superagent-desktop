import { describe, it, expect, vi } from 'vitest'

/** The inspector's steps: a tool call and its result are one row, output is text, errors are flagged. */
const events = vi.hoisted(() => ({ list: [] as object[] }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./session-git', () => ({
  cachedGit: () => ({}),
  freshGit: async () => ({}),
  forgetGit: () => undefined,
  setGitUpdateHandler: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./prompts', () => ({ setConductorProbe: () => undefined }))
vi.mock('./store', () => ({
  getDb: () => null,
  tailChatEvents: () => events.list.map((d) => ({ data: JSON.stringify(d) }))
}))

const { sessionMessages } = await import('./conductor-tools')

describe('sessionMessages steps', () => {
  it('pairs a result with its tool, strips binary, keeps one line to show and the rest to expand', () => {
    events.list = [
      { kind: 'tool', id: 't1', name: 'Bash', detail: 'ls -la', about: 'List files' },
      {
        kind: 'tool_result',
        toolId: 't1',
        ok: true,
        summary: 'a\n\u0000\u001fb\n' + 'x'.repeat(9000)
      },
      { kind: 'tool', id: 't2', name: 'Bash', detail: 'false' },
      { kind: 'tool_result', toolId: 't2', ok: false, summary: 'boom' },
      { kind: 'diff', id: 'd', file: 'a.ts', hunks: [{ removed: ['x'], added: ['y'] }] },
      { kind: 'thinking', text: 'hmm' },
      { kind: 'tool_result', toolId: 'gone', ok: false, summary: 'orphan' }
    ]
    const m = sessionMessages('c')
    expect(m).toHaveLength(5)
    expect(m[0]).toMatchObject({
      role: 'tool',
      name: 'Bash',
      text: 'Bash List files',
      detail: 'ls -la'
    })
    // eslint-disable-next-line no-control-regex
    expect(m[0].result).not.toMatch(/[\u0000-\u0008\u001f]/)
    expect(m[0].result!.length).toBeLessThanOrEqual(3000)
    expect(m[1]).toMatchObject({ failed: true, result: 'boom' })
    expect(m[2]).toMatchObject({ step: 'diff', text: 'Edit a.ts', result: '- x\n+ y' })
    expect(m[3]).toMatchObject({ step: 'thinking', text: 'Thinking hmm' })
    expect(m[4]).toMatchObject({ failed: true, text: 'failed: orphan' })
  })
})
