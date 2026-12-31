import { afterAll, expect, it, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { basename, dirname, join } from 'path'
import { stampOf, sameStamp, standingFor, wideHash, type Standing } from './key-always'
import { isReally, wordsHere, type Given } from './key-programs'
import { commandHash } from './key-run'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-always-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
// A missing input belongs to this test: /tmp/x may be another process's directory.
const missingInput = join(root, 'missing-input')
const proj = join(root, 'proj')
const bin = join(root, 'bin')
for (const d of [proj, bin, join(proj, 's'), join(proj, 's/deep')]) mkdirSync(d)
/** What key-programs.ts looks for in a program the person owns, as in the real ones. */
const REAL: Record<string, string> = {
  python3: 'Py_BytesMain',
  node: 'Usage: node [options]',
  perl: 'perl_parse',
  ruby: 'ruby_run_node',
  kubectl: 'path\tk8s.io/kubernetes/cmd/kubectl\n'
}
const program = (p: string, holds = 'a binary'): string => {
  writeFileSync(p, `\x7f ${holds} \0`)
  chmodSync(p, 0o755)
  return p
}
for (const n of ['python3', 'node', 'npm', 'bun', 'make', 'kubectl', 'terraform', 'perl', 'ruby', 'other', 'psql', 'mytool'])
  program(join(bin, n), REAL[n])
mkdirSync(join(root, 'aws-cli/awscli/data'), { recursive: true })
writeFileSync(join(root, 'aws-cli/awscli/data/cli.json'), '{}')
writeFileSync(join(root, 'aws-cli/lib.dylib'), '1')
symlinkSync(program(join(root, 'aws-cli/aws'), 'awscli.clidriver'), join(bin, 'aws'))
writeFileSync(join(proj, 's/x.py'), 'print(1)')
writeFileSync(join(proj, 's/x.js'), '1')
for (const n of ['x.pl', 'x.rb']) writeFileSync(join(proj, n), '')
writeFileSync(join(proj, 'tool'), '#!/bin/sh\n')
chmodSync(join(proj, 'tool'), 0o755)
symlinkSync(join(bin, 'npm'), join(bin, 'python3.99'))

const find = (n: string): string | null =>
  [bin, '/usr/bin'].map((d) => join(d, n)).find((p) => existsSync(p)) ?? null
const KEY: Given = [{ use: { key: 'K', as: 'pipe' }, value: 'users: [{name: u, user: {token: made-up}}]' }]
const look = (argv: string[], cwd: string | null = proj, given = KEY): Standing =>
  standingFor('h', [{ argv, path: argv[0].includes('/') ? argv[0] : find(argv[0])! }], cwd, [proj], find, given)
const why = (...a: Parameters<typeof look>): string => (look(...a) as { no?: string }).no ?? 'Always'
/** Only the system's curl counts. */
const CURL = process.platform !== 'win32' && existsSync('/usr/bin/curl')

it('is pinned for a plain command and for a script it can keep an eye on', () => {
  for (const [argv, cwd, script] of [
    [['kubectl', '--kubeconfig={key}', 'get', 'pods'], null, false],
        [['python3', '-I', join(proj, 's/x.py'), '1'], proj, true],
    [['node', 's/x.js'], proj, true]
  ] as [string[], string | null, boolean][])
    expect(look(argv, cwd), argv.join(' ')).toEqual({ hash: expect.any(String), script, places: script ? [join(proj, 's')] : [], whole: [] })
})

it('is not pinned when what runs is not named in the command', () => {
  for (const argv of [
    [join(proj, 'tool')], // its own program: what it loads is not known
    ['perl', '-S', 'x.pl'],
    ['ruby', '-S', 'x.rb'],
    ['npm', 'run', 'x'],
    ['make'],
    ['terraform', 'plan'],
    ['bun', 'run', 's/x.js'],
    ['python3', '-m', 'x', 's/x.py'],
    ['python3', '-W', 'ignore', 's/x.py'],
    ['node', '--require', './s/x.js', 's/x.js'],
    ['node', 'missing.js'],
    ['python3', 's'],
    ['python3.99', 's/x.py'], // npm under another name
    ['kubectl', 'evilplugin'],
    ['kubectl', 'get', 'pods'] // asked to run in the project folder
  ])
    expect(look(argv), argv.join(' ')).toHaveProperty('no')
})

const tools = join(proj, 'tools/node_modules')
const pkg = (folder: string, name: string, files: string[]): void => {
  for (const f of files) {
    mkdirSync(dirname(join(folder, f)), { recursive: true })
    writeFileSync(join(folder, f), '')
  }
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name }))
}
const TSX = ['dist/loader.mjs', 'dist/esm/index.mjs', 'dist/cjs/index.cjs', 'dist/cli.mjs']
pkg(join(tools, 'tsx'), 'tsx', TSX)
pkg(join(tools, 'ts-node'), 'ts-node', ['register/index.js', 'esm.mjs'])
mkdirSync(join(proj, 'ts'))
for (const n of ['run.mts', 'run.ts', 'run.cts', 'run.js']) writeFileSync(join(proj, 'ts', n), '1')
const loader = join(tools, 'tsx/dist/loader.mjs')

