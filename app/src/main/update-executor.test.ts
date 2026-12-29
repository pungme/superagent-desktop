import { beforeEach, describe, expect, it, vi } from 'vitest'
const partitions = vi.hoisted(() => vi.fn((name: string) => ({ name })))
vi.mock('electron', () => ({ session: { fromPartition: partitions }, net: { request: vi.fn() } }))
import { EventEmitter } from 'node:events'
import { net } from 'electron'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'
import { RecoveringUpdateExecutor } from './update-executor'

beforeEach(() => {
  vi.restoreAllMocks()
  partitions.mockClear()
})
describe('updater session recovery', () => {
  for (const method of ['request', 'download', 'downloadToBuffer'] as const) {
    it(`retries ${method} once with a fresh partition`, async () => {
      const task = vi
        .spyOn(ElectronHttpExecutor.prototype, method)
        .mockRejectedValueOnce(new Error('net::ERR_FAILED'))
        .mockResolvedValueOnce('ok' as never)
      const executor = new RecoveringUpdateExecutor(() => {})
      // The base operation is mocked; obtain the session as a real request would.
      task.mockImplementationOnce(async () => {
        throw new Error('net::ERR_FAILED')
      })
      await expect((executor[method] as Function)()).resolves.toBe('ok')
      expect(task).toHaveBeenCalledTimes(2)
      expect(partitions).toHaveBeenCalledTimes(2)
      expect(partitions.mock.calls[0][0]).not.toBe(partitions.mock.calls[1][0])
    })
  }
  it('does not retry or hide checksum, certificate, cancellation or offline errors', async () => {
    for (const message of [
      'checksum mismatch',
      'net::ERR_CERT_INVALID',
      'cancelled',
      'net::ERR_INTERNET_DISCONNECTED'
    ]) {
      const task = vi
        .spyOn(ElectronHttpExecutor.prototype, 'request')
        .mockRejectedValue(new Error(message))
      await expect(new RecoveringUpdateExecutor(() => {}).request({})).rejects.toThrow(message)
      expect(task).toHaveBeenCalledTimes(1)
      task.mockRestore()
    }
  })
  it('ends what a silent server holds, and keeps it past the early close', () => {
    const events = new EventEmitter()
    const request = Object.assign(events, { abort: vi.fn() })
    vi.mocked(net.request).mockReturnValue(request as never)
    const executor = new RecoveringUpdateExecutor(() => {})
    const ended: string[] = []
    executor.createRequest({}, () => {})
    request.on('error', (e: Error) => ended.push(e.message))
    // Electron says `close` once the request is written, with no answer yet.
    request.emit('close')
    executor.abortAll(new Error('network timeout'))
    expect(request.abort).toHaveBeenCalled()
    expect(ended).toEqual(['network timeout'])
  })
  it('stops after the recovery attempt fails', async () => {
    const task = vi
      .spyOn(ElectronHttpExecutor.prototype, 'request')
      .mockRejectedValue(new Error('net::ERR_FAILED'))
    await expect(new RecoveringUpdateExecutor(() => {}).request({})).rejects.toThrow(
      'net::ERR_FAILED'
    )
    expect(task).toHaveBeenCalledTimes(2)
  })
})
