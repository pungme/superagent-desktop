import { describe, expect, it } from 'vitest'
import {
  MAX_SPOKEN_CHARS,
  clickWhileSpeaking,
  micMayListen,
  sayArgs,
  shouldSpeak,
  speakable
} from './speak'

describe('shouldSpeak', () => {
  it('reads a spoken request aloud', () => {
    expect(shouldSpeak({ askedBy: 'spoken', muted: false, answer: 'Done. I opened it.' })).toBe(true)
  })
  it('stays silent for a typed request', () => {
    expect(shouldSpeak({ askedBy: 'typed', muted: false, answer: 'Done.' })).toBe(false)
  })
  it('stays silent when muted', () => {
    expect(shouldSpeak({ askedBy: 'spoken', muted: true, answer: 'Done.' })).toBe(false)
  })
  it('has nothing to say for an answer that is only code or choices', () => {
    const only = '```ask\n{"question":"Which?","options":[{"label":"A"}]}\n```'
    expect(shouldSpeak({ askedBy: 'spoken', muted: false, answer: only })).toBe(false)
    expect(shouldSpeak({ askedBy: 'spoken', muted: false, answer: '' })).toBe(false)
  })
})

describe('speakable', () => {
  it('drops code, ask blocks, links and marks but keeps the words', () => {
    const md =
      '## Done\n\nI **fixed** the [login page](https://x.test/a) in `auth.ts`.\n\n```ts\nconst a = 1\n```\n\n- one\n- two\n\n```ask\n{"q":1}\n```'
    expect(speakable(md)).toBe('Done I fixed the login page in auth.ts. one two')
  })
  it('drops bare addresses and pictures', () => {
    expect(speakable('See https://example.com/x now ![shot](/tmp/a.png) ok')).toBe('See now ok')
  })
  it('cuts a long answer at a sentence end', () => {
    const long = 'This is a sentence about things. '.repeat(60)
    const out = speakable(long)
    expect(out.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS)
    expect(out.endsWith('.')).toBe(true)
  })
  it('cuts an unfinished fence without reading it', () => {
    expect(speakable('All good.\n```js\nlet x')).toBe('All good.')
  })
})

describe('the voice and the microphone', () => {
  it('pauses the microphone while it speaks', () => {
    expect(micMayListen(true)).toBe(false)
    expect(micMayListen(false)).toBe(true)
  })
  it('a click while it speaks only cuts it off', () => {
    expect(clickWhileSpeaking(true)).toBe('cut-off')
    expect(clickWhileSpeaking(false)).toBe('normal')
  })
  it('puts the text after -- so it is never a flag', () => {
    expect(sayArgs('-v evil')).toEqual(['--', '-v evil'])
    expect(sayArgs('hi', 'Samantha')).toEqual(['-v', 'Samantha', '--', 'hi'])
    expect(sayArgs('hi', '$(rm -rf)')).toEqual(['--', 'hi'])
  })
})
