import { beforeEach, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ fetch: vi.fn(), fromPartition: vi.fn() }))
vi.mock('electron', () => ({
  net: { fetch: fake.fetch },
  session: { fromPartition: fake.fromPartition }
}))
beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})
it('replaces a dead default session and reuses the new session', async () => {
  fake.fetch.mockRejectedValue(new Error('net::ERR_FAILED'))
  const fetch = vi.fn().mockResolvedValue('response')
  fake.fromPartition.mockReturnValue({ fetch })
  const { recoveringFetch } = await import('./recovering-fetch')
  await expect(recoveringFetch('https://example.com/image.png')).resolves.toBe('response')
  await recoveringFetch('https://example.com/icon.png')
  expect(fake.fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fake.fromPartition).toHaveBeenCalledTimes(1)
})
it('retries once, and never retries certificates or other errors', async () => {
  const { recoveringFetch } = await import('./recovering-fetch')
  fake.fetch.mockRejectedValueOnce(new Error('net::ERR_CERT_INVALID'))
  await expect(recoveringFetch('https://example.com')).rejects.toThrow('ERR_CERT_INVALID')
  expect(fake.fromPartition).not.toHaveBeenCalled()
  fake.fetch.mockRejectedValueOnce(new Error('net::ERR_FAILED'))
  const fetch = vi.fn().mockRejectedValue(new Error('net::ERR_FAILED'))
  fake.fromPartition.mockReturnValue({ fetch })
  await expect(recoveringFetch('https://example.com')).rejects.toThrow('ERR_FAILED')
  expect(fetch).toHaveBeenCalledTimes(1)
})
