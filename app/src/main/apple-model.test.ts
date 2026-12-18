import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('child_process', () => ({ spawn: mock.spawn }))
vi.mock('fs', () => ({ existsSync: () => true }))
vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('./store', () => ({ kvGet: () => null }))

describe('Apple model routing', () => {
  let api: typeof import('./apple-model')
  let availability: { onDevice: string; pcc: string; quota: string }
  let requests: Record<string, unknown>[]
  let reply: Record<string, unknown> | undefined

  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.stubEnv('COVE_APPLE_PCC', '1')
    vi.stubEnv('COVE_APPLE_MODEL', '1')
    vi.stubEnv('COVE_E2E_APPLE', '1')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.spyOn(process, 'arch', 'get').mockReturnValue('arm64')
    availability = { onDevice: 'available', pcc: 'available', quota: 'below' }
    requests = []
    reply = undefined
    mock.spawn.mockImplementation(() => {
      const p = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter
        stdin: EventEmitter & { writable: boolean; write: (s: string) => void }
        kill: () => void
      }
      p.stdout = new EventEmitter()
      p.stdin = Object.assign(new EventEmitter(), {
        writable: true,
        write: (s: string) => {
          const req = JSON.parse(s)
          requests.push(req)
          const ev =
            req.t === 'status'
              ? { t: 'status', ...availability }
              : {
                  t: 'done',
                  id: req.id,
                  text: 'Hello',
                  model: req.model,
                  firstMs: 42,
                  ms: 100,
                  ...reply
                }
          Promise.resolve().then(() =>
            p.stdout.emit('data', Buffer.from(JSON.stringify(ev) + '\n'))
          )
        }
      })
      p.kill = () => {
        p.emit('exit')
      }
      Promise.resolve().then(() => p.stdout.emit('data', Buffer.from('{"t":"ready"}\n')))
      return p
    })
    api = await import('./apple-model')
  })

  afterEach(() => {
    api.stopAppleModel()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('uses PCC independently of on-device model readiness and preserves the full prompt', async () => {
    availability.onDevice = 'modelNotReady'
    const prompt = 'a'.repeat(8000)
    expect(await api.appleAsk(prompt, { model: 'pcc' })).toMatchObject({
      model: 'pcc',
      firstMs: 42
    })
    expect(requests.at(-1)).toMatchObject({ model: 'pcc', prompt })
  })

  it.each([
    ['disabled', 'available', 'below', 'pcc disabled'],
    ['enabled', 'notEntitled', 'below', 'pcc notEntitled'],
    ['enabled', 'available', 'reached', 'pcc quota reached'],
    ['enabled', 'osTooOld', 'below', 'pcc osTooOld']
  ])('reports on-device fallback: %s / %s / %s', async (gate, pcc, quota, fallback) => {
    vi.stubEnv('COVE_APPLE_PCC', gate === 'enabled' ? '1' : '0')
    Object.assign(availability, { pcc, quota })
    expect(await api.appleAsk('a'.repeat(8000), { model: 'pcc' })).toMatchObject({
      model: 'on-device',
      fallback
    })
    expect(String(requests.at(-1)?.prompt).length).toBeLessThanOrEqual(6000)
  })

  it('returns null when neither permitted model can answer', async () => {
    availability.onDevice = 'modelNotReady'
    availability.pcc = 'notEntitled'
    expect(await api.appleAsk('Hi', { model: 'pcc' })).toBeNull()
    expect(requests.some((r) => r.t === 'ask')).toBe(false)
  })

  it('allows another PCC request after a temporary service failure', async () => {
    reply = { model: 'on-device', fallback: 'pcc unavailable: serviceUnavailable' }
    await api.appleAsk('Hi', { model: 'pcc' })
    reply = undefined
    expect(await api.appleAsk('Hi again', { model: 'pcc' })).toMatchObject({ model: 'pcc' })
  })

  it('stops retrying a helper that reports a missing entitlement', async () => {
    reply = { model: 'on-device', fallback: 'pcc notEntitled' }
    await api.appleAsk('Hi', { model: 'pcc' })
    reply = undefined
    expect(await api.appleAsk('Hi again', { model: 'pcc' })).toMatchObject({
      model: 'on-device',
      fallback: 'pcc refused for this run'
    })
  })
})
