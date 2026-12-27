import { describe, expect, it } from 'vitest'
import {
  foldOfflineRuns,
  friendlyFailure,
  NO_INTERNET_NOTE,
  offlineLine,
  SIGN_IN_TROUBLE_NOTE
} from './network-failure'
import { authFailureIn } from './auth-expired'

const RAW =
  'Invalid auth token · Fix external auth token · Invalid Authorization header value from CLAUDE_CODE_OAUTH_TOKEN: it contains a replacement character (U+FFFD) at character 6 (107 characters).'

describe('friendlyFailure', () => {
  it('hides the raw token/header error', () => {
    const f = friendlyFailure(RAW)
    expect(f).toBe(SIGN_IN_TROUBLE_NOTE)
    expect(f).not.toMatch(/header|FFFD|OAUTH/i)
  })
  it('says no internet', () => {
    expect(friendlyFailure("API Error: Can't reach the API server (ENOTFOUND)")).toBe(
      NO_INTERNET_NOTE
    )
  })
  it('leaves other text alone', () => {
    expect(friendlyFailure('Org access denied')).toBeNull()
  })
  it('the auth detector recognises the raw line so recovery runs', () => {
    expect(authFailureIn(RAW)).not.toBeNull()
  })
})

describe('foldOfflineRuns (older chats kept one bubble per retry)', () => {
  const ERR = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
  type M = { id: string; text: string | null }
  const fold = (items: M[]): M[] =>
    foldOfflineRuns(
      items,
      (m) => m.text,
      (m, line) => ({ ...m, text: line })
    )
  it('#588: the error, our note and 27 more errors at the end become one waiting line', () => {
    const items: M[] = [
      { id: 'a', text: 'Turning on the full keyboard.' },
      { id: 'e0', text: ERR },
      {
        id: 'n',
        text: "No internet. I'll retry when you're back online. The provider could not finish the turn."
      },
      ...Array.from({ length: 27 }, (_, i) => ({ id: `e${i + 1}`, text: ERR }))
    ]
    const out = fold(items)
    expect(out).toHaveLength(2)
    expect(out[1]).toEqual({ id: 'e0', text: offlineLine(28) })
  })
  it('a run that ended says what happened, a lone one too; other text stays as it is', () => {
    const items: M[] = [
      { id: 'e0', text: ERR },
      { id: 'e1', text: ERR },
      { id: 'u', text: null },
      { id: 'e2', text: ERR },
      { id: 'r', text: 'The network is back, carrying on.' }
    ]
    const out = fold(items)
    expect(out.map((m) => m.id)).toEqual(['e0', 'u', 'e2', 'r'])
    expect(out[0].text).toBe('Was offline: 2 tries could not reach the API server.')
    expect(out[2].text).toBe('Was offline: 1 try could not reach the API server.')
    const last: M[] = [
      { id: 'q', text: 'status' },
      { id: 'e', text: ERR }
    ]
    expect(fold(last)).toBe(last)
    const same: M[] = [{ id: 'x', text: 'hello' }]
    expect(fold(same)).toBe(same)
  })
  it('the log keeps the waiting line and the back-online line: only the back-online one shows', () => {
    const items: M[] = [
      { id: 's', text: 'status' },
      { id: 'w', text: offlineLine(1) },
      { id: 'b', text: 'Was offline for 1 min (1 try). Back online, carrying on.' },
      { id: 'r', text: 'Back to work.' }
    ]
    expect(fold(items).map((m) => m.id)).toEqual(['s', 'b', 'r'])
  })
  it('our waiting line still at the end stays as it is', () => {
    const items: M[] = [
      { id: 's', text: 'status' },
      { id: 'w', text: offlineLine(3) }
    ]
    expect(fold(items)).toBe(items)
    const typed: M[] = [...items, { id: 'u', text: null }]
    expect(fold(typed)).toBe(typed)
  })
})
