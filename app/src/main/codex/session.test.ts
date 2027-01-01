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
vi.mock('../ship-guard', async () => {
  const { shipAgentVerdict } = await vi.importActual<typeof import('../../shared/ship-check')>('../../shared/ship-check')
  return {
    shipAppId: (c?: string) => (c === 'ship' ? 'app' : undefined),
    shipBeforeAgent: (c: string, t: string, i: Record<string, unknown>) => (c === 'ship' ? shipAgentVerdict(t, i, { read: () => null, edit: () => 'no', command: (c) => (/^(git push|npx vercel|rm )/.test(c) ? { no: 'no' } : c.startsWith('git log') ? null : { ask: c }) }) : null)
  }
})
const watch = vi.hoisted(() => ({ on: false }))
vi.mock('../watch-turn', async (real) => ({ ...(await real<object>()), isWatchTurn: () => watch.on }))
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
    turnInterrupt = vi.fn(async () => {})
    stop = vi.fn()
    constructor() {
      super()
      state.clients.push(this)
    }
  }
}))
import { startCodexSession } from './session'
import { reportAgentLifecycle, requestApproval } from '../hooks'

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
  return { client: state.clients.at(-1), events, host, backend: backend! }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => {
  state.clients = []
  state.models = [{ id: 'gpt-test', isDefault: true, label: 'Codex', hint: '' }]
  state.resumeError = null
})

describe('Codex recovery after a provider/model switch', () => {
  it.each([undefined, 'opus[1m]', 'fable', 'sonnet', 'default', 'claude-fable-5-1', 'unlisted-provider-model'])(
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

  it('preserves two phone sends while resume is pending without racing two turn starts', async () => {
    const { client, backend } = run()
    backend.send('And keep the attachment request too.', [], [])
    await settle()
    expect(client.turnStart).toHaveBeenCalledTimes(1)
    expect(client.turnSteer).toHaveBeenCalledWith('original-thread', 'turn-1', [
      { type: 'text', text: 'And keep the attachment request too.', text_elements: [] }
    ])
  })

  it('does not replace history when resume fails for a transient provider reason', async () => {
    state.resumeError = new Error('Service unavailable')
    const { client, host } = run()
    await settle()
    expect(client.threadStart).not.toHaveBeenCalled()
    expect(host.resumeLost).not.toHaveBeenCalled()
    expect(host.exit).toHaveBeenCalledWith(1, 'Service unavailable')
    expect(client.stop).toHaveBeenCalledTimes(1)
  })

  it('still reports lost history when the saved thread really no longer exists', async () => {
    state.resumeError = new Error('thread original-thread not found')
    const { client, host } = run()
    await settle()
    expect(host.resumeLost).toHaveBeenCalledTimes(1)
    expect(client.threadStart).toHaveBeenCalledTimes(1)
    expect(client.turnStart).toHaveBeenCalledWith('new-thread', expect.any(Array))
  })

  it('does not resurrect a failed turn when turn/completed beats the turn/start response', async () => {
    const { client, backend } = run()
    client.turnStart.mockImplementationOnce(async () => {
      client.emit('notification', 'turn/started', { turn: { id: 'fast' } })
      client.emit('notification', 'turn/completed', {
        turn: { id: 'fast', status: 'failed', error: { message: 'failed fast' } }
      })
      return 'fast'
    })
    await settle()
    backend.send('Try my original request again.', [], [])
    await settle()
    expect(client.turnStart).toHaveBeenCalledTimes(2)
    expect(client.turnSteer).not.toHaveBeenCalled()
  })

  it('keeps an explicit Codex model', async () => {
    state.models.push({ id: 'gpt-custom', isDefault: false, label: 'Custom Codex', hint: '' })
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
      expect.stringContaining('Waiting for the provider model list')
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
    expect(reportAgentLifecycle).toHaveBeenLastCalledWith('TurnFailed', '', {
      session_id: 'original-thread'
    })
    client.emit('notification', 'turn/started', { turn: { id: 'turn-2' } })
    client.emit('notification', 'turn/completed', { turn: { id: 'turn-2', status: 'completed' } })
    expect(events.at(-1)).toMatchObject({ type: 'result', is_error: false })
  })
})

it('an interrupt does not wait for a server that never answers', async () => {
  const { client, backend } = run()
  await settle()
  await settle()
  client.turnInterrupt = vi.fn(() => new Promise(() => {}))
  vi.useFakeTimers()
  try {
    let ended = false
    void backend.hardInterrupt().then((e) => (ended = e))
    expect(client.turnInterrupt).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5000)
    expect(ended).toBe(true)
    expect(client.stop).toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('a long command is on the card whole, and a very long one says how much is not', async () => {
  const { client } = run('m')
  await settle()
  const ask = async (command: string): Promise<string> => {
    vi.mocked(requestApproval).mockReset().mockResolvedValue(false)
    const respond = vi.fn()
    client.emit('request', { method: 'item/commandExecution/requestApproval', params: { command }, respond, respondError: vi.fn() })
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ decision: 'decline' }))
    return vi.mocked(requestApproval).mock.calls[0][3]
  }
  const long = `echo ${'a'.repeat(900)}; rm -rf /tmp/x`
  expect(await ask(long)).toBe(long)
  expect(await ask('b'.repeat(20_010))).toMatch(/10 more characters are not shown here/)
})

