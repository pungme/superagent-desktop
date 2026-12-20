import { describe, it, expect, vi } from 'vitest'

vi.mock('../store', () => ({ getDb: () => ({}) }))
vi.mock('../conductor-store', () => ({ conductorOfWorker: () => null }))

import { createPushDigest, digestSender } from './push-digest'
import { markDelivered, recordNotice, resetNotices, takeNotice } from '../push-intent'
import { turnMoment, type DigestPush } from '../../shared/push-digest'

/**
 * The whole path of an agent's notice, wired as companion/index.ts wires it: notify_person →
 * turn end → digest → send. A push that could not go out must leave no trace: neither the notice
 * store nor the digest may treat it as told.
 */
describe('notice delivery, end to end', () => {
  it('send fails, the same notice and question come again and are sent, then a real repeat is refused', () => {
    resetNotices()
    let t = 0
    const timers: { at: number; fn: () => void }[] = []
    const phone = { up: false }
    const got: DigestPush[] = []
    const d = createPushDigest({
      send: digestSender({
        notify: (_ws, p) => {
          if (!phone.up) return false
          got.push(p)
          return true
        },
        delivered: (chatId, text) => markDelivered(chatId, text, t)
      }),
      now: () => t,
      setTimer: (fn, ms) => timers.push({ at: t + ms, fn }),
      clearTimer: () => {}
    })
    const run = (ms: number): void => {
      t += ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        if (!timers.length || timers[0].at > t) break
        timers.shift()!.fn()
      }
    }
    const turn = (chatId: string, reply: string): void => {
      const m = turnMoment({ role: 'conductor', reply, notice: takeNotice(chatId) })
      if (m) d.note('wepush', { ...m, chatId, at: t })
    }
    const ASK =
      'Built.\n\n```ask\n{"question": "Release 2.1.36 as a beta?", "options": [{"label": "Release"}, {"label": "Not yet"}]}\n```'

    // 1. No phone to send to: nothing is told.
    expect(recordNotice('main', 'Build 263 is on TestFlight.', t)).toBeNull()
    turn('main', 'Uploaded the build.')
    turn('solo', ASK)
    run(6_000)
    expect(got).toHaveLength(0)

    // 2. The same notice is accepted again (it never reached anyone), and now a phone gets both.
    phone.up = true
    expect(recordNotice('main', 'Build 263 is on TestFlight.', t)).toBeNull()
    turn('main', 'Uploaded the build.')
    turn('solo', ASK)
    run(60_000)
    expect(got).toHaveLength(1)
    expect(got[0].body).toBe('Release 2.1.36 as a beta?\nAlso: Build 263 is on TestFlight.')

    // 3. Delivered: the same notice is refused, and the same question does not buzz again.
    expect(recordNotice('main', 'Build 263 is on TestFlight.', t)).toMatch(/already got/)
    turn('main', 'Uploaded the build.')
    turn('solo', ASK)
    run(120_000)
    expect(got).toHaveLength(1)
  })
})