it('TypeScript: node with the loader of an installed tsx or ts-node is pinned, its whole package too', () => {
  // As pnpm lays it out: a link in node_modules to a node_modules further in.
  pkg(join(proj, 'pn/node_modules/.pnpm/tsx@4/node_modules/tsx'), 'tsx', TSX)
  symlinkSync(join(proj, 'pn/node_modules/.pnpm/tsx@4/node_modules/tsx'), join(proj, 'pn/node_modules/tsx'))
  const tsx = join(tools, 'tsx')
  for (const [argv, whole] of [
    [['--import', loader, 'ts/run.mts'], tsx],
    [[`--import=${loader}`, join(proj, 'ts/run.ts'), '--port', '1'], tsx],
    [['--no-warnings', '--import', './tools/node_modules/tsx/dist/esm/index.mjs', 'ts/run.cts'], tsx],
    [['--require', join(tools, 'tsx/dist/cjs/index.cjs'), 'ts/run.js'], tsx],
    [['--require', './tools/node_modules/ts-node/register/index.js', 'ts/run.ts'], join(tools, 'ts-node')],
    [['--import', './pn/node_modules/tsx/dist/loader.mjs', 'ts/run.ts'], join(proj, 'pn/node_modules/.pnpm/tsx@4/node_modules/tsx')]
  ] as [string[], string][])
    expect(look(['node', ...argv]), argv.join(' ')).toEqual({ hash: expect.any(String), script: true, places: [join(proj, 'ts')], whole: [whole] })
})

it('TypeScript: every other form is not pinned', () => {
  const evil = join(proj, 'evil')
  pkg(join(evil, 'tsx'), 'tsx', TSX) // not installed
  pkg(join(evil, 'node_modules/tsx'), 'not-tsx', TSX)
  pkg(join(evil, 'made'), 'tsx', TSX)
  mkdirSync(join(evil, 'b/node_modules'), { recursive: true })
  symlinkSync(join(evil, 'made'), join(evil, 'b/node_modules/tsx'))
  writeFileSync(join(proj, 'ts/loader.mjs'), '')
  const run = 'ts/run.mts'
  for (const argv of [
    ['--import', 'tsx', run], // node looks it up
    ['--import', 'tools/node_modules/tsx/dist/loader.mjs', run], // a name too: no ./
    ['--import', `file://${loader}`, run],
    ['--import', 'data:text/javascript,1', run],
    ['--import', 'https://example.com/x.mjs', run],
    ['--import', loader.replace('/dist/', '%2Fdist/'), run],
    ['--import', `${loader}?x`, run],
    ['--import', `${loader}#x`, run],
    ['--import', `${loader} `, run],
    ['--import', `/${loader}`, run], // //host/path
    ['--import', join(tools, 'tsx/dist/cli.mjs'), run],
    ['--import', join(tools, 'ts-node/esm.mjs'), run],
    ['--import', './ts/loader.mjs', run], // beside the script, and no package
    ['--import', './evil/tsx/dist/loader.mjs', run],
    ['--import', './evil/node_modules/tsx/dist/loader.mjs', run],
    ['--import', './evil/b/node_modules/tsx/dist/loader.mjs', run], // a link to a folder somebody made
    ['--import', loader, '--import', loader, run],
    ['--import', loader, '--require', join(tools, 'tsx/dist/cjs/index.cjs'), run],
    ['--import', loader, '--import', './ts/loader.mjs', run],
    ['--require', loader, run],
    ['-r', join(tools, 'tsx/dist/cjs/index.cjs'), run],
    ['--loader', loader, run],
    ['--experimental-loader', loader, run],
    ['--import', loader, '--env-file=.env', run],
    ['--import', loader, '--conditions=x', run],
    ['--import', loader, '-e', '1'],
    ['--import', loader, '--eval', '1'],
    ['--import', loader, '--', run],
    ['--import', loader],
    ['--import']
  ])
    expect(look(['node', ...argv]), argv.join(' ')).toHaveProperty('no')
  for (const argv of [['tsx', run], ['npx', 'tsx', run], ['python3', '--import', loader, 's/x.py'], ['NODE_OPTIONS=--import=x', 'node', run]])
    expect(standingFor('h', [{ argv, path: find(argv[0]) ?? join(bin, 'other') }], proj, [proj], find, KEY), argv.join(' ')).toHaveProperty('no')
  expect(look(['node', '--import', loader, run], null)).toHaveProperty('no')
})

it('TypeScript: the loader’s package, the script’s folder or a tsconfig in it changed, it is another mark', () => {
  const argv = ['node', '--import', loader, 'ts/run.mts']
  const c = [{ argv, path: join(bin, 'node') }]
  const marks = (): [string, unknown] => {
    const s = look(argv) as Extract<Standing, { hash: string }>
    return [s.hash, stampOf(c, proj, s)?.files]
  }
  let was = marks()
  expect(marks()).toEqual(was)
  for (const f of ['tools/node_modules/tsx/dist/register.mjs', 'tools/node_modules/tsx/package.json', 'ts/lib.mts', 'ts/tsconfig.json']) {
    writeFileSync(join(proj, f), f.endsWith('json') ? '{"name":"tsx","x":1}' : 'x')
    const now = marks()
    expect(now[0], f).not.toBe(was[0])
    expect(now[1], f).not.toBe(was[1])
    was = now
  }
})

it('a wide mark holds the words, the folder and how the key is given, and nothing of the files', () => {
  const c = { argv: ['npm', 'run', 'x'], path: join(bin, 'npm') }
  const use = { key: 'K', as: 'env' as const, env: 'A' }
  const was = wideHash([c], [use], proj)
  program(join(bin, 'npm'), 'changed')
  expect(wideHash([c], [use], proj)).toBe(was)
  const others = [
    wideHash([{ ...c, argv: ['npm', 'run', 'y'] }], [use], proj),
    wideHash([{ ...c, argv: ['npm', 'run x'] }], [use], proj),
    wideHash([{ ...c, path: '/other/npm' }], [use], proj),
    wideHash([c, c], [use], proj),
    wideHash([c], [use], bin),
    wideHash([c], [use], null),
    wideHash([c], [{ ...use, key: 'L' }], proj),
    wideHash([c], [{ ...use, as: 'file' }], proj),
    wideHash([c], [{ ...use, env: 'B' }], proj),
    wideHash([c], [{ ...use, template: '{{key}}' }], proj),
    wideHash([c], [use, use], proj)
  ]
  expect(new Set([was, ...others]).size).toBe(others.length + 1)
})

