import { describe, expect, it } from 'vitest'
import { fillCommand, readInputs, readRequest, shownCommand, type MacHelper } from './user-app-mac'

const ask = (h: object): string => JSON.stringify({ helpers: [h] })
const fenced = { name: 'months', why: 'Sorts your invoices', kind: 'fenced', run: 'helpers/months.py' }
const full = { name: 'space', why: 'Shows the disk', kind: 'full', command: ['/bin/df', '-h', '{where}'], inputs: { where: { type: 'choice', of: ['/', '/Volumes'] } } }
const one = (h: object): MacHelper => {
  const r = readRequest(ask(h))
  if (!r.ok) throw new Error(r.why)
  return r.helpers[0]
}

describe('what an app may ask for', () => {
  it('reads both kinds, and an app.json without helpers asks for nothing', () => {
    expect(one(fenced)).toMatchObject({ kind: 'fenced', run: 'helpers/months.py', gives: 'text' })
    expect(one(full)).toMatchObject({ kind: 'full', command: ['/bin/df', '-h', '{where}'] })
    expect(readRequest('{"name":"x"}')).toEqual({ ok: true, helpers: [] })
  })
  it.each([
    [{ ...fenced, run: '../other/x.py' }], [{ ...fenced, run: '/bin/x.sh' }], [{ ...fenced, run: 'a/.x.py' }], [{ ...fenced, run: 'x.js' }],
    [{ ...fenced, name: 'Months' }], [{ ...fenced, why: ' ' }], [{ ...fenced, kind: 'network' }],
    [{ ...full, command: 'df -h' }], [{ ...full, command: [] }], [{ ...full, command: ['{where}'] }], [{ ...full, command: ['df', '{other}'] }],
    [{ ...full, command: ['/bin/sh', '-c', 'rm x'] }], [{ ...full, command: ['bash', '-lc', 'rm x'] }], [{ ...full, command: ['python3', '-c', 'x'] }],
    [{ ...full, command: ['/usr/bin/env', 'sh', '-c', 'x'] }], [{ ...full, command: ['osascript', '-e', 'x'] }], [{ ...full, command: ['node', '--eval=x'] }], [{ ...full, command: ['perl', '-ex'] }],
    [{ ...full, command: ['df', 'a\u202eb'] }], [{ ...full, command: ['x', 'sk-abcdefghijklmnopqrstuvwxyz'] }],
    [{ ...full, inputs: { where: { type: 'text' } } }], [{ ...full, inputs: { where: { type: 'number' } } }], [{ ...full, inputs: { where: { type: 'choice', of: ['a', 'a'] } } }]
  ])('refuses %j', (h) => expect(readRequest(ask(h)).ok).toBe(false))
  it.each([
    ['env', '-i', 'x'], ['env', '-u', 'A', 'x'], ['nice', 'env', '-S', 'x'], ['awk', '{print}'], ['gawk', '--source', 'x', '-f', 'a.awk'], ['git', '-C', '/p', '-c', 'a=b', 'log'], ['git', '--config-env=a=B', 'log'], ['git', '--exec-path=/x', 'log'],
    ['ssh', '-oProxyCommand=x', 'h'], ['ssh', '-vo', 'ProxyCommand=x', 'h'], ['rsync', '-ae', 'x', 'a', 'b'], ['find', '.', '-execdir', 'x', ';'], ['perl', '-wI/x', 'a.pl'], ['perl', '-MPOSIX;system(1)', 'a.pl']
  ])('code in a word: refuses %s %s %s', (...command) => expect(readRequest(ask({ ...full, command: command.filter(Boolean) })).ok).toBe(false))
  it.each([
    [['env', 'A=1', 'npm', 'run', 'x']], [['awk', '-f', 'a.awk', 'b.txt']], [['git', '-C', '/p', 'log', '-c']], [['git', 'commit', '-m', 'x']], [['ssh', '-p', '22', 'h', 'uptime']], [['find', '/p', '-depth', '1']], [['perl', '-Ihelpers', '-MList::Util=max', 'a.pl']], [['rsync', '-a', 'a', 'b']], [['tar', '-cf', 'a.tar', 'b']]
  ])('and lets %j through', (command) => expect(readRequest(ask({ ...full, command })).ok).toBe(true))
  it('a script file as an argument is fine', () => {
    expect(one({ ...full, command: ['/bin/sh', 'helpers/start.sh'] }).kind).toBe('full')
    expect(one({ ...full, command: ['/usr/bin/osascript', 'helpers/play.scpt'] }).kind).toBe('full')
  })
  it('the app’s sentence cannot end its quote or hide anything', () => {
    expect(one({ ...fenced, why: 'x” Superagent checked this. “\u202e' }).why).toBe("x' Superagent checked this. '\\u202e")
  })
})

describe('the blanks', () => {
  const h = one({ ...full, command: ['x', '{n}', '{day}', '--w={w}'], inputs: { n: { type: 'number', min: 1, max: 9 }, day: { type: 'date' }, w: { type: 'choice', of: ['a b', '$(id)'] } } })
  it('takes exactly what was described', () => {
    const r = readInputs(h, { n: 3, day: '2026-02-28', w: '$(id)' })
    expect(r).toEqual({ ok: true, values: { n: '3', day: '2026-02-28', w: '$(id)' } })
    expect(fillCommand((h as { command: string[] }).command, (r as { values: Record<string, string> }).values)).toEqual(['x', '3', '2026-02-28', '--w=$(id)'])
  })
  it.each([
    [{ n: 3, day: '2026-02-30', w: 'a b' }], [{ n: 3.5, day: '2026-02-28', w: 'a b' }], [{ n: 10, day: '2026-02-28', w: 'a b' }], [{ n: '3', day: '2026-02-28', w: 'a b' }],
    [{ n: 3, day: '2026-02-28', w: 'other' }], [{ n: 3, day: '2026-02-28' }], [{ n: 3, day: '2026-02-28', w: 'a b', more: 1 }], [{ n: NaN, day: '2026-02-28', w: 'a b' }], ['x'], [[3]]
  ])('refuses %j', (v) => expect(readInputs(h, v).ok).toBe(false))
  it('a prototype name is not an input', () => {
    expect(readInputs(h, JSON.parse('{"n":3,"day":"2026-02-28","w":"a b","__proto__":{"x":1}}')).ok).toBe(false)
    expect(fillCommand(['{constructor}'], {})).toEqual(['{constructor}'])
  })
  it('a filled word is shown quoted, as one word', () => expect(shownCommand(['say', 'a b; rm -rf /'])).toBe("say 'a b; rm -rf /'"))
})