/** Ship check's limits hold for Codex too: it asks for each command, and full access answers what a check may do. */
describe('Ship check in Codex', () => {
  const ask = async (chatId: string, method: string, params: object, permissionMode: 'ask' | 'bypassPermissions' = 'bypassPermissions'): Promise<{ said: unknown; policy: string; asked: number }> => {
    vi.mocked(requestApproval).mockReset().mockResolvedValue(true)
    const host = { ready: vi.fn(), event: vi.fn(), stderr: vi.fn(), exit: vi.fn(), resumeLost: vi.fn(), limit: vi.fn() } as unknown as SessionHost
    startCodexSession({ provider: 'codex', chatId, permissionMode } as never, { env: {} }, host)
    await settle()
    const client = state.clients.at(-1)
    const respond = vi.fn()
    client.emit('request', { method, params, respond, respondError: vi.fn() })
    await settle()
    return { said: respond.mock.calls[0]?.[0], policy: client.threadStart.mock.calls[0][0].approvalPolicy, asked: vi.mocked(requestApproval).mock.calls.length }
  }
  const run = 'item/commandExecution/requestApproval'
  it('asks for each command, and refuses what a check never does', async () => {
    for (const command of ['git push', 'npx vercel deploy --prod', 'rm -rf src']) expect(await ask('ship', run, { command })).toEqual({ said: { decision: 'decline' }, policy: 'untrusted', asked: 0 })
    expect(await ask('ship', run, { command: 'git log' })).toEqual({ said: { decision: 'accept' }, policy: 'untrusted', asked: 0 })
    // Not on the short list: the person says, also where everything else is allowed.
    expect(await ask('ship', run, { command: 'npm test' })).toEqual({ said: { decision: 'accept' }, policy: 'untrusted', asked: 1 })
    expect((await ask('ship', 'item/fileChange/requestApproval', {})).said).toEqual({ decision: 'decline' })
    expect((await ask('ship', 'mcpServer/elicitation/request', { serverName: 'mail' })).said).toMatchObject({ action: 'decline' })
    expect((await ask('ship', 'mcpServer/elicitation/request', { serverName: 'cove-browser' })).said).toMatchObject({ action: 'accept' })
  })
  it('still asks the person where they want to be asked, and changes nothing for other chats', async () => {
    expect((await ask('ship', run, { command: 'npm run dev' }, 'ask')).asked).toBe(1)
    expect((await ask('other', run, { command: 'git push' }, 'ask')).asked).toBe(1)
    expect((await ask('other', run, { command: 'x' })).policy).toBe('never')
  })
})

it('a turn from the Watch asks in full access too, only for what it may not do, and only that turn', async () => {
  const { client, backend } = run('m')
  await settle()
  const ask = async (command: string): Promise<unknown> => {
    vi.mocked(requestApproval).mockReset().mockResolvedValue(false)
    const respond = vi.fn()
    client.emit('request', { method: 'item/commandExecution/requestApproval', params: { command, cwd: '/nowhere' }, respond, respondError: vi.fn() })
    await vi.waitFor(() => expect(respond).toHaveBeenCalled())
    return respond.mock.calls[0][0]
  }
  const over = (): void => void client.emit('notification', 'turn/completed', { turn: { id: 'turn-1' } })
  over()
  watch.on = true
  try {
    backend.send('carry on', [], [])
    await settle()
    expect(client.turnStart).toHaveBeenLastCalledWith('original-thread', expect.any(Array), 'untrusted')
    expect(await ask('npx vitest run')).toEqual({ decision: 'accept' })
    expect(requestApproval).not.toHaveBeenCalled()
    expect(await ask('git push origin main')).toEqual({ decision: 'decline' })
    expect(vi.mocked(requestApproval).mock.calls[0][4]).toBe('guardrail')
    // What takes the screen is declined outright there too: no card, no free pass.
    vi.mocked(requestApproval).mockReset().mockResolvedValue(true)
    expect(await ask('open build/Notes.app && git push origin main')).toEqual({ decision: 'decline' })
    expect(requestApproval).not.toHaveBeenCalled()
  } finally {
    watch.on = false
  }
  over()
  backend.send('mine', [], [])
  await settle()
  expect(client.turnStart).toHaveBeenLastCalledWith('original-thread', expect.any(Array), 'never')
  // Asked although it should not: a card, as always.
  await ask('npm test')
  expect(requestApproval).toHaveBeenCalled()
})

