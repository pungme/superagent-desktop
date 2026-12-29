import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { commandHash, findProgram, runWithKeys, sweepKeyRuns } from './key-run'
import { hiddenForms, hideForms, secretParts } from './key-hide'
import { HIDDEN } from '../shared/logins'
import type { KeyUse } from '../shared/keys'

/** Every key here is made up. */
const TOKEN = 'made-up-tok_7Hq2Zx9LmN4pR8sT'
const PEM_BODY = 'TUFERS1VUC1QUklWQVRFLUtFWS1CT0RZLTEyMzQ1Njc4OTA'
const PEM = `-----BEGIN PRIVATE KEY-----\n${PEM_BODY}\n-----END PRIVATE KEY-----\n`
const KUBE = `apiVersion: v1
kind: Config
clusters:
- name: made-up-prod
  cluster:
    server: https://api.made-up-prod.example.com:6443
users:
- name: agent
  user:
    token: ${TOKEN}
    client-key-data: ${Buffer.from(PEM).toString('base64')}
current-context: made-up-prod
`
let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'key-run-test-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const run = (code: string, use: Partial<KeyUse>, value = KUBE, timeoutMs = 15_000): ReturnType<typeof runWithKeys> => {
  const script = join(root, 'tool.js')
  writeFileSync(script, code)
  return runWithKeys({
    path: process.execPath,
    argv: ['node', script, '{key}'],
    uses: [{ use: { key: 'k', as: 'pipe', ...use }, value }],
    cwd: root,
    envPath: process.env.PATH ?? '',
    timeoutMs,
    tempRoot: root
  })
}
const left = (): string[] => readdirSync(root).filter((n) => n.startsWith('key-run-'))

describe('the command gets the key, the agent does not', () => {
  const SAY = `const t=require('fs').readFileSync(process.argv[2],'utf8');
    console.log(process.argv[2]); console.log('len',t.length); console.log(t); console.error(t)`
  it('through a pipe: a path nobody else can open, and nothing on disk', async () => {
    const r = await run(SAY, { as: 'pipe' })
    expect(r.code).toBe(0)
    expect(r.out).toContain('/dev/fd/3')
    expect(r.out).toContain(`len ${KUBE.length}`)
    for (const t of [r.out, r.err]) {
      expect(t).toContain(HIDDEN)
      expect(t).not.toContain(TOKEN)
      expect(t).not.toContain(PEM_BODY)
    }
    expect(left()).toEqual([])
  })
  it('through a private file that is gone afterwards', async () => {
    const r = await run(
      `const fs=require('fs'),p=process.argv[2];console.log((fs.statSync(p).mode&0o777).toString(8), (fs.statSync(require('path').dirname(p)).mode&0o777).toString(8), fs.readFileSync(p,'utf8').length)`,
      { as: 'file' }
    )
    expect(r.out.trim()).toBe(`600 700 ${KUBE.length}`)
    expect(left()).toEqual([])
  })
  it('on stdin and as a variable, a variable can also hold the path', async () => {
    expect((await run(`process.stdin.on('data',d=>console.log(String(d).length))`, { as: 'stdin' }, TOKEN)).out.trim()).toBe(String(TOKEN.length))
    expect((await run(`console.log(process.env.T.length)`, { as: 'env', env: 'T' }, TOKEN)).out.trim()).toBe(String(TOKEN.length))
    expect((await run(`console.log(process.env.KUBECONFIG)`, { as: 'pipe', env: 'KUBECONFIG' })).out.trim()).toBe('/dev/fd/3')
  })
  it('puts a bare token into the file the program wants', async () => {
    const r = await run(
      `console.log(require('fs').readFileSync(process.argv[2],'utf8')==='user:\\n  token: ${TOKEN}\\n')`,
      { as: 'pipe', template: 'user:\n  token: {{key}}\n' },
      TOKEN
    )
    expect(r.out.trim()).toBe('true')
  })
})