const kube = (...args: string[]): string[] => ['kubectl', '--kubeconfig={key}', ...args]

it('ordinary commands of the listed programs keep theirs', () => {
  for (const argv of [
    kube('get', 'pods'),
    kube('get', 'node'),
    kube('-n', 'shop', 'get', 'pods', '-o', 'wide'),
    kube('-nkube-system', 'get', 'pods', '-lk8s-app=dns'),
    kube('auth', 'can-i', '--list'),
    kube('cp', missingInput, 'a:/x'),
    kube('exec', 'web', '--', 'python3', 'x.py', '-k'), // in the cluster
    kube('create', 'secret', 'generic', 'x', '--from-literal=a=b'),
    kube('create', '-f', '/tmp/none.yaml'),
    ['kubectl', '--kubeconfig', '{key1}', 'config', 'view'],
    ['aws', 's3', 'ls'],
    ['aws', '--profile', 'prod', 's3', 'cp', '/tmp/none', 's3://a/b'],
    ['aws', '--region=eu-west-1', '--no-cli-pager', 'sts', 'get-caller-identity']
  ])
    expect(look(argv, null), argv.join(' ')).toHaveProperty('hash')
  // A script's own words are its own.
  expect(look(['python3', 's/x.py', 'make a haiku'])).toHaveProperty('hash')
})

it('kubectl gets none where it starts a program or takes settings from a file', () => {
  for (const argv of [
    ['kubectl', `--kubeconfig=${join(proj, 'kc.yaml')}`, 'get', 'pods'], // review 4: exec: in it
    ['kubectl', '--kubeconfig', '/tmp/kc.yaml', 'get', 'pods'],
    kube('get', 'pods', '--kubeconfig=/tmp/kc.yaml'), // the last one counts
    kube('exec', '-n', '--', '--kubeconfig=/tmp/kc.yaml', 'web', 'ls'), // `--` as a value
    kube('apply', '-n', '--', '-k', '/tmp/x'),
    kube('evilplugin'),
    kube('--odd', 'get', 'pods'),
    kube('create', 'evilplugin'),
    kube('create', 'cm', 'x', '--edit'),
    kube('edit', 'cm', 'x'),
    kube('apply', 'edit-last-applied', 'cm/x'),
    kube('diff', '-f', '/tmp/x'),
    kube('debug', 'web'),
    kube('plugin', 'list'),
    kube('kustomize', '/tmp/x'),
    kube('apply', '-Rk', '/tmp/x'),
    kube('apply', '--kustomize=/tmp/x'),
    kube('get', 'pods', '--kuberc=/tmp/x'),
    kube()
  ])
    expect(why(argv, null), argv.join(' ')).toContain('start another program, or use a file that is not checked')
  expect(why(kube('get', 'pods'), proj)).toContain('use a file that is not checked')
})

it('kubectl gets none when the key itself, or the text around it, starts a program or names files', () => {
  const as = (value: string, use: object = {}): string =>
    why(kube('get', 'pods'), null, [{ use: { key: 'K', as: 'pipe', ...use }, value }])
  const user = (u: string): string => `users: [{name: u, user: ${u}}]`
  expect(as(user('{token: x}'))).toBe('Always')
  for (const u of ['{exec: {command: /tmp/x}}', '{"\\x65xec": {command: /tmp/x}}', '{auth-provider: {name: gcp}}', '{tokenFile: /tmp/x}', '{client-key: /tmp/x}', '{Client-Certificate: /tmp/x}'])
    expect(as(user(u)), u).toContain('use a file that is not checked')
  expect(as('{exec: {command: /tmp/x}}', { template: 'users: [{name: u, user: {{key}}}]' })).toContain('not checked')
  // Its value would be the name of a file; KUBERC and others are settings.
  expect(as('/tmp/kc.yaml', { as: 'env', env: 'KUBECONFIG' })).toContain('not checked')
  expect(as('x', { env: 'KUBECTL_KUBERC' })).toContain('not checked')
  expect(as(user('{token: x}'), { env: 'KUBECONFIG' })).toBe('Always')
})

it('aws gets none where it starts a program or takes settings from a file', () => {
  for (const argv of [
    ['aws', 'ssm', 'start-session', '--target', 'i-1'],
    ['aws', 'ecs', 'execute-command'],
    ['aws', 'codeartifact', 'login'],
    ['aws', 'sso', 'login'],
    ['aws', 'configure', 'list'],
    ['aws', 'myalias'],
    ['aws', '--reg', 's3', 'ssm', 'start-session'], // shortened: the service is another word
    ['aws', 's3', 'help'],
    ['aws', 's3', 'ls', '--help'],
    ['aws', 'iam', 'wizard', 'new-role'],
    ['aws', 's3', 'ls', '--cli-auto'],
    ['aws', 'lambda', 'invoke', '--payload', 'file://$API_KEY/x']
  ])
    expect(why(argv, null), argv.join(' ')).toContain('start another program, or use a file that is not checked')
  const as = (env: string): string => why(['aws', 's3', 'ls'], null, [{ use: { key: 'K', as: 'file', env }, value: 'x' }])
  expect(as('AWS_SECRET_ACCESS_KEY')).toBe('Always')
  for (const e of ['AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_PROFILE', 'BOTO_CONFIG']) expect(as(e), e).toContain('not checked')
})

