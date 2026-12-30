import { describe, expect, it } from 'vitest'
import { OFFERED } from '../../../shared/app-catalog'
import { ownIcon } from './app-icons'

const mine = (c: (typeof OFFERED)[number], o: object = {}): Parameters<typeof ownIcon>[0] =>
  ({ id: 'a1b2c3d4e5f6', icon: c.icon, color: c.color, origin: 'ours', catalogId: c.id, ...o })

describe('the icon of an app', () => {
  it('every agent we offer has its own, on the page and once it is added', () => {
    for (const c of OFFERED) {
      expect(ownIcon(c), c.id).toBeTruthy()
      expect(ownIcon(mine(c)), c.id).toBe(ownIcon(c))
    }
    expect(new Set(OFFERED.map(ownIcon)).size).toBe(OFFERED.length)
  })
  it('an app somebody made or sent, and one whose icon was changed, keep the plain tile', () => {
    const c = OFFERED[0]
    expect(ownIcon(mine(c, { origin: 'made', catalogId: null }))).toBeUndefined()
    expect(ownIcon(mine(c, { origin: 'received' }))).toBeUndefined()
    expect(ownIcon(mine(c, { icon: 'heart' }))).toBeUndefined()
    expect(ownIcon({ icon: c.icon, color: c.color })).toBeUndefined()
  })
})
