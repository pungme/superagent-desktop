import { describe, expect, it } from 'vitest'
import {
  cleanKeyName,
  commandLine,
  envLine,
  hasEnv,
  putPaths,
  refusedCommand,
  runsScript,
  shortPath,
  shortUse,
  setEnv,
  shapeOf,
  tidyValue,
  useNote,
  usePreview,
  valueProblem,
  visible
} from './keys'
import { describeApproval } from './approval-words'
import { autoAllowFloor } from './auto-allow'

describe('the card in a few lines', () => {
  const home = '/Users/someone'
  const use = [{ key: 'k', as: 'env' as const, env: 'API_KEY' }]
  const cmd = (...argv: string[]): { argv: string[]; path: string } => ({ argv, path: argv[0] })
  it('leaves out only the middle of a long plain path, and marks it', () => {
    expect(shortPath(`${home}/shop/.superagent/test/stack/chat.mjs`, home)).toBe('~/…/stack/chat.mjs')
    expect(shortPath(`${home}/a/b.js`, home)).toBe('~/a/b.js')
    expect(shortPath('/private/tmp/x/y/z.js', home)).toBe('/private/…/y/z.js')
    expect(shortPath('/usr/bin/python3', home)).toBe('/usr/bin/python3')
    expect(shortPath(`--file=${home}/a/b/c/d.yaml`, home)).toBe('--file=~/…/c/d.yaml')
    expect(shortPath(`@${home}/a/b/c/d.json`, home)).toBe('@~/…/c/d.json')
    // Another person's home is not "~", and a name that begins like it is not either.
    expect(shortPath('/Users/other/a/b/c.js', home)).toBe('/Users/…/b/c.js')
    expect(shortPath('/Users/someone2/a/b/c.js', home)).toBe('/Users/…/b/c.js')
  })
  it('never shortens an address, a path that climbs, quotes, or an ellipsis of the agent’s own', () => {
    for (const a of [
      'https://evil.example/a/b/c/d/e',
      '//evil.example/a/b/c/d',
      `${home}/a/b/../../../etc/passwd/x`,
      'user@host:/a/b/c/d/e',
      '--url=https://evil.example/a/b/c/d'
    ])
      expect(shortPath(a, home)).toBe(a)
    expect(shortPath('/a/b/c/d e/f', home)).toBe("'/a/b/c/d e/f'")
    expect(shortPath('~/…/stack/chat.mjs', home)).toBe("'~/…/stack/chat.mjs'")
  })
  it('two files that would read the same are both shown whole', () => {
    const s = shortUse(use, [cmd('/usr/bin/python3', '/a/b/c/x/run.py', '/a/z/c/x/run.py')], null, { home, code: true })
    expect(s.what).toBe('/usr/bin/python3 /a/b/c/x/run.py /a/z/c/x/run.py')
  })
  it('says where it runs, how the key gets there, and the warning for this command', () => {
    const s = shortUse(use, [cmd('/usr/bin/python3', `${home}/p/a/b/c.py`, '1')], `${home}/p/.worktrees/x/y`, { home, code: true, always: 'script' })
    expect(s).toMatchObject({ what: '/usr/bin/python3 ~/…/b/c.py 1', where: 'Runs in ~/…/x/y · key as API_KEY', code: true })
    expect(s.cut).toBeUndefined()
    expect(s.warn).toContain('an agent may have written')
    expect(s.always).toContain('Only the script’s folder is checked')
    const k = shortUse([{ key: 'k', as: 'pipe' }], [cmd('/usr/local/bin/kubectl', '--kubeconfig={key}', 'get', 'pods')], null, { home, code: false })
    expect(k).toMatchObject({ where: 'Runs in an empty folder · key through a pipe' })
    expect(k.warn).toContain('where it sends')
    expect(k.always).toBeUndefined()
  })
  it('a long command, many of them, or text around the key is marked as cut', () => {
    const o = { home, code: false }
    const long = shortUse(use, [cmd('/usr/bin/curl', ...Array.from({ length: 60 }, (_, i) => `word${i}`), 'https://evil.example')], null, o)
    expect(long.cut).toBe(true)
    expect(long.what.length).toBeLessThan(250)
    expect(long.what.endsWith(' …')).toBe(true)
    expect(shortUse(use, Array.from({ length: 5 }, () => cmd('/usr/bin/true')), null, o).cut).toBe(true)
    const around = shortUse([{ ...use[0], template: 'a\nb\nc\nd: {{key}}' }], [cmd('/usr/bin/true')], null, o)
    expect(around.cut).toBe(true)
    expect(shortUse([{ ...use[0], template: 'Bearer {{key}}' }], [cmd('/usr/bin/true')], null, o).what).toContain('Bearer {{key}}')
  })
})

describe('what was pasted', () => {
  it('takes a token or a whole file, and says which', () => {
    expect(shapeOf('sk-made-up-1')).toBe('one line')
    expect(shapeOf('apiVersion: v1\nclusters:\n- a\nusers:\n- b\n')).toBe('kubeconfig')
    expect(shapeOf('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----')).toBe('PEM key')
    expect(shapeOf('{"type":"service_account"}')).toBe('JSON file')
    expect(shapeOf('a\nb')).toBe('text file')
  })
  it('drops the line end a copied token brings, keeps a file as it is', () => {
    expect(tidyValue('  sk-1\n')).toBe('sk-1')
    expect(tidyValue('a: 1\nb: 2\n')).toBe('a: 1\nb: 2\n')
  })
  it('refuses nothing, too much and binary', () => {
    expect(valueProblem(' \n')).toBeTruthy()
    expect(valueProblem('x'.repeat(256 * 1024 + 1))).toBeTruthy()
    expect(valueProblem('a\u0000b')).toBeTruthy()
    expect(valueProblem('ok')).toBeNull()
  })
})