it('aws: anything changed in its folder asks again, also between two looks', () => {
  const argv = ['aws', 's3', 'ls']
  const was = look(argv, null) as Extract<Standing, { hash: string }>
  expect(was.whole).toEqual([join(root, 'aws-cli')])
  expect(look(argv, null)).toEqual(was)
  const c = [{ argv, path: join(bin, 'aws') }]
  const stamp = stampOf(c, null, was)
  expect(sameStamp(stamp, stampOf(c, null, was))).toBe(true)
  writeFileSync(join(root, 'aws-cli/lib.dylib'), '2')
  expect((look(argv, null) as { hash: string }).hash).not.toBe(was.hash)
  expect(sameStamp(stamp, stampOf(c, null, was))).toBe(false)
  // Laid out in another way: what it loads is not known.
  mkdirSync(join(root, 'alone'))
  expect(why([program(join(root, 'alone/aws'), 'awscli'), 's3', 'ls'], null)).toContain('what it loads')
})

it.skipIf(!CURL)('curl keeps its own, and gets none for a file that is not found on the card', () => {
  const curl = (...a: string[]): string => why(['curl', '-q', ...a, 'https://example.com/python3'], null, [{ use: { key: 'K', as: 'env', env: 'K' }, value: 'x' }])
  for (const a of [
    ['-sS', '-d', '{"prompt": "make a node haiku", "to": "a@b.c"}'],
    ['-H', 'Authorization: Bearer {{K}}'],
    ['--variable', '%K', '--expand-data', '{{K}}'],
    ['--variable', '%K', '--expand-header', 'Authorization: Bearer {{K}}'],
    ['-F', `f=@${missingInput}`]
  ])
    expect(curl(...a), a.join(' ')).toBe('Always')
  for (const a of [
    ['-F', 'f=@/tmp/x;type=text/plain'],
    ['-sFf=@"/tmp/x"'],
    ['--variable', 'A=@/tmp/', '--expand-data', '{{A}}x']
  ])
    expect(curl(...a), a.join(' ')).toContain('use a file that is not checked')
})

const UNCHECKED = 'use a file that is not checked'

it.skipIf(!CURL)('review 5, curl: none when a variable that is not the key hides a part of the path', () => {
  const curl = (...a: string[]): string =>
    why(['curl', '-q', ...a, 'https://example.com'], null, [{ use: { key: 'K', as: 'env', env: 'K' }, value: 'x' }])
  expect(curl('--variable', '%USER', '--expand-data', '@/Users/{{USER}}/body')).toContain(UNCHECKED)
  expect(curl('--variable', '%USER', '-d', 'x')).toContain(UNCHECKED)
  expect(curl('--variable', '%USER=me', '-d', 'x')).toContain(UNCHECKED)
  expect(curl('--variable', '%K', '--expand-data', '@/tmp/{{K}}')).toContain(UNCHECKED)
  expect(curl('--variable', '%K', '--expand-json', '{"mail":"a@b.c","k":"{{K}}"}')).toBe('Always')
  expect(curl('-d', `@${missingInput}`)).toBe('Always')
})

it('review 5, aws: none for file:// with a home in it', () => {
  const aws = (v: string): string => why(['aws', 'sqs', 'send-message', '--message-body', v], null)
  for (const v of ['file://~pungme/body', 'file://~/body', 'fileb://$HOME/body', 'file://body', 'file://']) expect(aws(v), v).toContain(UNCHECKED)
  for (const v of ['file:///tmp/body', 'file://{key}', 'hello ~ $5']) expect(aws(v), v).toBe('Always')
})

it('review 5, aws: none for file:// inside a longer word', () => {
  const aws = (v: string): string => why(['aws', 'sqs', 'send-message', '--message-attributes', v], null)
  expect(aws('a={DataType=String,StringValue@=file:///tmp/c5}')).toContain(UNCHECKED)
  expect(aws('a={DataType=String,StringValue=x/y}')).toBe('Always')
})

it('none for the other ways to a file that is not found in the words', () => {
  const dir = join(root, 'folder')
  mkdirSync(dir, { recursive: true })
  const all: string[][] = [
    kube('apply', '-f', '../../../x.yaml'), // out of the empty folder
    kube('apply', '-f', '/tmp/link/../x.yaml'), // past a link
    kube('cp', '--', '../../x', 'pod:/x'),
    kube('apply', '-f', '/tmp/*.yaml'),
    kube('apply', '-f', '"/tmp/x.yaml"'),
    kube('apply', '-Rf/tmp/a@b,/tmp/c'),
    kube('apply', '--filename=/tmp/a@b,/tmp/c'),
    kube('create', 'cm', 'x', '--from-file=a=/tmp/a@b,c=/tmp/c'),
    kube('apply', '-f', dir), // node_modules and .git in it are not looked at
    ['aws', 's3', 'cp', '../../x', 's3://a/b'],
    ['aws', 's3', 'sync', dir, 's3://a/b'],
    ['aws', 's3api', 'put-object', '--body', '~/x'],
    ...(CURL
      ? [
          ['curl', '-q', '-d', '@../../x', 'https://example.com'],
          ['curl', '-q', '-F', 'f=@/tmp/a@b,/tmp/c', 'https://example.com']
        ]
      : [])
  ]
  for (const argv of all) expect(why(argv, null), argv.join(' ')).toContain(UNCHECKED)
  for (const argv of [
    kube('apply', '-f', '/tmp/none.yaml'),
    kube('get', 'pods', '-o', 'jsonpath={.items[*].metadata.name}'),
    kube('patch', 'deploy/x', '--type=json', '-p', '[{"op":"replace","path":"/spec/replicas","value":3}]'),
    kube('exec', 'web', '--', 'ls', '..'),
    ['aws', 'iam', 'get-role', '--role-name', 'x', '--query', 'Role.Arn']
  ])
    expect(why(argv, null), argv.join(' ')).toBe('Always')
})

