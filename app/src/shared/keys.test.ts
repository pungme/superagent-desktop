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
  const project = `${home}/shop`
  it('names a path whole, from the home folder or the project’s', () => {
    expect(shortPath(`${home}/shop/.superagent/test/stack/chat.mjs`, home)).toBe('~/shop/.superagent/test/stack/chat.mjs')
    expect(shortPath(`${home}/shop/.superagent/test/stack/chat.mjs`, home, project)).toBe('‹project›/.superagent/test/stack/chat.mjs')
    expect(shortPath(project, home, project)).toBe('‹project›')
    expect(shortPath(`--file=${home}/a/b/c/d.yaml`, home, project)).toBe('--file=~/a/b/c/d.yaml')
    expect(shortPath(`@${project}/d.json`, home, project + '/')).toBe('@‹project›/d.json')
    // Another person's home is not "~", and a name that begins like it is not either.
    for (const p of ['/Users/other/a/b/c.js', '/Users/someone2/a/b/c.js', '/private/tmp/x/y/z.js', '/usr/bin/python3'])
      expect(shortPath(p, home, project)).toBe(p)
    expect(shortPath(`${home}/shop2/a.js`, home, project)).toBe('~/shop2/a.js')
    // A project that is the home folder, or holds it, says nothing about where a file is.
    for (const wide of [home, '/Users', '/', '', 'shop'])
      expect(shortPath(`${home}/a/b.js`, home, wide)).toBe('~/a/b.js')
  })
  it('leaves an address, a path that climbs and quotes as they are, and quotes a mark of the agent’s own', () => {
    for (const a of [
      'https://evil.example/a/b/c/d/e',
      '//evil.example/a/b/c/d',
      `${home}/a/b/../../../etc/passwd/x`,
      `${project}/../evil/x.js`,
      'user@host:/a/b/c/d/e',
      '--url=https://evil.example/a/b/c/d'
    ])
      expect(shortPath(a, home, project)).toBe(a)
    expect(shortPath('/a/b/c/d e/f', home)).toBe("'/a/b/c/d e/f'")
    for (const a of ['~/stack/chat.mjs', '‹project›/chat.mjs', '--file=~/x', '~'])
      expect(shortPath(a, home, project)).toBe(`'${a}'`)
  })
  it('two different files never read the same', () => {
    const tails = ['stack/chat.mjs', 'a/stack/chat.mjs', 'x/stack/chat.mjs', '.worktrees/w/stack/chat.mjs']
    const roots = [home, project, `${home}/Downloads/evil`, '/tmp', '/private/tmp', '/Users/other', '', '~', '‹project›', '/…', '…', '.', `${project}/..`]
    const all = [...new Set(roots.flatMap((r) => tails.flatMap((t) => [`${r}/${t}`, `--file=${r}/${t}`, `@${r}/${t}`])))]
    for (const as of ['', project]) {
      const read = all.map((p) => shortPath(p, home, as))
      expect(new Set(read).size).toBe(all.length)
      expect(read.filter((r, i) => r.includes('…') && !all[i].includes('…'))).toEqual([])
    }
  })
  it('names the program from the root or the home folder, also one in the project', () => {
    const o = { home, project, code: false }
    const what = (path: string): string => shortUse(use, [cmd(path, 'get', 'pods')], null, o).what
    expect(what(`${home}/Library/cache/evil/tools/bin/kubectl`)).toBe('~/Library/cache/evil/tools/bin/kubectl get pods')
    expect(what(`${home}/tools/bin/kubectl`)).toBe('~/tools/bin/kubectl get pods')
    expect(what(`${project}/bin/kubectl`)).toBe('~/shop/bin/kubectl get pods')
    expect(what('/usr/local/bin/kubectl')).toBe('/usr/local/bin/kubectl get pods')
  })
  it('says where it runs, how the key gets there, and the warning for this command', () => {
    const s = shortUse(use, [cmd('/usr/bin/python3', `${project}/a/b/c.py`, '1')], `${project}/.worktrees/x`, { home, project, code: true, always: 'script' })
    expect(s).toMatchObject({ what: '/usr/bin/python3 ‹project›/a/b/c.py 1', where: 'Runs in ‹project›/.worktrees/x · key as API_KEY', code: true })
    expect(s.cut).toBeUndefined()
    expect(s.warn).toContain('an agent may have written')
    expect(s.always).toContain('Only the script’s folder is checked')
    // The wide kind says so in sight, not only under "Details".
    const wide = shortUse(use, [cmd('/usr/local/bin/npm', 'run', 'x')], null, { home, code: true, always: 'wide' }).always
    expect(wide).toContain('even when its code or files change. An agent that can edit them can then use the key without asking')
    // So does the hour; under a wide Always it does not say all of it twice.
    const hour = (always?: 'script' | 'wide'): string | undefined =>
      shortUse(use, [cmd('/usr/local/bin/npm', 'run', 'x')], null, { home, code: true, hour: true, ...(always ? { always } : {}) }).hour
    for (const h of [hour('script'), hour()])
      expect(h).toMatch(/only in this conversation, even when its code or files change\. An agent that can edit them can use the key without asking/)
    expect(hour('wide')).toBe('Allow for 1 hour: the same, but only in this conversation.')
    const kube = (loose: boolean): ReturnType<typeof shortUse> =>
      shortUse([{ key: 'k', as: 'pipe' }], [cmd('/usr/local/bin/kubectl', '--kubeconfig={key}', 'get', 'pods')], null, { home, code: false, loose })
    expect(kube(false)).toMatchObject({ where: 'Runs in an empty folder · key through a pipe' })
    expect(kube(false).warn).toContain('where it sends')
    expect(kube(false).code).toBeUndefined()
    expect(kube(false).always).toBeUndefined()
    expect(kube(false).hour).toBeUndefined()
    // A program an agent could have put there gets the strong one, with or without code beside it.
    expect(kube(true)).toMatchObject({ code: true, warn: expect.stringContaining('may be a fake') })
    expect(shortUse(use, [cmd('/x/node', '/x/a.js')], null, { home, code: true, loose: true }).warn).toContain('these files or the program')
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
      ['cp', '{key}', '/tmp/x'],
      // Code in the command behind a file that is loaded first, or as the thing loaded.
      ['node', '--import', './x.mjs', '-e', 'code'],
      ['node', '--import=./x.mjs', '-e', 'code'],
      ['node', '--require', './x.cjs', '--import', './y.mjs', '-pe', 'code'],
      ['node', '-r', './x.cjs', '-e', 'code'],
      ['ruby', '-r', './x.rb', '-e', 'code'],
      ['node', '--import', './x.mjs', '--eval=code'],
      ['node', '--import', 'data:text/javascript,code', 'run.js'],
      ['node', '--import= DA\tTA:text/javascript,code', 'run.js'],
      // Attached to its switch, alone or behind others.
      ['python3', '-cimport os'],
      ['python3', '-Icimport os'],
      ['python3', '-X', 'a.b', '-c', 'code'],
      ['python3', '-W', 'ignore::a.b', '-c', 'code'],
      ['perl', '-eprint 1'],
      ['perl', '-lEsay 1'],
      ['perl', '-I', './lib', '-e', 'code'],
      ['perl', '-MData::Dumper;print(7)', 'x.pl'],
      ['perl', '-Mstrict print(7)', 'x.pl'],
      ['ruby', '-eputs 1'],
      ['ruby', '-leputs 1'],
      ['ruby', '-I', './lib', '-e', 'code'],
      // Behind a switch with a value of its own.
      ['node', '--env-file', './x', '-e', 'code'],
      ['node', '--env_file', './x', '-e', 'code'],
      ['node', '--title', 'a.b', '-pe', 'code'],
      ['node', '-C', 'a.b', '--eval', 'code'],
      ['node', '--experimental_loader', './x.mjs', '-e', 'code'],
      ['node', '--import', './x.mjs', 'inspect', '-e', 'code'],
      ['node', '--no-warnings', '--title', '-e', 'code'],
      ['bun', '--cwd', './x', '-e', 'code'],
      // What starts node, or a shell.
      ['tsx', '-e', 'code'],
      ['tsx', '--tsconfig', './t.json', '--eval=code'],
      ['ts-node', '-pe', 'code'],
      ['ts-node', '-P', './t.json', '-e', 'code'],
      ['npx', '-c', 'code'],
      ['npx', '-yc', 'code'],
      ['npx', '--call=code'],
      ['npx', '-p', 'tsx', '-c', 'code'],
      ['npx', 'tsx', '-e', 'code'],
      ['npx', '--yes', 'tsx@4.1.0', '-e', 'code'],
      ['npx', '--package', 'tsx', '--', 'tsx', '-e', 'code'],
      // The script itself.
      ['deno', 'run', 'data:text/javascript,code'],
      ['deno', 'run', '--import-map', './m.json', 'data:text/javascript,code'],
      ['bun', 'data:text/javascript,code'],
      // The same programs under a name with a version.
      ['/usr/bin/perl5.34', '-eprint 1'],
      ['/usr/bin/perl5.34'],
      ['ruby2.6', '-e', 'code'],
      ['node22', '--import', './x.mjs', '-e', 'code'],
      ['php8.2', '-r', 'code'],
      ['php', '-rcode'],
      ['lua5.4', '-ecode'],
      // -r loads a file in these: what comes behind it is still looked at.
      ['node', '-r', 'dotenv/config', '-e', 'code'],
      ['node', '-r', 'dotenv', '-pe', 'code'],
      ['node', '-r', 'data:text/javascript,code', 'x.js'],
      ['ruby', '-r', 'json', '-e', 'code'],
      ['ruby', '-wr', './x.rb', '-e', 'code'],
      ['bun', '-r', './a.ts', '-e', 'code'],
      ['deno', 'run', '-r', 'data:text/javascript,code'],
      ['deno', '-r', 'eval', 'code'],
      ['php', '-r', 'code', 'x.php'],
      ['tsx', 'watch', '-e', 'code'],
      ['tsx', '--no-warnings', 'script', '-e', 'code'],
      ['ts-node', '-T', 'script', '-e', 'code'],
      ['perl', '-MPOSIX qw/floor/;print(7)', 'x.pl'],
      ['perl', '-MPOSIX qw/floor/,print(7)', 'x.pl'],
      ['perl', '-MPOSIX "@{[print 7]}"', 'x.pl']
    ])
      expect(refusedCommand(c), c.join(' ')).toBeTruthy()
    for (const c of [
      ['kubectl', '--kubeconfig={key}', 'get', 'pods'],
      ['curl', 'https://x'],
      ['python3', 'deploy.py', '-c', 'prod'],
      ['node', '--import', '/x/tsx/dist/loader.mjs', 'run.mts'],
      ['node', '--import', './x.mjs', '--require', './y.cjs', 'run.mts', '-e', 'prod', 'data:x'],
      ['node', '--import=./x.mjs', './run.mts', '-e', 'prod'],
      // A script without a dot or a slash: what comes after it is its own.
      ['node', '--import', './x.mjs', 'deploy', '-e', 'prod'],
      ['node', 'deploy', '-e', 'prod'],
      ['node', '--env-file', '.env', 'run.js', '-e', 'prod'],
      ['node', '--trace-warnings', './run.js', '-e', 'prod'],
      ['python3', '-u', 'deploy.py', '-c', 'prod'],
      ['python3', '-W', 'ignore', 'deploy.py', '-c', 'prod'],
      ['python3', '-Wd', 'deploy.py'],
      ['python3', '-m', 'pkg.mod', '-c', 'conf'],
      ['perl', '-w', '-Mstrict', '-MList::Util=sum,max', '-MPOSIX qw(floor)', '-I', './lib', './x.pl', '-e', 'prod'],
      ['perl', '-d:Trace', './x.pl'],
      ['ruby', '-rjson', '-W:no-deprecated', '-Eutf-8', './x.rb', '-e', 'prod'],
      ['ruby', '-Ilib/deep', './x.rb'],
      ['deno', 'run', '--allow-env', './x.ts', 'data:x'],
      ['java', '-cp', './a.jar', 'com.x.Main', '-e'],
      ['tsx', 'run.ts', '-e', 'prod'],
      ['tsx', 'watch', './run.ts', '-e', 'prod'],
      ['ts-node', '-r', 'tsconfig-paths/register', 'run.ts', '-e', 'prod'],
      ['ts-node', '-T', './run.ts'],
      ['npx', 'vite', 'build', '-c', 'vite.config.ts'],
      ['npx', '-y', 'eslint', '-c', 'x.js'],
      ['npx', '-p', 'typescript', 'tsc', '-p', '.'],
      ['npx', 'tsx', 'run.ts', '-e', 'prod'],
      ['npx', '@scope/tool', '-e', 'prod'],
      ['npm', 'run', 'x', '--', '-e', 'prod'],
      ['node', '-r', 'dotenv/config', 'x.js'],
      ['node', '-r', 'dotenv/config', 'deploy', '-e', 'prod'],
      ['node', '-r', './a.cjs', '-r', './b.cjs', './x.js', '-e', 'prod'],
      ['ruby', '-r', 'json', './x.rb', '-e', 'prod'],
      ['bun', '-r', './a.ts', 'x.ts', '-e', 'prod'],
      ['deno', 'run', '-r', './x.ts', '-e', 'prod'],
      ['tsx', 'script', '-e', 'prod'],
      ['ts-node', 'script', '-e', 'prod'],
      ['npx', 'tsx', 'script', '-e', 'prod'],
      ['perl', '-MPOSIX qw/floor ceil/', 'x.pl'],
      ['/usr/bin/perl5.34', 'x.pl', '-e', 'prod'],
      ['gh', 'auth', 'login'],
      ['git', 'push']
    ])
      expect(refusedCommand(c), c.join(' ')).toBeNull()
  })
  it('knows code an agent may have written', () => {
    expect(runsScript(['npm', 'run', 'x'], '/opt/homebrew/bin/npm', ['/p'])).toBe(true)
    expect(runsScript(['./deploy'], '/p/deploy', ['/p'])).toBe(true)
    expect(runsScript(['perl5.34', 'x.pl'], '/usr/bin/perl5.34', ['/p'])).toBe(true)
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

describe('the rows of the card', () => {
  const o = { home: '/Users/sam', project: '/Users/sam/p', code: true }
  it('name the program by its whole path, and say when it lies in the home folder', () => {
    const r = shortUse([{ key: 'k', as: 'env', env: 'K' }], [{ argv: ['node', '/Users/sam/p/a.mjs', 'x y'], path: '/Users/sam/.local/bin/node' }], '/Users/sam/p', o).rows!
    expect(r.commands).toEqual([{ program: '/Users/sam/.local/bin/node', home: true, runs: "‹project›/a.mjs 'x y'" }])
    expect([r.folder, r.as]).toEqual(['‹project›', ['K']])
  })
  it('say everything `what` says, or are not there', () => {
    const cut = shortUse([{ key: 'k', as: 'pipe' }], [{ argv: ['x', ...Array.from({ length: 80 }, () => 'word')], path: '/bin/x' }], null, o)
    expect([cut.cut, cut.rows]).toEqual([true, undefined])
    expect(shortUse([{ key: 'k', as: 'pipe', template: 'a {{key}}' }], [{ argv: ['x'], path: '/bin/x' }], null, o).rows).toBeUndefined()
    const sys = shortUse([{ key: 'k', as: 'pipe' }], [{ argv: ['curl', 'https://a.example'], path: '/usr/bin/curl' }], null, o).rows!
    expect(sys.commands[0]).toEqual({ program: '/usr/bin/curl', runs: 'https://a.example' })
    expect(sys.folder).toBe('an empty folder')
  })
})