describe('what a command can print', () => {
  it('is hidden in every spelling a program ordinarily uses', async () => {
    const r = await run(
      `const t=process.env.T,b=Buffer;
       console.log(b.from(t).toString('base64'));console.log(b.from('user:'+t+'@x').toString('base64'));
       console.log(b.from('ab'+t).toString('base64'));console.log(b.from(t).toString('hex'));
       console.log(encodeURIComponent(t));console.log([...t].reverse().join(''));
       console.log(t.slice(0,9)+'\\x1b[31m'+t.slice(9)+'\\x1b[0m')`,
      { as: 'env', env: 'T' },
      TOKEN
    )
    const lines = r.out.trim().split('\n')
    expect(lines).toHaveLength(7)
    for (const l of lines) expect(l).toContain(HIDDEN)
    expect(r.out).not.toContain(TOKEN.slice(4, 16))
    // The honest limit (docs/agent-notes/keys.md): a program set on it can re-code it past any list.
    const odd = await run(`console.log([...process.env.T].join('-'))`, { as: 'env', env: 'T' }, TOKEN)
    expect(odd.out).toContain([...TOKEN].join('-'))
  })
  it('hides the secrets of a file, not its addresses and names', () => {
    const f = hiddenForms(secretParts(KUBE))
    expect(hideForms('pods at https://api.made-up-prod.example.com:6443 in made-up-prod', f)).not.toContain(HIDDEN)
    expect(hideForms(`Authorization: Bearer ${TOKEN}`, f)).toBe(`Authorization: Bearer ${HIDDEN}`)
    expect(hideForms(PEM_BODY, f)).toBe(HIDDEN)
    const json = JSON.stringify({ project_id: 'my-app', private_key: PEM, client_email: 'a@b.example' })
    const j = hiddenForms(secretParts(json))
    expect(hideForms(PEM_BODY, j)).toBe(HIDDEN)
    expect(hideForms('my-app a@b.example', j)).toBe('my-app a@b.example')
  })
  it.skipIf(!existsSync('/usr/bin/python3'))('is hidden as Python prints it, as aws --debug does (review 8)', () => {
    const code = `import json,sys
k=sys.stdin.read()
for t in (k, json.dumps({'S': k}), json.dumps({'S': k}, ensure_ascii=False)):
  print(repr(t)); print(repr(t.encode())); print(repr({'x': [t]}))`
    for (const key of [`made'up"key\\x-12345`, `made'up\\key-12345`, `made"up\\key-12345`, `mädé'up"ключ-12345`, `{"password": "it's\\"made\\\\up-12345"}`]) {
      const out = spawnSync('/usr/bin/python3', ['-I', '-c', code], { input: key, encoding: 'utf8', env: { PYTHONIOENCODING: 'utf8' } }).stdout
      expect(out.trim().split('\n')).toHaveLength(9)
      const hidden = hideForms(out, hiddenForms(secretParts(key)))
      for (const l of hidden.trim().split('\n')) expect(l, key).toContain(HIDDEN)
      expect(hidden, key).not.toContain('12345')
    }
  })
  it('is hidden before a long answer is cut', async () => {
    const r = await run(
      `const t=process.env.T;process.stdout.write('x'.repeat(39990)+t+'y'.repeat(50000))`,
      { as: 'env', env: 'T' },
      TOKEN
    )
    expect(r.out).not.toContain(TOKEN.slice(0, 8))
    expect(r.out).toContain('more characters left out')
  })
})

describe('what surrounds a command', () => {
  it('is an empty home of its own and nothing of the app or the person', async () => {
    process.env.AN_INHERITED_SETTING = 'x'
    process.env.KUBECONFIG = '/somewhere'
    try {
      const r = await run(
        `const fs=require('fs'),os=require('os');console.log(JSON.stringify({home:os.homedir(),in:fs.readdirSync(os.homedir()),env:Object.keys(process.env),e:process.env}))`,
        { as: 'pipe' }
      )
      const s = JSON.parse(r.out)
      expect(s.home).toMatch(/key-run-[0-9a-f]+\/home$/)
      expect(s.in).toEqual(['tmp'])
      expect(s.env).not.toContain('AN_INHERITED_SETTING')
      expect(s.env).not.toContain('KUBECONFIG')
      for (const k of ['CURL_HOME', 'CFFIXED_USER_HOME']) expect(s.e[k]).toBe(s.home)
      expect(s.e.XDG_CONFIG_HOME.startsWith(s.home)).toBe(true)
      expect(s.e.KUBERC).toBe('off')
      expect(left()).toEqual([])
    } finally {
      delete process.env.AN_INHERITED_SETTING
      delete process.env.KUBECONFIG
    }
  })
})

