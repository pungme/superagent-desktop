import { describe, expect, it } from 'vitest'
import { echoForms, formsIn, saysAgain, stateHolds } from './login-echo'

const PW = 'Hand-f1lled&S3cret-77'
const back = [...PW].reverse().join('')
const b64 = (s: string): string => Buffer.from(s).toString('base64')

describe('a password said back by the page after', () => {
  it('is known plain, encoded, escaped and backwards', () => {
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
      for (const page of [
        { text: `<p>before ${s} after</p>`, fields: [] },
        { text: '', fields: [`x${s}`] }
      ])
        expect(saysAgain(page, PW, new Set()), s).toBe(true)
  })
  it('is not found where it is not, and one too short to tell is not looked for', () => {
    expect(saysAgain({ text: 'Welcome in, me@acme.test', fields: [''] }, PW, new Set())).toBe(false)
    expect(echoForms('ab')).toEqual([])
    expect(echoForms('')).toEqual([])
  })
  it('a plain word, or what the page said before the fill, counts only as the value of a field', () => {
    const page = (text: string, ...fields: string[]): { text: string; fields: string[] } => ({
      text,
      fields
    })
    expect(saysAgain(page('you are welcome'), 'welcome', new Set())).toBe(false)
    expect(saysAgain(page('', 'you are welcome'), 'welcome', new Set())).toBe(false)
    expect(saysAgain(page('', 'welcome'), 'welcome', new Set())).toBe(true)
    expect(saysAgain(page(b64('welcome')), 'welcome', new Set())).toBe(true)
    const known = new Set(formsIn('Use demo-login-1 to try it', 'demo-login-1'))
    expect(saysAgain(page('Use demo-login-1'), 'demo-login-1', known)).toBe(false)
    expect(saysAgain(page('Use demo-login-1'), 'demo-login-1', new Set())).toBe(true)
    expect(saysAgain(page('', 'demo-login-1'), 'demo-login-1', known)).toBe(true)
  })
  it('finds it in what the browser kept of a page', () => {
    const state = Buffer.concat([Buffer.from([1, 2, 3]), Buffer.from(PW, 'utf16le')])
    expect(stateHolds(state.toString('base64'), PW)).toBe(true)
    expect(stateHolds(b64('nothing'), PW)).toBe(false)
    expect(stateHolds(undefined, PW)).toBe(false)
  })
})
