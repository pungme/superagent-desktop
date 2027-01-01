import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { Answers } from './Answers'
import { BrowserAsk, HandoffAsk, LoginAsk } from './GuardAsks'
import { KeyUseCard } from './KeyCard'
import { PermissionButtons } from './PermissionButtons'

// 2027-01-01, "allow should always be on the right".

const words = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<kbd>.*?<\/kbd>/g, '').replace(/<[^>]+>/g, '').trim())
const draw = (c: ComponentType<never>, props: object): string[] =>
  words(renderToStaticMarkup(createElement(c as ComponentType<object>, props)))
const ask = (more: object): object => ({
  ask: { requestId: 'r', workspaceId: 'w', sessionId: 'c', toolName: 'Safari', kind: 'login', preview: 'Sign in to a.example', ...more },
  agentName: 'Claude',
  onAnswer: vi.fn()
})

it('the shared order: no, wider yes, yes', () => {
  const b = (t: string): React.JSX.Element => createElement('button', null, t)
  expect(draw(Answers, { no: b('Deny'), wider: b('Always allow'), yes: b('Allow') })).toEqual(['Deny', 'Always allow', 'Allow'])
})

it('a permission: Allow is the last button, also with its extras', () => {
  const on = { onAllow: vi.fn(), onDeny: vi.fn(), keys: true }
  expect(draw(PermissionButtons, on)).toEqual(['Deny', 'Allow'])
  const extra = createElement('button', null, 'Allow for this turn')
  expect(draw(PermissionButtons, { ...on, onInspect: vi.fn(), extra })).toEqual(['Deny', 'Inspect', 'Allow for this turn', 'Allow'])
})

it('a login, a key, the person’s own browser, something by hand', () => {
  expect(draw(LoginAsk, ask({}))).toEqual(['Deny', 'Always for this project', 'Allow once'])
  expect(draw(LoginAsk, ask({ why: 'A page asked for it.' }))).toEqual(['Deny', 'Allow once'])
  const card = { says: 's', note: 'n', always: 'a', hour: 'h' }
  expect(draw(KeyUseCard, ask({ preview: 'Use the key X in:\nnpm run x', card })).slice(-4)).toEqual(['Deny', 'Always allow', 'Allow for 1 hour', 'Allow once'])
  expect(draw(BrowserAsk, ask({ kind: 'browser' }))).toEqual(['Stay here', 'Use Safari'])
  expect(draw(HandoffAsk, ask({ kind: 'handoff' }))).toEqual(['Skip', 'Open Safari', 'Done'])
})

/** Every button in the order it is written, over all of the app's own screens. */
it('no screen writes a no, or a wider yes, after its plain Allow', () => {
  const root = join(__dirname, '..')
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))
  const NO = /^(Deny|Don.t (Allow|allow|run)|Not now|Cancel|Skip)$/
  const WIDE = /^(Always|Allow for|Allow the rest|Auto-allow)/
  const PLAIN = /^(Allow|Allow once|Only This Time)$/
  const wrong: string[] = []
  let plain = 0
  for (const f of files) {
    // An arrow in a handler is no end of a tag.
    const src = readFileSync(join(root, f), 'utf8').replaceAll('=>', '=~')
    const found = [...src.matchAll(/<button\b[^>]*>([^<]*)<\/button>/g)].map((m) => {
      const t = m[1].replace(/\{kbd\(.*?\)\}/, '').trim()
      const choice = /^\{.*\? '([^']+)' : '([^']+)'\}$/s.exec(t)
      return { said: choice ? [choice[1], choice[2]] : [t], at: m.index, end: m.index + m[0].length }
    })
    found.forEach((b, i) => {
      if (!b.said.some((t) => PLAIN.test(t))) return
      plain++
      const next = found[i + 1]
      // The same row: nothing closes between them.
      if (next && !/<\/(div|span|section)>/.test(src.slice(b.end, next.at)) && next.said.some((t) => NO.test(t) || WIDE.test(t)))
        wrong.push(`${f}: "${b.said}" stands before "${next.said}"`)
    })
  }
  expect(wrong).toEqual([])
  // The scan still finds them.
  expect(plain).toBeGreaterThanOrEqual(5)
})
