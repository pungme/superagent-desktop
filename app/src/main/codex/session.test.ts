import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import type { AgentBackend, SessionHost } from '../agent-backend'
import { TranscriptProjector } from '../transcript'

const state = vi.hoisted(() => ({
  clients: [] as any[],
  models: [{ id: 'gpt-test', isDefault: true, label: 'Codex', hint: '' }],
  resumeError: null as Error | null
}))
vi.mock('electron', () => ({ app: { getVersion: () => 'test' } }))
vi.mock('../external-browser', () => ({
  browserFor: () => '',
  browserScope: () => '',
  browserName: () => ''
}))
vi.mock('../accounts', () => ({ limitFromCodexRateLimits: () => null, limitFromEvent: () => null }))
vi.mock('../prompts', () => ({ buildAppendedPrompt: () => '' }))
vi.mock('../chat-browser-tabs', () => ({ paneOpenPage: () => null }))
vi.mock('../repo-set', () => ({ describeRepoSet: () => '' }))
vi.mock('../mcp', () => ({ workspaceMcpUrl: () => '' }))
vi.mock('../hooks', () => ({ requestApproval: vi.fn(), reportAgentLifecycle: vi.fn() }))
vi.mock('../computer-guard', () => ({ computerShellVerdict: () => null }))
vi.mock('./exec', () => ({ codexExec: vi.fn() }))
vi.mock('./model-cache', () => ({ rememberCodexModels: vi.fn() }))
vi.mock('./client', () => ({
  CodexClient: class extends EventEmitter {
    alive = true
    start = vi.fn(async () => {})
    modelList = vi.fn(async () => state.models)
    threadResume = vi.fn(async () => {
      if (state.resumeError) throw state.resumeError
      return 'original-thread'
    })
    threadStart = vi.fn(async () => 'new-thread')
    request = vi.fn(async () => ({ data: [] }))
    turnStart = vi.fn(async () => 'turn-1')
    turnSteer = vi.fn(async () => {})
    stop = vi.fn()
    constructor() {
      super()
      state.clients.push(this)
    }
  }
}))
import { startCodexSession } from './session'

function run(model?: string) {
  const events: Record<string, unknown>[] = []
  let backend: AgentBackend
  const host: SessionHost = {
    ready: (b) => {
      backend = b
    },
    event: (e) => events.push(e),
    stderr: vi.fn(),
    exit: vi.fn(),
    resumeLost: vi.fn(),
    limit: vi.fn()
  }
  startCodexSession(
    { provider: 'codex', resumeSessionId: 'original-thread', model },
    { env: {} },
    host
  )
  // The actual phone send arrives while model/list and thread/resume are pending.
  backend!.send('Why are you not answering? Keep the iOS TestFlight request.', [], ['/image.png'])
  return { client: state.clients.at(-1), events, host }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  state.clients = []
  state.models = [{ id: 'gpt-test', isDefault: true, label: 'Codex', hint: '' }]
  state.resumeError = null
})

describe('Codex recovery after a provider/model switch', () => {
  it.each([undefined, 'fable', 'claude-fable-5-1'])(
    'pins a Codex model before resuming %s and keeps history and pending input',
    async (model) => {
      const { client, host } = run(model)
      await settle()
      expect(client.threadResume).toHaveBeenCalledWith(
        'original-thread',
        expect.objectContaining({ model: 'gpt-test' })
      )
      expect(client.threadStart).not.toHaveBeenCalled()
      expect(host.resumeLost).not.toHaveBeenCalled()
      expect(client.turnStart).toHaveBeenCalledExactlyOnceWith('original-thread', [
        { type: 'localImage', path: '/image.png' },
        {
          type: 'text',
          text: 'Why are you not answering? Keep the iOS TestFlight request.',
          text_elements: []
        }
      ])
    }
  )

  it('keeps an explicit Codex model', async () => {
    const { client } = run('gpt-custom')
    await settle()
    expect(client.threadResume).toHaveBeenCalledWith(
      'original-thread',
      expect.objectContaining({ model: 'gpt-custom' })
    )
  })

  it('fails truthfully instead of resuming an unknown saved model if the catalog is unavailable', async () => {
    state.models = []
    const { client, host } = run('fable')
    await settle()
    expect(client.threadResume).not.toHaveBeenCalled()
    expect(client.threadStart).not.toHaveBeenCalled()
    expect(host.exit).toHaveBeenCalledWith(
      1,
      expect.stringContaining('Choose a Codex model and retry')
    )
  })

  it('persists the captured compaction failure visibly, once, without retrying the user input', async () => {
    const { client, events } = run()
    await settle()
    const error = {
      message: `Error running remote compact task: {"type":"error","status":400,"error":{"message":"The 'fable' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}`
    }
    client.emit('notification', 'turn/started', { turn: { id: 'turn-1' } })
    client.emit('notification', 'error', { error, willRetry: false })
    client.emit('notification', 'turn/completed', {
      turn: { id: 'turn-1', status: 'failed', error }
    })
    const projector = new TranscriptProjector()
    const wire = events.flatMap((e) => projector.project(e).persist)
    expect(wire.filter((e) => e.kind === 'turn_end')).toEqual([
      { kind: 'turn_end', ok: false, subtype: 'error_during_execution' }
    ])
    expect(wire.filter((e) => e.kind === 'notice')).toEqual([
      { kind: 'notice', text: expect.stringContaining(error.message) }
    ])
    expect(client.turnStart).toHaveBeenCalledTimes(1)
    client.emit('notification', 'turn/started', { turn: { id: 'turn-2' } })
    client.emit('notification', 'turn/completed', { turn: { id: 'turn-2', status: 'completed' } })
    expect(events.at(-1)).toMatchObject({ type: 'result', is_error: false })
  })
})
