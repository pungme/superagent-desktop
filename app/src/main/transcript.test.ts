import { describe, it, expect } from 'vitest'
import {
  TranscriptProjector,
  projectLegacyItems,
  toLegacyItems,
  toolDiff,
  taskInfo,
  conductorRoute,
  userDisplayText
} from './transcript'
import { markAnswers } from '../shared/progress-update'

const init = { type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-fable-5' }
const delta = (text: string): Record<string, unknown> => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }
})
const assistant = (content: Record<string, unknown>[], extra = {}): Record<string, unknown> => ({
  type: 'assistant',
  message: { id: 'msg-1', content, ...extra }
})

describe('TranscriptProjector', () => {
  it('turns init into a session event', () => {
    const p = new TranscriptProjector()
    expect(p.project(init).persist).toEqual([
      { kind: 'session', claudeSessionId: 'sess-1', model: 'claude-fable-5' }
    ])
  })

  const update = (thinking: string, extra = {}): Record<string, unknown> => ({
    ...assistant([{ type: 'thinking', thinking }]),
    narration_block_indexes: [0],
    thinking_display: 'updates',
    ...extra
  })
  const answer = (thinking: string): Record<string, unknown> => {
    const e = update(thinking)
    markAnswers(e)
    return e
  }

  it('an update that answers the person is words for the phone and the log; any other stays thinking', () => {
    const said = 'Omit cuts a shot from the schedule.\n\n'
    expect(new TranscriptProjector().project(answer(said)).persist).toEqual([{ kind: 'assistant', id: 'msg-1-0', text: said.trim() }])
    expect(new TranscriptProjector().project(update(said)).persist).toEqual([{ kind: 'thinking', id: 'msg-1-0', text: said }])
    const reasoning = assistant([{ type: 'thinking', thinking: said }])
    markAnswers(reasoning)
    expect(new TranscriptProjector().project(reasoning).persist[0].kind).toBe('thinking')
  })

  it('one message sent block by block: every update and the text keep a row of their own', () => {
    const p = new TranscriptProjector()
    const text = assistant([{ type: 'text', text: 'Third.' }])
    const rows = [answer('First.'), answer('Second.'), update('Aside.'), text, answer('First.'), text].flatMap((e) => p.project(e).persist)
    expect(rows.map((r) => (r as { text: string }).text)).toEqual(['First.', 'Second.', 'Aside.', 'Third.'])
    expect(new Set(rows.map((r) => (r as { id: string }).id)).size).toBe(4)
    expect(toLegacyItems(rows)).toHaveLength(4)
  })

  it('passes Codex model choices to companion devices', () => {
    const p = new TranscriptProjector()
    expect(
      p.project({
        ...init,
        models: [{ id: 'gpt-5.6-codex', label: 'GPT-5.6 Codex', hint: 'Best coding model' }]
      }).persist
    ).toEqual([
      {
        kind: 'session',
        claudeSessionId: 'sess-1',
        model: 'claude-fable-5',
        models: [{ id: 'gpt-5.6-codex', label: 'GPT-5.6 Codex', hint: 'Best coding model' }]
      }
    ])
  })

  it('streams deltas ephemerally and persists the final text once', () => {
    const p = new TranscriptProjector()
    expect(p.project(delta('Hel'))).toEqual({ persist: [], delta: 'Hel' })
    expect(p.project(delta('lo'))).toEqual({ persist: [], delta: 'lo' })
    const first = p.project(assistant([{ type: 'text', text: 'Hello' }]))
    expect(first.persist).toEqual([{ kind: 'assistant', id: 'msg-1-0', text: 'Hello' }])
    // The CLI may re-send the grown message; the block must not duplicate.
    const again = p.project(assistant([{ type: 'text', text: 'Hello' }]))
    expect(again.persist).toEqual([])
  })

  it('maps tool_use blocks to tool or diff events, once per tool id', () => {
    const p = new TranscriptProjector()
    const out = p.project(
      assistant([
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls   -la' } },
        {
          type: 'tool_use',
          id: 't2',
          name: 'Edit',
          input: { file_path: '/a/b/app.ts', old_string: 'x\ny\n', new_string: 'x\nz\n' }
        }
      ])
    ).persist
    expect(out).toEqual([
      { kind: 'tool', id: 't1', name: 'Bash', detail: 'ls -la' },
      { kind: 'diff', id: 't2', file: 'app.ts', hunks: [{ removed: ['y'], added: ['z'] }] }
    ])
    expect(
      p.project(assistant([{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }])).persist
    ).toEqual([])
  })

  it('names the session a Conductor routing call is about, beside the text it sent', () => {
    const n = 'mcp__cove-browser__conductor_send_to_session'
    expect(conductorRoute(n, { ticket: 107, text: 'x' })).toEqual({ ticket: 107 })
    expect(
      conductorRoute('mcp__a__conductor_spawn_session', { title: ' Fix header ', task: 't' })
    ).toEqual({
      title: 'Fix header'
    })
    expect(conductorRoute('Bash', { ticket: 1 })).toBeUndefined()
    const out = new TranscriptProjector().project(
      assistant([{ type: 'tool_use', id: 'c1', name: n, input: { ticket: 107, text: 'hi' } }])
    ).persist
    expect(out).toEqual([{ kind: 'tool', id: 'c1', name: n, detail: 'hi', route: { ticket: 107 } }])
  })

  it("carries a step's plain description beside the command", () => {
    const p = new TranscriptProjector()
    const out = p.project(
      assistant([
        {
          type: 'tool_use',
          id: 't1',
          name: 'Bash',
          input: { command: 'ls -la', description: '  List   files ' }
        },
        // A description that only repeats the detail adds nothing.
        { type: 'tool_use', id: 't2', name: 'Agent', input: { description: 'Find it' } }
      ])
    ).persist
    expect(out).toEqual([
      { kind: 'tool', id: 't1', name: 'Bash', detail: 'ls -la', about: 'List files' },
      { kind: 'tool', id: 't2', name: 'Agent', detail: 'Find it' }
    ])
  })

  it('reports tool results with a bounded summary', () => {
    const p = new TranscriptProjector()
    const out = p.project({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(1000), is_error: true }
        ]
      }
    }).persist
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ kind: 'tool_result', toolId: 't1', ok: false })
    expect((out[0] as { summary: string }).summary).toHaveLength(400)
  })

  it("keeps a long routing result's agent mark in its summary", () => {
    const p = new TranscriptProjector()
    const text = `Started "${'y'.repeat(900)}". [agent:abc-123]`
    const out = p.project({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] }
    }).persist
    const summary = (out[0] as { summary: string }).summary
    expect(summary).toHaveLength(400)
    expect(summary.endsWith(' [agent:abc-123]')).toBe(true)
  })

  it("a call that was cut never reads as the person's refusal, on the phone either", () => {
    const raw =
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
    const said = (content: string): unknown =>
      (new TranscriptProjector().project({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content, is_error: true }] }
      }).persist[0] as { summary?: string }).summary
    expect(said(raw)).toBe('It was stopped before it ran.')
    expect(said(`${raw} Correction to the text above: this call was stopped while running, not refused before it ran.`)).toBe('It was stopped while it ran.')
    expect(said('The user declined this action in Superagent.')).toBe('The user declined this action in Superagent.')
  })

  it('carries a screenshot tool_result as an image, bytes returned separately for keepThumbnails', () => {
    const p = new TranscriptProjector()
    const out = p.project({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: [
              { type: 'text', text: 'ok' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
            ]
          }
        ]
      }
    })
    expect(out.persist).toEqual([
      {
        kind: 'tool_result',
        toolId: 't1',
        ok: true,
        summary: 'ok\n',
        images: [{ mediaType: 'image/png', size: 3 }]
      }
    ])
    expect(out.images).toEqual([{ id: 't1', images: [{ mediaType: 'image/png', data: 'AAAA' }] }])
  })

  it('surfaces API errors as notices and ends the turn', () => {
    const p = new TranscriptProjector()
    const notice = p.project(
      assistant([{ type: 'text', text: 'You have hit your limit' }], { isApiErrorMessage: true })
    ).persist
    expect(notice).toEqual([{ kind: 'notice', text: 'You have hit your limit' }])
    const end = p.project({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      total_cost_usd: 0.12,
      usage: { input_tokens: 10, output_tokens: 5 }
    }).persist
    expect(end).toEqual([
      {
        kind: 'turn_end',
        ok: false,
        subtype: 'error_during_execution',
        costUsd: 0.12,
        tokens: 15,
        tokensNew: 15
      }
    ])
  })

  it('asks to retry after an error, but not after a refused sign-in, which is sent again by itself', () => {
    const said = (result: string): unknown =>
      new TranscriptProjector().project({ type: 'result', subtype: 'success', is_error: true, result }).persist[0]
    expect(said('Failed to authenticate. API Error: 401')).toEqual({
      kind: 'notice',
      text: "⚠ Your sign-in didn't go through. Your message is still in this conversation."
    })
    expect(said('Boom')).toEqual({
      kind: 'notice',
      text: '⚠ Boom Your message is still in this conversation. Check the error and retry.'
    })
  })

  it('records the new tokens apart from the cache re-reads', () => {
    const end = new TranscriptProjector().project({
      type: 'result',
      subtype: 'success',
      usage: {
        input_tokens: 4,
        cache_creation_input_tokens: 1000,
        cache_read_input_tokens: 96_000,
        output_tokens: 300
      }
    }).persist
    expect(end[0]).toMatchObject({ kind: 'turn_end', tokens: 97_304, tokensNew: 1304 })
  })
})