it('a file change of a turn from the Watch asks when it deletes, or when it was not seen (W7)', async () => {
  const { client, backend } = run('m')
  await settle()
  client.emit('notification', 'turn/completed', { turn: { id: 'turn-1' } })
  const ask = async (itemId: string): Promise<unknown> => {
    const respond = vi.fn()
    client.emit('request', { method: 'item/fileChange/requestApproval', params: { itemId }, respond, respondError: vi.fn() })
    await vi.waitFor(() => expect(respond).toHaveBeenCalled())
    return respond.mock.calls[0][0]
  }
  const seen = (id: string, type: string): void =>
    void client.emit('notification', 'item/started', { item: { type: 'fileChange', id, changes: [{ path: '/p/a.ts', kind: { type }, diff: '' }] } })
  vi.mocked(requestApproval).mockReset().mockResolvedValue(false)
  watch.on = true
  try {
    backend.send('carry on', [], [])
    await settle()
    seen('edit', 'update')
    seen('gone', 'delete')
    expect(await ask('edit')).toEqual({ decision: 'accept' })
    expect(requestApproval).not.toHaveBeenCalled()
    expect(await ask('gone')).toEqual({ decision: 'decline' })
    expect(await ask('never-seen')).toEqual({ decision: 'decline' })
    expect(requestApproval).toHaveBeenCalledTimes(2)
  } finally {
    watch.on = false
  }
})

it('declines a command that takes the screen without a card, and tells the running turn why', async () => {
  const { client } = run('m')
  await settle()
  vi.mocked(requestApproval).mockReset().mockResolvedValue(true)
  const ask = (command: string) => {
    const respond = vi.fn()
    client.emit('request', { method: 'item/commandExecution/requestApproval', params: { command }, respond, respondError: vi.fn() })
    return respond
  }
  expect(ask('open build/Notes.app')).toHaveBeenCalledWith({ decision: 'decline' })
  expect(requestApproval).not.toHaveBeenCalled()
  await vi.waitFor(() =>
    expect(client.turnSteer).toHaveBeenCalledWith('original-thread', 'turn-1', [
      expect.objectContaining({ text: expect.stringMatching(/not the person[\s\S]*agents work headless[\s\S]*open build\/Notes\.app/) })
    ])
  )
  // The person asked for it: the ordinary permission question, not a free pass.
  const yes = ask('SUPERAGENT_ON_SCREEN=1 open build/Notes.app')
  await vi.waitFor(() => expect(yes).toHaveBeenCalledWith({ decision: 'accept' }))
  expect(requestApproval).toHaveBeenCalledTimes(1)
})

describe('the explanation after a declined command only steers', () => {
  const refuse = (client: ReturnType<typeof run>['client'], params = {}) =>
    client.emit('request', { method: 'item/commandExecution/requestApproval', params: { command: 'open build/Notes.app', ...params }, respond: vi.fn(), respondError: vi.fn() })

  it('starts nothing when the turn ended meanwhile (Stop)', async () => {
    const { client, host } = run('m')
    await settle()
    refuse(client)
    client.emit('notification', 'turn/completed', { threadId: 'original-thread', turn: { id: 'turn-1', status: 'interrupted' } })
    await settle()
    refuse(client)
    await settle()
    expect(client.turnSteer).not.toHaveBeenCalled()
    expect(client.turnStart).toHaveBeenCalledTimes(1)
    expect(host.exit).not.toHaveBeenCalled()
  })
  it('a refused steer does not end the session, and the next message still goes out', async () => {
    const { client, host, backend } = run('m')
    await settle()
    client.turnSteer.mockRejectedValueOnce(new Error('turn is not steerable'))
    refuse(client)
    await settle()
    expect(client.turnSteer).toHaveBeenCalledTimes(1)
    expect(client.turnStart).toHaveBeenCalledTimes(1)
    expect(host.exit).not.toHaveBeenCalled()
    backend.send('Go on.', [], [])
    await settle()
    expect(client.turnSteer).toHaveBeenCalledTimes(2)
  })
  it("answers a child thread's command in that thread", async () => {
    const { client } = run('m')
    await settle()
    refuse(client, { threadId: 'child', turnId: 'turn-c' })
    await settle()
    expect(client.turnSteer).toHaveBeenCalledWith('child', 'turn-c', expect.anything())
  })
})