/** The rows of review 6: each got an Always on f8c42805, and its file could change unasked. */
const K_ENV: Given = [{ use: { key: 'K', as: 'env', env: 'K' }, value: 'x' }]
const curlOf = (...a: string[]): string[] => ['curl', '-q', ...a, 'https://example.com']
const HIDDEN: [string, string[], Given?][] = [
  ['curl -F, a blank after =@', curlOf('-F', 'f=@ /tmp/a')],
  ['curl -F, a tab after =@', curlOf('-F', 'f=@\t/tmp/a')],
  ['curl -F, a blank after =<', curlOf('-F', 'f=< /tmp/a')],
  ['curl -F, a blank at the end', curlOf('-F', 'f=@/tmp/a ')],
  ['curl -d, the key inside a path', curlOf('-d', '@/tmp/p{key}')],
  ['curl -F, the key inside a path', curlOf('-F', 'f=@/tmp/p{key}/x')],
  ['kubectl -f, the key inside a path', kube('apply', '-f', '/tmp/p{key}')],
  ['aws file://, the key inside a path', ['aws', 'sqs', 'send-message', '--message-body', 'file:///tmp/p{key}']],
  ['aws s3 cp, the key inside a path', ['aws', 's3', 'cp', '/tmp/p{key1}', 's3://a/b']],
  ['kubectl -f with an address', kube('apply', '-f', 'https://example.com/x.yaml')],
  ['kubectl --filename= with an address', kube('create', '--filename=http://example.com/x.yaml')],
  ['curl --cert with a backslash', curlOf('--cert', '/tmp/a\\\\b')],
  ['kubectl cp with *', kube('cp', '/tmp/a*', 'pod:/x')],
  ['kubectl cp with ?', kube('cp', '/tmp/a?', 'pod:/x')],
  ['kubectl cp with []', kube('cp', '/tmp/[ab]', 'pod:/x')],
  ['curl --expand-header from a text variable', curlOf('--variable', 'A=@/tmp/hd', '--expand-header', '{{A}}r'), K_ENV],
  ['curl, a path under /dev', curlOf('-d', '@/dev/ttys001')],
  ['kubectl, a path under /dev', kube('apply', '-f', '/dev/stdin')],
  ['aws, a path under /dev', ['aws', 's3', 'cp', '/dev/ttys001', 's3://a/b']],
  ['aws, ~name without a slash', ['aws', 's3', 'sync', '~nobody', 's3://a/b']]
]
for (const [name, argv, given] of HIDDEN)
  it.skipIf(argv[0] === 'curl' && !CURL)(`review 6, ${name}: no Always`, () => {
    expect(why(argv, null, given ?? KEY)).toContain(UNCHECKED)
  })

it('review 6: a script’s own path with the key in it is another file when it runs', () => {
  mkdirSync(join(proj, 's{key}'), { recursive: true })
  writeFileSync(join(proj, 's{key}/x.py'), '')
  expect(why(['python3', 's{key}/x.py'])).toContain(UNCHECKED)
  expect(why(['python3', 's/x.py', '--config={key}'])).toBe('Always')
})

it('a pipe, a link to a device and other forms nobody wrote down get none', () => {
  const link = join(root, 'to-device')
  symlinkSync('/dev/zero', link)
  const all: string[][] = [
    kube('apply', '-f', link),
    kube('apply', '-Rkf', '/tmp/x'),
    kube('apply', '-Rf/tmp/x'), // not found behind two joined switches
    kube('apply', '-f=https://example.com/x'),
    kube('get', 'pods', '-ogo-template-file=/tmp/a?'),
    kube('get', 'pods', '--kubeconfig'),
    ['aws', 's3api', 'put-object', '--body=~/x'],
    ['aws', 's3api', 'put-object', '--body=/tmp/a/./b'],
    ...(CURL
      ? [
          curlOf('-F', 'a=b;headers=@/tmp/x'),
          curlOf('-F', 'a="b'),
          curlOf('--key-type', 'ENG', '--key', '/tmp/x'),
          curlOf('--data-urlencode', 'n@x'),
          curlOf('--variable', '%K', '--variable', 'K=@/tmp/', '--expand-data', '{{K}}x')
        ]
      : [])
  ]
  for (const argv of all) expect(why(argv, null, K_ENV), argv.join(' ')).toContain(UNCHECKED)
  if (!CURL) return
  // Text around the key that makes curl open a file.
  const around = (template?: string): Given => [{ use: { ...K_ENV[0].use, template }, value: 'x' }]
  const data = curlOf('--variable', '%K', '--expand-data', '{{K}}')
  expect(why(data, null, around('@/tmp/{{key}}'))).toContain(UNCHECKED)
  expect(why(data, null, around())).toBe('Always')
  expect(why(curlOf('--variable', '%K', '--expand-header', 'A: {{K}}'), null, around('b {{key}}'))).toBe('Always')
})

it('the known forms keep their Always', () => {
  const f = join(root, 'a file@1.json')
  writeFileSync(f, '{}')
  const all: [string[], Given?][] = [
    [kube('apply', '-f', f)],
    [kube('apply', `-f${f}`)],
    [kube('apply', '-f', '-')],
    [kube('apply', '-f', '{key}')],
    [kube('create', 'cm', 'x', `--from-file=a=${f}`)],
    [kube('logs', '-f', 'web')],
    [kube('-nfront', 'get', 'deploy/web', '-lapp=a/b')],
    [kube('cp', f, 'shop/web:/tmp/x')],
    [kube('set', 'image', 'deploy/web', 'web=repo.io/web:1.2')],
    [['aws', 's3', 'cp', f, 's3://a/b/c.json']],
    [['aws', 'logs', 'tail', '/aws/lambda/x']],
    [['aws', 'sts', 'assume-role', '--role-arn', 'arn:aws:iam::1:role/x']],
    [['aws', 'iam', 'create-policy', '--policy-name', 'x', '--policy-document', `file://${f}`]],
    ...(CURL
      ? ([
          [curlOf('-d', `@${f}`)],
          [curlOf(`-sSd@${f}`)],
          [curlOf('-F', `f=@${f}`)],
          [curlOf('-F', 'f=<{key}')],
          [curlOf('-F', 'mail=me@x.com, you')],
          [curlOf('-d', '{"see": "a/../b"}')],
          [curlOf('--data-urlencode', 'q=a@b')],
          [curlOf('--cacert', '{key}')],
          [curlOf('-o', '/dev/null', '-w', '%{http_code}')],
          [curlOf('--variable', 'K@{key}', '--expand-oauth2-bearer', '{{K}}')],
          [curlOf('--variable', '%K', '--expand-user', '{{K}}:'), K_ENV]
        ] as [string[], Given?][])
      : [])
  ]
  for (const [argv, given] of all) expect(why(argv, null, given ?? KEY), argv.join(' ')).toBe('Always')
})

