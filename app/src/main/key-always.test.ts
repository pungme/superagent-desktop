import { afterAll, expect, it } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { standingFor, type Standing } from './key-always'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sa-always-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const proj = join(root, 'proj')
const bin = join(root, 'bin')
for (const d of [proj, bin, join(proj, 's'), join(proj, 's/deep')]) mkdirSync(d)
for (const n of ['python3', 'node', 'npm', 'bun', 'make', 'kubectl', 'curl', 'terraform', 'perl', 'ruby']) {
  writeFileSync(join(bin, n), '#!/bin/sh\n')
  chmodSync(join(bin, n), 0o755)
}
writeFileSync(join(proj, 's/x.py'), 'print(1)')
writeFileSync(join(proj, 's/x.js'), '1')
for (const n of ['x.pl', 'x.rb']) writeFileSync(join(proj, n), '')
writeFileSync(join(proj, 'tool'), '#!/bin/sh\n')
chmodSync(join(proj, 'tool'), 0o755)
symlinkSync(join(bin, 'npm'), join(bin, 'python3.99'))

const look = (argv: string[], cwd: string | null = proj): Standing =>
  standingFor('h', [{ argv, path: argv[0].includes('/') ? argv[0] : join(bin, argv[0]) }], cwd, [
    proj
  ])

it('is offered for a plain command and for a script it can keep an eye on', () => {
  for (const [argv, cwd, script] of [
    [['kubectl', '--kubeconfig={key}', 'get', 'pods'], null, false],
    [['curl', '-sS', 'https://example.com'], null, false],
    [['python3', '-I', join(proj, 's/x.py'), '1'], proj, true],
    [['node', 's/x.js'], proj, true]
  ] as [string[], string | null, boolean][])
    expect(look(argv, cwd), argv.join(' ')).toEqual({ hash: expect.any(String), script, places: script ? [join(proj, 's')] : [] })
})

it('is not offered when what runs is not named in the command', () => {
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