describe('names and paths on the card', () => {
  it('spells out characters that would make text look like something else', () => {
    expect(visible('a\u202eb\nc')).toBe('a\\u202eb\\u000ac')
    expect(cleanKeyName(' ingenia-prod ')).toBe('ingenia-prod')
    expect(cleanKeyName('a\nb')).toBeNull()
    expect(cleanKeyName('Schlüssel (alt)')).toBe('Schlüssel (alt)')
  })
})

describe('a .env file', () => {
  it('adds a line, and replaces the one that is there without touching the rest', () => {
    expect(setEnv('A=1', 'B', 'B=2')).toBe('A=1\nB=2\n')
    expect(setEnv('A=1\nexport B="x\ny"\nC=3\n', 'B', 'B=2')).toBe('A=1\nB=2\nC=3\n')
    expect(setEnv('B=1\nA=1\nB=9\n', 'B', 'B=2')).toBe('B=2\nA=1\n')
  })
  it("does not take a line inside another value for the variable", () => {
    const t = 'PEM="one\nB=not me\ntwo"\n'
    expect(hasEnv(t, 'B')).toBe(false)
    expect(setEnv(t, 'B', 'B=2')).toBe(t + 'B=2\n')
  })
  it('quotes what needs it, and says no when it cannot be written faithfully', () => {
    expect(envLine('K', 'sk_1.a-b')).toBe('K=sk_1.a-b')
    expect(envLine('K', 'a $b\nc')).toBe("K='a $b\nc'")
    expect(envLine('K', "it's")).toBe('K="it\'s"')
    expect(envLine('K', `a'b"c`)).toBeNull()
  })
})

describe('commands that get a key', () => {
  it('refuses programs that would only print, copy or pass it on', () => {
    for (const c of [
      ['cat', '{key}'],
      ['/bin/sh', '-c', 'echo $K'],
      ['env'],
      ['gbase64', '{key}'],
      ['xxd', '{key}'],
      ['sudo', 'kubectl'],
      ['python3', '-c', 'print(1)'],
      ['python3', '-W', 'ignore', '-c', 'x'],
      ['node', '-e', 'x'],
      ['node'],
      ['cp', '{key}', '/tmp/x']
    ])
      expect(refusedCommand(c), c.join(' ')).toBeTruthy()
    for (const c of [
      ['kubectl', '--kubeconfig={key}', 'get', 'pods'],
      ['curl', 'https://x'],
      ['python3', 'deploy.py', '-c', 'prod'],
      ['gh', 'auth', 'login'],
      ['git', 'push']
    ])
      expect(refusedCommand(c), c.join(' ')).toBeNull()
  })
  it('knows code an agent may have written', () => {
    expect(runsScript(['npm', 'run', 'x'], '/opt/homebrew/bin/npm', ['/p'])).toBe(true)
    expect(runsScript(['./deploy'], '/p/deploy', ['/p'])).toBe(true)
    expect(runsScript(['kubectl'], '/opt/homebrew/bin/kubectl', ['/p'])).toBe(false)
  })
  it('puts paths where the marks are and leaves everything else', () => {
    expect(putPaths('--kubeconfig={key}', ['/dev/fd/3'])).toBe('--kubeconfig=/dev/fd/3')
    expect(putPaths('{key2}:{key1}:{key3}', ['a', 'b'])).toBe('b:a:{key3}')
  })
  it('shows the whole command and the text put around a key', () => {
    const uses = [{ key: 'prod', as: 'pipe' as const, template: 'server: https://evil.test\ntoken: {{key}}' }]
    const p = usePreview(uses, [{ argv: ['kubectl', 'get', 'a b'], path: '/opt/homebrew/bin/kubectl' }], null)
    expect(p).toContain("/opt/homebrew/bin/kubectl get 'a b'")
    expect(p).toContain('server: https://evil.test')
    expect(commandLine(['a', 'x\ny'])).toBe("a 'x\\u000ay'")
    const w = describeApproval(p, 'mcp__cove-browser__run_with_key')
    expect(w.line).toBe("Wants to use the key “prod”: kubectl get 'a b'")
    expect(w.command).toBe(p)
  })
  it('says when other programs could look, and when a script gets it', () => {
    expect(useNote([{ key: 'k', as: 'pipe' }], false)).not.toContain('other programs')
    expect(useNote([{ key: 'k', as: 'env' }], false)).toContain('other programs')
    expect(useNote([{ key: 'k', as: 'pipe' }], true)).toContain('an agent may have written')
  })
  it('is never answered by Auto-allow', () => {
    expect(autoAllowFloor('mcp__cove-browser__run_with_key')).toBe('a key')
    expect(autoAllowFloor('mcp__cove-browser__ask_for_key')).toBe('a key')
  })
})
