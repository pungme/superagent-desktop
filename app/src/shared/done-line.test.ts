import { describe, expect, it } from 'vitest'
import { doneLine } from './done-line'

const ev = (kind: string, data: Record<string, unknown> = {}): { kind: string; data: string } => ({
  kind,
  data: JSON.stringify({ kind, ...data })
})

describe('doneLine', () => {
  it("is the opening line of the chat's own last reply", () => {
    expect(
      doneLine([
        ev('user', { text: 'switch them' }),
        ev('assistant', { text: 'An older reply.' }),
        ev('tool', { name: 'Bash' }),
        ev('assistant', {
          text: '## Every agent now runs on **Opus**.\n\nThe two reviewers could not be switched.'
        }),
        ev('turn_end', { ok: true })
      ])
    ).toBe('Every agent now runs on Opus.')
  })

  it('says nothing when the chat has no reply, rather than borrowing one', () => {
    expect(
      doneLine([
        ev('user', { text: 'go' }),
        ev('tool', { name: 'Bash' }),
        ev('turn_end', { ok: true })
      ])
    ).toBeUndefined()
    expect(doneLine([])).toBeUndefined()
    expect(doneLine([ev('assistant', { text: '  \n ' })])).toBeUndefined()
  })

  it('says nothing when the last reply was already answered: it belongs to an earlier turn', () => {
    expect(
      doneLine([
        ev('assistant', { text: 'Done with step one.' }),
        ev('user', { text: 'now step two' }),
        ev('turn_end', { ok: true })
      ])
    ).toBeUndefined()
  })

  it('two chats finishing together each say their own line', () => {
    const seo = [
      ev('assistant', { text: 'Every public page now has full SEO.' }),
      ev('turn_end', { ok: true })
    ]
    const tf = [
      ev('assistant', { text: 'Done. Build 1.0 (5) is on TestFlight.' }),
      ev('turn_end', { ok: true })
    ]
    expect(doneLine(seo)).toBe('Every public page now has full SEO.')
    expect(doneLine(tf)).toBe('Done. Build 1.0 (5) is on TestFlight.')
  })

  it('stays short', () => {
    expect(doneLine([ev('assistant', { text: 'x'.repeat(500) })])?.length).toBe(180)
  })
})