describe('legacy transcripts', () => {
  const items = [
    {
      kind: 'msg',
      msg: { id: 'u1', role: 'user', text: 'hi', images: ['data:image/png;base64,AAA'] }
    },
    { kind: 'msg', msg: { id: 'a1', role: 'assistant', text: 'hello' } },
    { kind: 'msg', msg: { id: 's1', role: 'assistant', text: 'resumed fresh', system: true } },
    { kind: 'tool', tool: { id: 't1', name: 'Read', detail: 'x.ts' } },
    { kind: 'diff', diff: { id: 't2', file: 'y.ts', hunks: [{ removed: [], added: ['a'] }] } },
    { kind: 'thinking', id: 'th1', text: 'hmm' }
  ] as Parameters<typeof projectLegacyItems>[0]

  it('projects every renderer item kind', () => {
    const out = projectLegacyItems(items)
    expect(out.map((e) => e.kind)).toEqual([
      'user',
      'assistant',
      'notice',
      'tool',
      'diff',
      'thinking'
    ])
    expect(out[0]).toMatchObject({ images: [{ mediaType: 'image/png' }] })
  })

  it('round-trips wire events back into items the desktop can render', () => {
    const back = toLegacyItems(projectLegacyItems(items))
    expect(back.map((i) => i.kind)).toEqual(['msg', 'msg', 'msg', 'tool', 'diff', 'thinking'])
    expect(back[2]).toMatchObject({ msg: { system: true, text: 'resumed fresh' } })
  })
})

