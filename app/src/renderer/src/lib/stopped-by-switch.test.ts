import { expect, it } from 'vitest'
import { joinedTurn, sendAgainOf, withSend } from './stopped-by-switch'

const pic = { mediaType: 'image/png', data: 'x' }

it('one message goes again as it was, with its pictures and its quote', () => {
  const replyTo = { role: 'assistant' as const, text: 'Which one?' }
  expect(sendAgainOf([{ text: 'the blue one', images: [pic], replyTo }])).toEqual({ text: 'the blue one', images: [pic], replyTo })
})
it('several are one message, in the order they were sent, each beside what it was about', () => {
  expect(
    sendAgainOf([
      { text: 'first', images: [] },
      { text: 'then', images: [pic], replyTo: { role: 'assistant', text: 'Which one?' } }
    ])
  ).toEqual({ text: 'first\n\n[About: “Which one?”]\nthen', images: [pic] })
})
it('nothing to send, or something of it missing here: not offered', () => {
  expect(sendAgainOf([])).toBeNull()
  expect(sendAgainOf([{ text: 'look', images: [], partial: true }])).toBeNull()
})

const say = (text: string): { text: string; images: never[] } => ({ text, images: [] })
it('a message that starts a turn forgets the turn before; the next ones are added', () => {
  const sends = withSend(withSend([say('old')], say('first'), true), say('then'), false)
  expect(sendAgainOf(sends)?.text).toBe('first\n\nthen')
})
it('added to a turn this window did not see begin: never offered as if it were all of it', () => {
  // Begun by Superagent or the agent itself, nothing noted.
  expect(sendAgainOf(withSend([], say('added'), false))).toBeNull()
  // Joined when the chat was opened, with the message sent after or just before that was known.
  expect(sendAgainOf(withSend(joinedTurn([]), say('added'), false))).toBeNull()
  expect(sendAgainOf(joinedTurn(withSend([], say('added'), true)))).toBeNull()
  // Its end is the end of that: the next turn is whole again.
  expect(sendAgainOf(withSend(joinedTurn([say('added')]), say('next'), true))?.text).toBe('next')
})