describe('the end of a command', () => {
  it('a force quit ends the command and takes the key file away at once', async () => {
    // A second process stands in for the app: it runs the real code, and is killed in the middle.
    const { build } = await import('esbuild')
    const app = join(root, 'app.cjs')
    await build({ entryPoints: [join(__dirname, 'key-run.ts')], bundle: true, platform: 'node', outfile: app, logLevel: 'silent' })
    const pidFile = join(root, 'pid')
    const main = `require(${JSON.stringify(app)}).runWithKeys({path:process.execPath,argv:['node','-e','require("fs").writeFileSync(${JSON.stringify(pidFile)},process.pid+" "+process.argv[1]);setInterval(()=>{},1000)','{key}'],uses:[{use:{key:'k',as:'file'},value:'${TOKEN}'}],cwd:null,envPath:'/usr/bin',timeoutMs:60000,tempRoot:${JSON.stringify(root)}})`
    const p = spawn(process.execPath, ['-e', main], { stdio: 'ignore' })
    const until = async (ok: () => boolean): Promise<void> => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((d) => setTimeout(d, 50))
      expect(ok()).toBe(true)
    }
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').includes(' '))
    const [pid, file] = readFileSync(pidFile, 'utf8').split(' ')
    expect(readFileSync(file, 'utf8')).toBe(TOKEN)
    p.kill('SIGKILL')
    await until(() => left().length === 0)
    await until(() => { try { process.kill(Number(pid), 0); return false } catch { return true } })
  })
  it('stops one that takes too long, and what it started', async () => {
    const mark = join(root, 'alive')
    const t0 = Date.now()
    const r = await run(
      `require('child_process').spawn(process.execPath,['-e','setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(mark)},"x"),2500)'],{stdio:'inherit'});setInterval(()=>{},1000)`,
      { as: 'pipe' },
      KUBE,
      1200
    )
    expect(r.stopped).toBe(true)
    expect(Date.now() - t0).toBeLessThan(2400)
    await new Promise((d) => setTimeout(d, 1800))
    expect(existsSync(mark)).toBe(false)
  })
  it('says so when it cannot start, and cleans up', async () => {
    const bad = join(root, 'bad')
    writeFileSync(bad, 'not a program')
    const r = await runWithKeys({
      path: bad, argv: ['bad', '{key}'], uses: [{ use: { key: 'k', as: 'file' }, value: TOKEN }],
      cwd: join(root, 'nowhere'), envPath: '/usr/bin', timeoutMs: 5000, tempRoot: root
    })
    expect(r.err).toContain('could not be started')
    expect(left()).toEqual([])
  })
  it('sweeps files a crash left', () => {
    writeFileSync(join(root, 'key-run-abc'), 'x')
    writeFileSync(join(root, 'keys.vault'), 'x')
    sweepKeyRuns(root)
    expect(readdirSync(root)).toEqual(['keys.vault'])
  })
})

it('a yes holds for the same command, folder, way and program only', () => {
  const p = join(root, 'tool')
  writeFileSync(p, 'one')
  chmodSync(p, 0o755)
  expect(findProgram('tool', `relative:${root}`, '/')).toBe(p)
  expect(findProgram('tool', '/usr/bin', '/')).toBeNull()
  const u: KeyUse[] = [{ key: 'k', as: 'pipe' }]
  const h = commandHash([{ argv: ['tool', 'a'], path: p }], u, root)
  expect(commandHash([{ argv: ['tool', 'a'], path: p }], u, root)).toBe(h)
  expect(commandHash([{ argv: ['tool', 'b'], path: p }], u, root)).not.toBe(h)
  expect(commandHash([{ argv: ['tool', 'a'], path: p }], u, '/')).not.toBe(h)
  expect(commandHash([{ argv: ['tool', 'a'], path: p }], [{ key: 'k', as: 'pipe', template: 'x{{key}}' }], root)).not.toBe(h)
  writeFileSync(p, 'two')
  expect(commandHash([{ argv: ['tool', 'a'], path: p }], u, root)).not.toBe(h)
})
