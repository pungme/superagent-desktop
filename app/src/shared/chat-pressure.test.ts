import { expect, it } from 'vitest'
import { chatPressure, waitingLine, TurnPhase } from './turn-phase'
it('never infers memory pressure from swap or missing kernel evidence', () => {
  expect(chatPressure('normal', false)).toBeUndefined()
  expect(chatPressure(undefined, false)).toBeUndefined()
  expect(chatPressure('warn', false)).toBe('memory')
  expect(chatPressure('critical', false)).toBe('memory')
  expect(chatPressure('normal', true)).toBe('busy')
})
it('connection recovery takes precedence over local memory pressure', () => {
  const p = new TurnPhase(0)
  p.event({ type: 'system', subtype: 'model_recovery', offline: true }, 0, 1)
  expect(waitingLine({ ...p, calls: [], inTurn: true, pressure: 'memory' }, { askedAt: 0, now: 46000, stepShown: false })).toEqual({ line: 'No connection to the model. Trying again' })
  p.event({ type: 'system', subtype: 'model_recovery', offline: false }, 0, 2)
  expect(p.retry).toBeUndefined()
})
