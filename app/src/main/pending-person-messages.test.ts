import { describe, expect, it } from 'vitest'
import { pendingFromEvents } from './pending-person-messages'

const event = (data: object, ts = 1) => ({ data: JSON.stringify(data), ts })
describe('pending human input after a failed Codex turn', () => {
  it('keeps the screenshot’s four requests through repeated failures and finish reminders', () => {
    const words = [
      'Status?',
      'If done merge everything and push to testflight',
      'ios version',
      'Why are you not answering?'
    ]
    const events = words.flatMap((text, ts) => [
      event({ kind: 'user', text, source: 'ios' }, ts),
      event({ kind: 'turn_end', ok: false }),
      event({ kind: 'turn_end', ok: false })
    ])
    events.push(
      event({ kind: 'user', text: '[Superagent] Finished: #365', source: 'superagent' }),
      event({ kind: 'turn_end', ok: false }),
      event({ kind: 'user', text: '[From the superagent Conductor]\n\nCheck the failure' })
    )
    expect(pendingFromEvents(events).map((m) => m.text)).toEqual(words)
    expect(
      pendingFromEvents([
        ...events,
        event({ kind: 'assistant', text: 'Here is the status.' }),
        event({ kind: 'turn_end', ok: true })
      ])
    ).toEqual([])
  })
  it('preserves a quoted answer and its preceding assistant context', () => {
    const pending = pendingFromEvents([
      event({ kind: 'assistant', text: 'Which build?' }),
      event({ kind: 'user', text: 'iOS', replyTo: { text: 'Which build?' } }, 2),
      event({ kind: 'turn_end', ok: false })
    ])
    expect(pending).toEqual([
      { text: 'iOS', replyTo: 'Which build?', at: 2, prevMain: { text: 'Which build?', at: 1 } }
    ])
  })
})