describe('toolDiff', () => {
  it('handles Write and MultiEdit and ignores other tools', () => {
    expect(toolDiff('Write', 'w', { file_path: 'n.md', content: 'a\nb\n' })).toEqual({
      kind: 'diff',
      id: 'w',
      file: 'n.md',
      hunks: [{ removed: [], added: ['a', 'b'] }]
    })
    expect(
      toolDiff('MultiEdit', 'm', {
        file_path: 'z.ts',
        edits: [{ old_string: '1', new_string: '2' }]
      })
    ).toMatchObject({ hunks: [{ removed: ['1'], added: ['2'] }] })
    expect(toolDiff('Bash', 'b', { command: 'ls' })).toBeNull()
  })
})

describe('taskInfo', () => {
  it('lifts a TodoWrite list, a TaskCreate subject and a TaskUpdate status', () => {
    expect(
      taskInfo('TodoWrite', {
        todos: [
          { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' },
          { content: '', status: 'pending' },
          { activeForm: 'Shipping', status: 'completed' }
        ]
      })
    ).toEqual({
      todos: [
        { text: 'Write tests', status: 'in_progress' },
        { text: 'Shipping', status: 'completed' }
      ]
    })
    expect(
      taskInfo('TaskCreate', { subject: 'Fix login', description: 'The button 500s' })
    ).toEqual({
      subject: 'Fix login',
      description: 'The button 500s'
    })
    expect(taskInfo('TaskUpdate', { taskId: 3, status: 'completed' })).toEqual({
      taskId: '3',
      status: 'completed',
      subject: undefined
    })
    expect(taskInfo('Bash', { command: 'ls' })).toBeUndefined()
    expect(taskInfo('TodoWrite', { todos: [] })).toBeUndefined()
  })

  it('rides along on the tool event the projector emits', () => {
    const p = new TranscriptProjector()
    const { persist } = p.project({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 't1', name: 'TaskCreate', input: { subject: 'Ship it' } }]
      }
    })
    expect(persist[0]).toMatchObject({
      kind: 'tool',
      name: 'TaskCreate',
      task: { subject: 'Ship it' }
    })
  })
})

describe('userDisplayText', () => {
  it('drops the mid-turn course-correction wrapper the window adds', () => {
    const wrapped =
      '[The user sent this WHILE you are still working on the previous request. ' +
      'Treat it as a course-correction: pause at the next safe point, re-read it, and ' +
      'act on it now rather than finishing the earlier plan unchanged. If it changes ' +
      'what you should do, adjust; if it reorders priorities, follow the new order.]\n\n' +
      'please double check everything'
    expect(userDisplayText(wrapped)).toBe('please double check everything')
  })

  it('leaves an ordinary message alone, brackets of your own included', () => {
    expect(userDisplayText('ship it')).toBe('ship it')
    expect(userDisplayText('[note] ship it')).toBe('[note] ship it')
    const quoted = '> Replying to your earlier message:\n> "ok"\n\nyes'
    expect(userDisplayText(quoted)).toBe(quoted)
  })
})
