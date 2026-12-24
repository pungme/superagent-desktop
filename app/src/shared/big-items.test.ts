import { describe, expect, it } from 'vitest'
import { cleanedText, lowDiskNotice, rankItems, type BigItem } from './big-items'

const GB = 1024 ** 3
const item = (title: string, gb: number, canDelete = false): BigItem => ({
  id: title, kind: canDelete ? 'cache' : 'simulator', title, detail: 'x', bytes: gb * GB, canDelete
})
/** The Mac of 2026-12-24. */
const mac = [item('Swift build', 2, true), item('iPad Pro simulator', 60), item('Supercut: motion', 45, true), item('iPhone 17 simulator', 38), item('tiny', 0.2)]

describe('what is left, in words', () => {
  it('biggest first, small ones left out', () => {
    expect(rankItems(mac).map((i) => i.title)).toEqual(['iPad Pro simulator', 'Supercut: motion', 'iPhone 17 simulator', 'Swift build'])
  })
  it('the notice names them even when next to nothing was freed', () => {
    expect(lowDiskNotice(35 * GB, 28 * 1024 ** 2, rankItems(mac))).toEqual({
      title: 'Disk is low: 35.0 GB free',
      body: 'The most room is in iPad Pro simulator 60.0 GB, Supercut: motion 45.0 GB and iPhone 17 simulator 38.0 GB. Click to see what you can delete.'
    })
    expect(lowDiskNotice(35 * GB, 12 * GB, []).body).toBe('Superagent freed 12.0 GB.')
  })
  it('Clean now’s answer lists them and says whose click deletes a cache', () => {
    const t = cleanedText(28 * 1024 ** 2, 3, rankItems(mac))
    expect(t).toMatch(/^Cleaned 3 items, 28 MB freed\. Biggest things left:\n- iPad Pro simulator: 60\.0 GB/)
    expect(t).toContain('only deleted by the person')
    expect(cleanedText(0, 0, [])).toBe('Nothing Superagent may clear by itself right now.')
  })
})