/** Review 7: what the code does not know got an Always on 4e007179, as long as it did not look like a path. */
const UNKNOWN: string[][] = [
  kube('proxy', '-w/folder'),
  kube('get', 'pods', '--made-up', 'x'),
  kube('get', 'pods', '--made-up=x'),
  kube('get', 'pods', '-Z'),
  kube('get', 'pods', '-AZ'),
  kube('get', 'pods', '-Lapp'), // joined, and not one of -n -l -o -f -c
  kube('get', 'pods', '--tail', '5'), // known to logs, not to get
  kube('get', 'pods', '--context'),
  kube('rollout', 'made-up', 'x'),
  kube('create', '-f', '/tmp/none', 'made-up'),
  kube('get', 'pods', '--', 'x'),
  ['aws', 'sqs', 'send-message', '--made-up', 'x'],
  ['aws', 'sqs', 'send-message', '--queue-url', 'x', 'more'],
  ['aws', 's3', 'made-up'],
  ['aws', 's3', 'cp', 's3://a/b', 's3://c/d', '--made-up'],
  ['aws', 's3', 'cp', 's3://a/b', 's3://c/d', '-x'],
  ['aws', 's3', 'cp', 'relative', 's3://c/d'],
  ['aws', 'iam', 'made-up'],
  ['aws', 's3']
]
for (const argv of UNKNOWN)
  it(`review 7, not known: ${argv.join(' ')}: no Always`, () => {
    expect(why(argv, null)).toContain(UNCHECKED)
  })

/** Everyday commands, those of review 7's list among them. */
const EVERYDAY = (f: string): string[][] => [
  kube('get', 'pods', '-A'),
  kube('get', 'pods', '-n', 'shop', '-o', 'json', '-w'),
  kube('-n', 'shop', 'get', 'pods', '-owide', '--sort-by=.metadata.name'),
  kube('get', 'pods', '-o', 'jsonpath={.items[*].metadata.name}'),
  kube('describe', 'pod', 'x'),
  kube('logs', '-f', 'web', '--tail', '-1', '-cmain', '--since=5m'),
  kube('logs', '-p', 'web'),
  kube('exec', 'web', '--', 'ls', '-la', '/'),
  kube('-n', 'shop', 'exec', '-it', 'web', '--', 'ls', '/tmp', '/etc/hosts'),
  kube('run', 'x', '--image=busybox', '--', 'ls', '/'),
  kube('exec', '-it', 'web', '-c', 'main', '--', 'sh'),
  kube('apply', '-f', f),
  kube('apply', `-f${f}`, '--dry-run=client', '--server-side'),
  kube('apply', '-Rf', f),
  kube('delete', 'pod', 'x', '--grace-period=0', '--force'),
  kube('rollout', 'restart', 'deploy/x'),
  kube('rollout', 'status', 'deploy/x', '--timeout=60s'),
  kube('scale', 'deploy/x', '--replicas=3'),
  kube('port-forward', 'svc/x', '8080:80'),
  kube('patch', 'deploy/x', '-p', '{"spec":{"replicas":3}}'),
  kube('patch', 'deploy/x', '--patch-file', f),
  kube('create', 'secret', 'generic', 'x', `--from-file=${f}`, '--from-literal=a=b/c'),
  kube('create', 'cm', 'x', '--from-file', `a=${f}`),
  kube('create', 'ns', 'x'),
  kube('set', 'image', 'deploy/x', 'web=repo.io/web:1'),
  kube('top', 'pods', '--containers'),
  kube('wait', '--for=condition=Ready', 'pod/x'),
  kube('run', 'x', '--image=busybox', '--rm', '-it', '--restart=Never', '--', 'ls', '..'),
  kube('auth', 'can-i', 'get', 'secrets'),
  kube('config', 'view', '--raw'),
  kube('version'),
  ['aws', 's3', 'ls'],
  ['aws', 's3', 'ls', 's3://a/b/', '--recursive', '--human-readable'],
  ['aws', 's3', 'cp', f, 's3://a/b', '--content-type', 'text/html', '--no-progress'],
  ['aws', 's3', 'cp', 's3://a/b', '/dev/null'],
  ['aws', 's3', 'cp', 's3://a/b', '-'],
  ['aws', 'lambda', 'invoke', '--function-name', 'x', '/dev/null'],
  ['aws', 's3', 'sync', 's3://a', 's3://b', '--delete', '--exclude', '*.tmp'],
  ['aws', 'logs', 'tail', '/aws/lambda/x', '--follow', '--since', '1h'],
  ['aws', 'logs', 'get-log-events', '--log-group-name', '/aws/lambda/x', '--log-stream-name', '2026/01/01/[$LATEST]ab'],
  ['aws', 'logs', 'filter-log-events', '--log-group-name', '/aws/lambda/x'],
  ['aws', 'lambda', 'update-function-code', '--function-name', 'x', '--zip-file', `fileb://${f}`],
  ['aws', 'iam', 'create-role', '--role-name', 'x', '--assume-role-policy-document', `file://${f}`],
  ['aws', 'sqs', 'send-message', '--cli-input-json', `file://${f}`],
  ['aws', 'ec2', 'describe-instances', '--filters', 'Name=a,Values=b', 'Name=c,Values=d', '--query', 'x', '--output=json'],
  ['aws', '--region', 'eu-west-1', 'sts', 'get-caller-identity', '--no-cli-pager']
]
it('the everyday commands keep their Always', () => {
  const f = join(root, 'plain.json')
  writeFileSync(f, '{}')
  for (const argv of EVERYDAY(f)) {
    expect(why(argv, null), argv.join(' ')).toBe('Always')
    // As the app does before it asks (review 8: `exec web -- ls /` got this far here, and never ran).
    const path = find(argv[0])!
    expect(() => commandHash([{ argv, path, here: wordsHere(argv, path) }], [], null), argv.join(' ')).not.toThrow()
  }
})

