import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { folderBehind, homeOf, mayRead, ownerOf, procsIn } from './ship-owner'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ship-owner-')))
const all: ChildProcess[] = []
afterAll(() => {
  for (const p of all) p.kill()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
const folder = (name: string): string => {
  const d = join(root, name)
  mkdirSync(d, { recursive: true })
  return d
}
const code = "require('http').createServer((q,r)=>r.end('x')).listen(0,'127.0.0.1',function(){console.log('http://127.0.0.1:'+this.address().port)})"
/** A small server started in that folder; `away`: it moves out of it at once, as some servers do. */
const serve = (cwd: string, away = false): Promise<string> => {
  const run = away ? `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(`process.chdir('/');${code}`)}],{stdio:'inherit'}).on('exit',()=>process.exit());process.on('SIGTERM',()=>process.exit())` : code
  const p = spawn(process.execPath, ['-e', run], { cwd })
  all.push(p)
  return new Promise((ok) => p.stdout!.on('data', (d) => ok(String(d).trim())))
}
it.skipIf(process.platform === 'win32')('knows a program of the project from another one, and an empty port', async () => {
  const shop = folder('shop')
  folder('shop/web')
  writeFileSync(join(folder('shop/.git'), 'HEAD'), 'x')
  const [mine, sub, away, other] = await Promise.all([serve(shop), serve(join(shop, 'web')), serve(shop, true), serve(folder('other'))])
  expect(await Promise.all([mine, sub, away, other].map((u) => ownerOf(u, shop)))).toEqual(['project', 'project', 'project', 'other'])
  expect(await ownerOf('http://127.0.0.1:9/', shop)).toBe('nobody')
  // Its own servers may be read by the app, another program not; for an app somebody gave the address of, too.
  expect(await Promise.all([sub, other].map((u) => mayRead(u, shop)))).toEqual(['yes', 'no'])
  // Where nobody can tell it goes, and the person is told.
  expect([await mayRead('http://127.0.0.1:9/', shop), await mayRead(other, undefined)]).toEqual(['unsure', 'unsure'])
  expect(await folderBehind(sub)).toBe(shop)
  expect(homeOf(join(shop, 'web'))).toBe(shop)
})
it.skipIf(process.platform === 'win32')('another checkout below the project is another program, a submodule is not', async () => {
  const shop = folder('work/shop')
  const git = (d: string, to: string): string => (writeFileSync(join(folder(d), '.git'), `gitdir: ${to}\n`), join(root, d))
  folder('work/shop/.git')
  const branch = git('work/shop/.worktrees/other-branch', `${shop}/.git/worktrees/other-branch`)
  folder('work/shop/.worktrees/other-branch/web')
  const sub = git('work/shop/libs/ui', '../../.git/modules/ui')
  const [theirs, deep, part, copy] = await Promise.all([serve(branch), serve(join(branch, 'web')), serve(sub), serve(folder('work/shop/.worktrees/a-copy'))])
  expect(await ownerOf(copy, shop)).toBe('other')
  expect(await Promise.all([theirs, deep, part].map((u) => ownerOf(u, shop)))).toEqual(['other', 'other', 'project'])
  expect(await mayRead(theirs, shop)).toBe('no')
  // The app that is checked stands in it itself.
  expect(await ownerOf(deep, shop, join(branch, 'web'))).toBe('project')
  expect(await ownerOf(theirs, branch)).toBe('project')
})
it('reads what lsof says', () => {
  expect(procsIn('p12\ncnode\nfcwd\nn/work/shop\np13\ncpython\n')).toEqual([{ pid: 12, name: 'node', cwd: '/work/shop' }, { pid: 13, name: 'python', cwd: '' }])
})
