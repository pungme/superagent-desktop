import { describe, it, expect } from 'vitest'
import { relayUsageView, formatSize } from './relay-usage'
import { startPlusCheckout } from '../main/companion/plus'

const free = (bytes: number): { day: string; bytes: number; limit: number } => ({
  day: 'd',
  bytes,
  limit: 500_000_000
})

describe('relayUsageView', () => {
  it("free and quiet: today's numbers and the old explanation", () => {
    const v = relayUsageView(free(38_000_000))
    expect(v.summary).toBe('38 MB of 500 MB')
    expect(v.near).toBe(false)
    expect(v.showUpgrade).toBe(false)
    expect(v.note).toMatch(/^Resets at midnight UTC/)
  })
  it('never mentions Plus while there is nothing to buy', () => {
    for (const b of [431_000_000, 500_000_000]) {
      const v = relayUsageView(free(b), false)
      expect(v.note).not.toMatch(/Plus/)
      expect(v.showUpgrade).toBe(false)
    }
    expect(relayUsageView(free(500_000_000), false).note).toMatch(/midnight UTC/)
  })
  it('near and over point at Plus, with an Upgrade, once it is for sale', () => {
    const near = relayUsageView(free(431_000_000), true)
    expect(near.near).toBe(true)
    expect(near.showUpgrade).toBe(true)
    expect(near.note).toMatch(/5 GB/)
    const over = relayUsageView(free(500_000_000), true)
    expect(over.over).toBe(true)
    expect(over.note).toMatch(/used up/)
  })
  it('Plus shows GB and never an upsell', () => {
    const v = relayUsageView(
      { day: 'd', bytes: 1_200_000_000, limit: 5_000_000_000, tier: 'plus' },
      true
    )
    expect(v.summary).toBe('1.2 GB of 5 GB')
    expect(v.isPlus).toBe(true)
    expect(v.showUpgrade).toBe(false)
    expect(v.note).toMatch(/^Superagent Plus\./)
  })
  it('formats sizes', () => {
    expect(formatSize(499_600_000)).toBe('500 MB')
    expect(formatSize(5_000_000_000)).toBe('5 GB')
  })
})

describe('startPlusCheckout', () => {
  it('says so while no verifier is configured', async () => {
    await expect(startPlusCheckout('ab'.repeat(32), fetch, '')).rejects.toThrow('not available')
  })
  it('returns the checkout URL, sending only the machine id', async () => {
    let body = ''
    const url = await startPlusCheckout(
      'ab'.repeat(32),
      (async (_u: unknown, init: RequestInit) => {
        body = init.body as string
        return Response.json({ url: 'https://checkout.stripe.com/x' })
      }) as unknown as typeof fetch,
      'https://v.test/'
    )
    expect(url).toBe('https://checkout.stripe.com/x')
    expect(JSON.parse(body)).toEqual({ machineId: 'ab'.repeat(32) })
  })
  it("surfaces the verifier's error", async () => {
    await expect(
      startPlusCheckout(
        'x',
        (async () => Response.json({ error: 'nope' }, { status: 400 })) as unknown as typeof fetch,
        'https://v.test'
      )
    ).rejects.toThrow('nope')
  })
})
