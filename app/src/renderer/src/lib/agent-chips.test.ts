import { describe, expect, it } from 'vitest'
import {
  agentChip,
  attachAgent,
  insertChip,
  leadingAgentRefs,
  splitAgentRefs,
  takeAgents,
  withAgents
} from './agent-chips'
import { expandMentions, pillBefore, pillSegments, type MentionMap } from './mention-pills'

describe('agent chips', () => {
  it('names a numbered agent by id and title, and sends it the way the Conductor names it', () => {
    const c = agentChip({ title: 'Reference video stats everywhere', ticket: 232 })!
    expect(c.label).toBe('#232 Reference video stats everywhere')
    expect(c.sent).toBe('agent #232 "Reference video stats everywhere"')
  })

  it('uses the ticket key, and keeps the number in what is sent', () => {
    const c = agentChip({ title: 'WD-464 Manager max CPM per campaign', ticket: 225 })!
    expect(c.label).toBe('WD-464 Manager max CPM per campaign')
    expect(c.sent).toBe('agent WD-464 (#225) "Manager max CPM per campaign"')
  })

  it('shortens a long title in the box only', () => {
    const t = 'A very long title that goes on and on about many different things at once'
    const c = agentChip({ title: t, ticket: 9 })!
    expect(c.label.length).toBeLessThanOrEqual(50)
    expect(c.label.endsWith('…')).toBe(true)
    expect(c.sent).toContain(t)
  })

  it('has no chip without an id', () => {
    expect(agentChip({ title: 'x', ticket: null })).toBeNull()
  })

  it('inserts with spaces around it and puts the caret after', () => {
    expect(insertChip('', 0, '#1 A')).toEqual({ text: '#1 A ', caret: 5 })
    expect(insertChip('stop', 4, '#1 A')).toEqual({ text: 'stop #1 A ', caret: 10 })
    expect(insertChip('tell to stop', 4, '#1 A')).toEqual({ text: 'tell #1 A to stop', caret: 10 })
  })

  it('draws, expands and backspaces several chips beside @files', () => {
    const map: MentionMap = new Map()
    const a = agentChip({ title: 'Reference video stats everywhere', ticket: 232 })!
    const b = agentChip({ title: 'Creators discovery', ticket: 79 })!
    map.set(a.label, a.sent)
    map.set(b.label, b.sent)
    map.set('notes.md', '/Users/me/notes.md')
    const text = `compare ${a.label} and ${b.label} with @notes.md`
    const segs = pillSegments(text, map)
    expect(segs.filter((x) => x.agent).map((x) => x.text)).toEqual([a.label, b.label])
    expect(segs.filter((x) => x.pill && !x.agent).map((x) => x.text)).toEqual(['@notes.md'])
    expect(segs.map((x) => x.text).join('')).toBe(text)
    expect(expandMentions(text, map)).toBe(
      `compare ${a.sent} and ${b.sent} with @/Users/me/notes.md`
    )
    const upTo = `compare ${a.label}`
    expect(pillBefore(text, upTo.length, map)).toBe('compare '.length)
  })

  it('attaches each agent once and sends them as lines above the words', () => {
    const a = agentChip({ title: 'Go port deal and product fallbacks', ticket: 244 })!
    const b = agentChip({ title: 'WD-464 Manager max CPM per campaign', ticket: 225 })!
    const list = attachAgent(attachAgent(attachAgent([], a), b), a)
    expect(list).toHaveLength(2)
    expect(withAgents('what are these doing?', list)).toBe(
      'agent #244 "Go port deal and product fallbacks"\n' +
        'agent WD-464 (#225) "Manager max CPM per campaign"\nwhat are these doing?'
    )
    expect(withAgents('', [a])).toBe('agent #244 "Go port deal and product fallbacks"')
    expect(withAgents('hi', [])).toBe('hi')
  })

  it('every attached line is still an agent reference the Conductor and the phone read', () => {
    const a = agentChip({ title: 'Go port deal and product fallbacks', ticket: 244 })!
    const refs = splitAgentRefs(withAgents('stop it', [a])).filter((p) => typeof p !== 'string')
    expect(refs).toEqual([
      { ref: { key: null, ticket: 244, title: 'Go port deal and product fallbacks' } }
    ])
  })

  it('reads attached agents back from a draft, and leaves other text whole', () => {
    const a = agentChip({ title: 'Go port deal and product fallbacks', ticket: 244 })!
    const b = agentChip({ title: 'WD-464 Manager max CPM per campaign', ticket: 225 })!
    const back = takeAgents(withAgents('line one\nline two', [a, b]))
    expect(back.text).toBe('line one\nline two')
    expect(back.agents.map((x) => x.sent)).toEqual([a.sent, b.sent])
    expect(back.agents.map((x) => x.label)).toEqual([a.label, b.label])
    expect(back.agents[1].ticket).toBe(225)
    expect(takeAgents('agent #244 is stuck, look')).toEqual({
      agents: [],
      text: 'agent #244 is stuck, look'
    })
    expect(takeAgents('plain').text).toBe('plain')
  })

  it('splits the attached agents off the top of a sent message for the bubble', () => {
    const a = agentChip({ title: 'Go port deal', ticket: 244 })!
    const { lead, rest } = leadingAgentRefs(withAgents('what now?', [a]))
    expect(lead).toEqual([{ key: null, ticket: 244, title: 'Go port deal' }])
    expect(rest).toBe('what now?')
    expect(leadingAgentRefs('tell agent #244 "x" to stop').lead).toEqual([])
  })
})