it('review 8: only behind the -- of the real kubectl exec and run are words not files on this Mac', () => {
  const K = join(bin, 'kubectl')
  const cut = (...a: string[]): string[] => wordsHere(['kubectl', ...a], K).slice(1)
  expect(cut('exec', 'web', '--', 'ls', '/')).toEqual(['exec', 'web'])
  expect(cut('-n', 's', 'exec', '-f', '/tmp/a', '-it', '--', 'cat', '/b')).toEqual(['-n', 's', 'exec', '-f', '/tmp/a', '-it'])
  expect(cut('run', 'x', '--image=y', '--', 'ls', '/')).toEqual(['run', 'x', '--image=y'])
  // `--` as the value of a switch ends nothing.
  expect(cut('exec', '-c', '--', '-f', '/tmp/a', 'web', '--', '/b')).toEqual(['exec', '-c', '--', '-f', '/tmp/a', 'web'])
  // All words stay checked: other commands, unknown switches, other programs, a script under the name.
  for (const a of [
    ['create', 'job', 'x', '--image=y', '--', '/b'],
    ['apply', '-f', '/a', '--', '/b'],
    ['get', 'pods', '--', '/b'],
    ['exec', '--made-up', 'web', '--', '/b'],
    ['--made-up', 'exec', 'web', '--', '/b'],
    ['evil', 'exec', 'web', '--', '/b']
  ])
    expect(cut(...a), a.join(' ')).toEqual(a)
  const all = ['kubectl', 'exec', 'web', '--', '/b']
  expect(wordsHere(all, join(bin, 'other'))).toEqual(all)
  mkdirSync(join(root, 'fake'), { recursive: true })
  const fake = join(root, 'fake/kubectl')
  writeFileSync(fake, `#!/bin/sh\n# ${REAL.kubectl}`)
  expect(wordsHere(all, fake)).toEqual(all)
  // A file before it still counts, in the mark and in the look before and after the run.
  const f = join(root, 'exec.yaml')
  writeFileSync(f, '1')
  const argv = ['kubectl', 'exec', '-f', f, '--', 'cat', join(root, 'inside')]
  const c = [{ argv, path: K, here: wordsHere(argv, K) }]
  const marks = (): unknown[] => [commandHash(c, [], null), stampOf(c, null, { places: [], whole: [] })?.files]
  const was = marks()
  writeFileSync(join(root, 'inside'), 'x')
  expect(marks()).toEqual(was)
  writeFileSync(f, '2')
  const now = marks()
  expect(now[0]).not.toBe(was[0])
  expect(now[1]).not.toBe(was[1])
})

it('review 9: belonging to the system does not make a program kubectl, all three names and its own text do', () => {
  const K = join(bin, 'kubectl')
  const dir = join(root, 'links')
  mkdirSync(dir, { recursive: true })
  const same = (argv: string[], path: string): void => expect(wordsHere(argv, path), `${argv[0]} ${path}`).toEqual(argv)
  for (const p of ['python3', 'perl', 'ruby', 'tar', 'curl', 'ssh', 'make'].map((n) => `/usr/bin/${n}`).concat('/bin/cat')) {
    if (!existsSync(p)) continue
    for (const c of ['run', 'exec']) {
      same([p, c, 'x', '--', '/b'], p)
      same(['kubectl', c, 'x', '--', '/b'], p)
    }
    // A link named kubectl that leads to it.
    const link = join(dir, basename(p), 'kubectl')
    mkdirSync(dirname(link))
    symlinkSync(p, link)
    same(['kubectl', 'exec', 'x', '--', '/b'], link)
    same([link, 'run', 'x', '--', '/b'], link)
  }
  // The real kubectl under another name, or called by one.
  symlinkSync(K, join(dir, 'k'))
  same(['k', 'exec', 'x', '--', '/b'], join(dir, 'k'))
  same(['kubectl', 'exec', 'x', '--', '/b'], join(dir, 'k'))
  same(['run', 'exec', 'x', '--', '/b'], K)
  symlinkSync(K, join(dir, 'kubectl'))
  expect(wordsHere(['kubectl', 'exec', 'x', '--', '/b'], join(dir, 'kubectl'))).toEqual(['kubectl', 'exec', 'x'])
})

/** Review 8: an Always that ends by itself after the run. */
const WRITE: string[][] = [
  ['aws', 'lambda', 'invoke', '--function-name', 'x', '/tmp/out.json'],
  ['aws', 's3api', 'get-object', '--bucket', 'a', '--key', 'b', '/tmp/out'],
  ['aws', 's3', 'cp', 's3://a/b', '/tmp/zz-none'],
  ['aws', 's3', 'mv', 's3://a/b', '/tmp/zz-none'],
  ['aws', 's3', 'mv', '/tmp/zz-none', 's3://a/b'],
  ['aws', 's3', 'sync', 's3://a', '/tmp/zz-none'],
  kube('cp', 'a:/x', '/tmp/zz-none')
]
for (const argv of WRITE)
  it(`review 8, writes a file: ${argv.join(' ')}: no Always`, () => {
    expect(why(argv, null)).toContain('it writes or moves a file on this Mac')
  })

