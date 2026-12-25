import { describe, expect, it } from 'vitest'
import { echoForms, holdsEcho } from './login-echo'

const PW = 'Hand-f1lled&S3cret-77'
const back = [...PW].reverse().join('')
const b64 = (s: string): string => Buffer.from(s).toString('base64')

describe('a password said back by the page after', () => {
  it('is known plain, encoded, escaped and backwards', () => {
    const forms = echoForms(PW)
    for (const s of [
      PW,
      back,
      encodeURIComponent(PW),
      PW.replace('&', '&amp;'),
      b64(PW),
      b64(back),
      [...b64(PW)].reverse().join(''),
      Buffer.from(PW).toString('hex')
    ])
      expect(holdsEcho(`<p>before ${s} after</p>`, forms), s).toBe(true)
  })
  it('is not found where it is not, and one too short to tell is not looked for', () => {
    expect(holdsEcho('Welcome in, me@acme.test', echoForms(PW))).toBe(false)
    expect(echoForms('ab')).toEqual([])
    expect(echoForms('')).toEqual([])
  })
})
