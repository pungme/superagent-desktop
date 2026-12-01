import { describe, expect, it } from 'vitest'
import { cleanedText, cleanupRequest, cleanupWithClaude, CLEANUP_MODEL } from './dictation-cleanup'
import { frame } from './dictation-frames'

describe('cleanupRequest', () => {
  it('asks Haiku, without thinking, with the transcript, the names and the chat', () => {
    const body = cleanupRequest({
      raw: 'um tell agent two oh seven to rebase',
      words: ['Superagent', '#207 Payment flow', 'Superagent'],
      before: 'Hi,',
      context: 'Agent: done.'
    }) as {
      model: string
      thinking: unknown
      messages: Array<{ content: string }>
      system: Array<{ text: string }>
    }
    expect(body.model).toBe(CLEANUP_MODEL)
    expect(body.model).toBe('claude-haiku-5-5')
    expect(body.thinking).toEqual({ type: 'disabled' })
    // The first system block is what a subscription token needs.
    expect(body.system[0].text).toMatch(/Claude Code/)
    const msg = body.messages[0].content
    expect(msg).toContain('<transcript>\num tell agent two oh seven to rebase\n</transcript>')
    expect(msg).toContain('#207 Payment flow')
    expect(msg.match(/Superagent/g)?.length).toBe(1) // names once
    expect(msg).toContain('<already_typed>\nHi,')
    expect(msg).toContain('<conversation>\nAgent: done.')
  })
  it('leaves out what it was not given', () => {
    const msg = (cleanupRequest({ raw: 'hello there' }) as { messages: Array<{ content: string }> })
      .messages[0].content
    expect(msg).toBe('<transcript>\nhello there\n</transcript>')
  })
})

describe('cleanedText', () => {
  it('takes a rewrite', () => {
    expect(cleanedText('um lets meet at three no at four', "Let's meet at 4.")).toBe(
      "Let's meet at 4."
    )
  })
  it('drops quotes and tags the model may wrap it in', () => {
    expect(cleanedText('hello there friend', '"Hello there, friend."')).toBe('Hello there, friend.')
    expect(cleanedText('hello there friend', '<transcript>Hello there, friend.</transcript>')).toBe(
      'Hello there, friend.'
    )
  })
  it('keeps the raw words when the answer is not a rewrite', () => {
    const raw = 'what is the capital of France'
    const answer =
      'The capital of France is Paris. It has been the capital since the tenth century and is the largest city in the country by far.'
    expect(cleanedText(raw, answer)).toBeNull()
    expect(cleanedText('please fix the login page now', '')).toBeNull()
  })
  it('lets filler alone come out as nothing', () => {
    expect(cleanedText('um uh', '')).toBe('')
  })
})

type FakeFetch = Parameters<typeof cleanupWithClaude>[2]
const answering =
  (status: number, body: unknown): FakeFetch =>
  async () => ({ ok: status < 400, status, json: async () => body })

describe('cleanupWithClaude', () => {
  it('returns the cleaned text', async () => {
    const r = await cleanupWithClaude(
      't',
      { raw: 'um tell agent two oh seven to push' },
      answering(200, { content: [{ type: 'text', text: 'Tell #207 to push.' }] })
    )
    expect(r).toEqual(expect.objectContaining({ text: 'Tell #207 to push.', cleaned: true }))
  })
  it('keeps the raw words on a refusal, an HTTP error or no network', async () => {
    const raw = 'tell agent two oh seven to push'
    const refused = await cleanupWithClaude(
      't',
      { raw },
      answering(200, { stop_reason: 'refusal', content: [] })
    )
    expect(refused).toEqual(expect.objectContaining({ text: raw, cleaned: false, why: 'refusal' }))
    const limited = await cleanupWithClaude('t', { raw }, answering(429, {}))
    expect(limited).toEqual(expect.objectContaining({ text: raw, cleaned: false, why: 'http 429' }))
    const offline = await cleanupWithClaude('t', { raw }, async () => {
      throw new TypeError('fetch failed')
    })
    expect(offline).toEqual(expect.objectContaining({ text: raw, cleaned: false, why: 'network' }))
  })
  it('gives up after its time and keeps the raw words', async () => {
    const slow: FakeFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        ;(init.signal as AbortSignal).addEventListener('abort', () =>
          reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
        )
      })
    const r = await cleanupWithClaude('t', { raw: 'hello there friend' }, slow, 50)
    expect(r).toEqual(
      expect.objectContaining({ text: 'hello there friend', cleaned: false, why: 'timeout' })
    )
  })
  it('sends nothing for nothing', async () => {
    let called = false
    const r = await cleanupWithClaude('t', { raw: '  ' }, async () => {
      called = true
      return { ok: true, status: 200, json: async () => ({}) }
    })
    expect(called).toBe(false)
    expect(r.text).toBe('')
  })
})

describe('frame', () => {
  it('is kind, little-endian length, payload', () => {
    const f = frame('A', new Uint8Array(new Float32Array([0.5, -0.5]).buffer))
    expect(f.toString('ascii', 0, 1)).toBe('A')
    expect(f.readUInt32LE(1)).toBe(8)
    expect(f.readFloatLE(5)).toBe(0.5)
    expect(f.readFloatLE(9)).toBe(-0.5)
    expect(frame('E').length).toBe(5)
  })
})
