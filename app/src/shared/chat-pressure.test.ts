import { expect, it } from 'vitest'
import { waitingLine, TurnPhase } from './turn-phase'
it('connection recovery takes precedence over local memory pressure', () => {
  const p = new TurnPhase(0)
  p.event({ type: 'system', subtype: 'model_recovery', offline: true }, 0, 1)
  expect(waitingLine({ ...p, calls: [], inTurn: true, pressure: 'memory' }, { askedAt: 0, now: 46000, stepShown: false })).toEqual({ line: 'No connection to the model. Trying again' })
  p.event({ type: 'system', subtype: 'model_recovery', offline: false }, 0, 2)
  expect(p.retry).toBeUndefined()
})
