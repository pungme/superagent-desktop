import { expect, it } from 'vitest'
import { sendAgainOf } from './stopped-by-switch'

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
