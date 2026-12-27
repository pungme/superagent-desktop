import { describe, expect, it } from 'vitest'
import {
  APPLE_ON_DEVICE,
  APPLE_PCC,
  appleChatPrompt,
  appleKindOf,
  appleModelRows,
  isAppleModel,
  snapshotDelta
} from './apple-chat'
import { modelBelongsTo, startModel } from './agent-provider'

describe('Apple models in the model menu', () => {
  it('this Mac today: on-device available, PCC waits on Apple', () => {
    const [onDevice, pcc] = appleModelRows({ onDevice: 'available', pcc: 'notEntitled', quota: null })
    expect(onDevice).toMatchObject({ value: APPLE_ON_DEVICE, available: true, label: 'Apple Intelligence' })
    expect(pcc).toMatchObject({ value: APPLE_PCC, available: false })
    expect(pcc.hint).toMatch(/Apple has to approve/)
  })

  it('both available when the build is entitled, with the allowance said', () => {
    const rows = appleModelRows({ onDevice: 'available', pcc: 'available', quota: 'approaching' })
    expect(rows.every((r) => r.available)).toBe(true)
    expect(rows[1].hint).toMatch(/nearly used/)
    const spent = appleModelRows({ onDevice: 'available', pcc: 'available', quota: 'reached' })
    expect(spent[1].available).toBe(false)
    expect(spent[1].hint).toMatch(/used up/)
  })

  it('Apple Intelligence switched off: greyed, but a click can open its settings', () => {
    const [onDevice] = appleModelRows({ onDevice: 'appleIntelligenceNotEnabled', pcc: 'osTooOld', quota: null })
    expect(onDevice.available).toBe(false)
    expect(onDevice.fix).toBe('apple-intelligence-settings')
  })

  it('no helper: says why, the platform or the switch', () => {
    const platform = appleModelRows(null, 'platform')
    expect(platform.map((r) => r.available)).toEqual([false, false])
    expect(platform[0].hint).toMatch(/Apple silicon on macOS 26/)
    expect(platform[1].hint).toMatch(/macOS 27/)
    expect(appleModelRows(null, 'off')[0].hint).toMatch(/Switched off/)
  })

  it('an Apple pick belongs to every agent, and is kept at start', () => {
    for (const p of ['claude', 'codex', 'antigravity'] as const) {
      expect(modelBelongsTo(APPLE_PCC, p)).toBe(true)
      expect(startModel(p, undefined, APPLE_ON_DEVICE, undefined)).toBe(APPLE_ON_DEVICE)
    }
    expect(isAppleModel('opus')).toBe(false)
    expect(appleKindOf(APPLE_PCC)).toBe('pcc')
    expect(appleKindOf('apple:other')).toBeNull()
  })
})

describe('the conversation it is given', () => {
  it('first message alone, later ones with the transcript', () => {
    expect(appleChatPrompt([], 'hi', 'on-device')).toBe('hi')
    const p = appleChatPrompt(
      [
        { role: 'person', text: 'My name is Ada' },
        { role: 'assistant', text: 'Hello Ada' }
      ],
      'What is my name?',
      'on-device'
    )
    expect(p).toContain('Person: My name is Ada')
    expect(p).toContain('You: Hello Ada')
    expect(p.endsWith('What is my name?')).toBe(true)
  })

  it('drops the oldest turns first to fit the on-device context', () => {
    const history = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 ? 'assistant' : 'person') as 'person' | 'assistant',
      text: `turn ${i} ` + 'x'.repeat(300)
    }))
    const p = appleChatPrompt(history, 'now', 'on-device')
    expect(p.length).toBeLessThan(5_200)
    expect(p).toContain('turn 39')
    expect(p).not.toContain('turn 0 ')
    expect(appleChatPrompt(history, 'now', 'pcc')).toContain('turn 0 ')
  })

  it('streams only what a snapshot adds', () => {
    expect(snapshotDelta('', 'Hel')).toBe('Hel')
    expect(snapshotDelta('Hel', 'Hello')).toBe('lo')
    expect(snapshotDelta('Hello', 'Hello')).toBe('')
  })
})
