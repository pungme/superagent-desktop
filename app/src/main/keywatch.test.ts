import { existsSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { keyWatchState, startKeyWatch, stopKeyWatch, writeToKeyWatch } from './keywatch'

const bin = join(__dirname, '../../native/keywatch')
const built = existsSync(bin)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

afterEach(() => stopKeyWatch())

describe('keywatch, dry (nothing is listened to; its stdin stands in for the keyboard)', () => {
  it.skipIf(!built)(
    'double Esc stops; a key or mouse move while acting halts within 200 ms',
    async () => {
      let acting = false
      const verdicts: { v: string; at: number }[] = []
      startKeyWatch({
        bin,
        args: ['--dry'],
        acting: () => acting,
        onVerdict: (v) => verdicts.push({ v, at: Date.now() })
      })
      await wait(300)
      expect(keyWatchState()).toBe('on')

      // Idle: the person's own keys are theirs.
      writeToKeyWatch('key')
      writeToKeyWatch('mouse 30 30')
      await wait(100)
      expect(verdicts).toEqual([])

      // Acting: a mouse move halts, fast.
      acting = true
      const sent = Date.now()
      writeToKeyWatch('mouse 30 30')
      await wait(150)
      expect(verdicts).toHaveLength(1)
      expect(verdicts[0].v).toBe('halt')
      expect(verdicts[0].at - sent).toBeLessThan(200)

      // Posted by software: skipped, nothing more.
      writeToKeyWatch('soft key')
      writeToKeyWatch('soft mouse 90 90')
      await wait(100)
      expect(verdicts).toHaveLength(1)

      // A key halts; double Esc stops.
      writeToKeyWatch('key')
      await wait(100)
      expect(verdicts.map((x) => x.v)).toEqual(['halt', 'halt'])
      acting = false
      writeToKeyWatch('esc')
      writeToKeyWatch('esc')
      await wait(100)
      expect(verdicts.map((x) => x.v)).toEqual(['halt', 'halt', 'stop'])
    }
  )

  it('without the helper it is simply not there, and says so', () => {
    startKeyWatch({ bin: '/nonexistent/keywatch', acting: () => true, onVerdict: () => {} })
    expect(keyWatchState()).toBe('missing')
  })
})
