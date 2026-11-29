import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: true, getAppMetrics: () => [] },
  ipcMain: { handle: () => undefined }
}))
vi.mock('./store', () => ({ getTree: () => [], kvGet: () => undefined, kvSet: () => undefined }))

describe('Settings → Advanced usage line never hangs', () => {
  it('a du that never answers reads as unknown after the limit', async () => {
    const { foldersWithin } = await import('./perf-watch')
    vi.useFakeTimers()
    const p = foldersWithin(20_000, () => new Promise(() => undefined))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await p).toBeNull()
    vi.useRealTimers()
  })
  it('a du that fails or throws reads as unknown at once', async () => {
    const { foldersWithin } = await import('./perf-watch')
    expect(await foldersWithin(1000, () => Promise.reject(new Error('x')))).toBeNull()
    expect(
      await foldersWithin(1000, () => {
        throw new Error('y')
      })
    ).toBeNull()
  })
  it('the size when du answers in time', async () => {
    const { foldersWithin } = await import('./perf-watch')
    expect(await foldersWithin(1000, async () => 42)).toBe(42)
  })
})