it('review 8: aws --debug prints the request, so it asks each time', () => {
  for (const argv of [['aws', '--debug', 's3', 'ls'], ['aws', 's3', 'ls', '--debug'], ['aws', 's3', 'ls', '--debug=true']])
    expect(why(argv, null), argv.join(' ')).toContain(UNCHECKED)
})

it('kubectl, curl and aws can be switched off in one place; scripts keep theirs', async () => {
  vi.resetModules()
  vi.doMock('../shared/keys', async (real) => ({ ...(await real<object>()), ALWAYS_FOR_PROGRAMS: false }))
  const { standingFor: off } = await import('./key-always')
  const one = (argv: string[], cwd: string | null): string =>
    (off('h', [{ argv, path: find(argv[0])! }], cwd, [proj], find, KEY) as { no?: string }).no ?? 'Always'
  for (const argv of [kube('get', 'pods'), ['aws', 's3', 'ls'], ...(CURL ? [curlOf('-sS')] : [])]) {
    expect(one(argv, null)).toMatch(/script given as a file can be$/)
    expect(one(argv, null)).not.toContain('kubectl')
  }
  expect(one(['python3', join(proj, 's/x.py')], proj)).toBe('Always')
  vi.doUnmock('../shared/keys')
})

it('everything else gets none, whatever stands behind it (review 4)', () => {
  const x = join(proj, 's/x.py')
  symlinkSync(join(bin, 'python3'), join(bin, 'snake'))
  program(join(bin, 'keeper'), REAL.node) // node, copied under another name
  for (const argv of [
    ['sqlite3', ':memory:', `.shell ${join(proj, 'tool')}`],
    ['sqlite3', ':memory:', `.shell sh ${join(proj, 's/plain')}`],
    ['sqlite3', ':memory:', '.shell mytool'],
    ['apply', `${join(proj, 'tool')} %1`, 'a'],
    ['lockf', '/tmp/l', 'sh', join(proj, 's/plain')],
    ['lockf', '/tmp/l', 'mytool'],
    ['keeper', join(proj, 's/job')],
    ['arch', '-arm64', 'python3', x],
    ['caffeinate', 'python3', x],
    ['snake', x],
    ['uname', '-s'],
    ['mytool'],
    ['psql', '-X', '-c', 'select 1'],
    ['npm', 'run', 'x'],
    ['constructor']
  ]) {
    const path = find(argv[0]) ?? join(bin, 'other')
    const s = standingFor('h', [{ argv, path }], null, [proj], find, KEY)
    expect((s as { no?: string }).no, argv.join(' ')).toContain('a few programs Superagent knows well')
  }
})

it('a program counts by its real file: a copy or a link under a listed name is not that program', () => {
  const as = join(root, 'as')
  mkdirSync(as)
  for (const n of ['curl', 'kubectl', 'aws', 'python3', 'node']) {
    const args = n === 'python3' || n === 'node' ? [join(proj, 's/x.py')] : ['s3', 'ls']
    program(join(as, n), 'sqlite3')
    expect(why([join(as, n), ...args]), `copy ${n}`).toContain('can’t tell what this program really is')
    writeFileSync(join(as, n), `#!/bin/sh\n# ${REAL[n] ?? 'awscli'}\n`) // pyenv's python3, Homebrew's aws
    expect(why([join(as, n), ...args]), `script ${n}`).toContain('can’t tell what this program really is')
    rmSync(join(as, n))
    symlinkSync(join(bin, 'other'), join(as, n))
    expect(why([join(as, n), ...args]), `link ${n}`).not.toBe('Always')
  }
})

it('a script that is given another program to start gets none', () => {
  const x = join(proj, 's/x.py')
  for (const argv of [
    ['python3', x, 'python3', 'y'],
    ['python3', x, '--with=node'],
    ['python3', x, 'snake'],
    ['python3', x, join(bin, 'other')]
  ])
    expect(why(argv), argv.join(' ')).toContain('given another program')
})

it('code beside the script counts, down its folders and compiled too; data does not', () => {
  const argv = ['python3', 's/x.py']
  const hash = (): string => (look(argv) as { hash: string }).hash
  let was = hash()
  for (const f of ['s/out.json', 's/run.log']) {
    writeFileSync(join(proj, f), 'x')
    expect(hash(), f).toBe(was)
  }
  for (const f of ['s/lib.py', 's/deep/more.py', 's/deep/lib.pyc', 's/package.json', 's/noext', 's/.env', 's/app.yaml', 's/deep/config.json']) {
    writeFileSync(join(proj, f), 'x')
    expect(hash(), f).not.toBe(was)
    was = hash()
  }
  // Two folders linked into each other do not go round for ever.
  symlinkSync(join(proj, 's'), join(proj, 's/deep/up'))
  expect(hash()).not.toBe(was)
  for (let i = 0; i < 4001; i++) writeFileSync(join(proj, 's/deep', `m${i}.py`), '')
  expect(look(argv)).toHaveProperty('no')
})

it.skipIf(process.platform !== 'darwin')('the real programs of this Mac are known for what they are, and for nothing else', () => {
  const home = process.env.HOME
  const there: [string, string][] = [
    ['node', process.execPath],
    ...['python3', 'perl', 'ruby', 'curl'].map((n): [string, string] => [n.replace('3', ''), `/usr/bin/${n}`]),
    ...['/usr/local/bin', '/opt/homebrew/bin', `${home}/.local/bin`].map((d): [string, string] => ['kubectl', join(d, 'kubectl')])
  ]
  for (const [kind, p] of there) if (existsSync(p)) expect(isReally(kind, realpathSync(p)), p).toBe(true)
  for (const kind of ['python', 'kubectl', 'aws', 'curl', 'ruby', 'perl']) expect(isReally(kind, process.execPath), kind).toBe(false)
})
