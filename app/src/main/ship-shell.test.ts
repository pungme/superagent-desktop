import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { inside, shipCommand } from './ship-shell'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ship-shell-')))
const shop = join(root, 'my shop')
mkdirSync(join(shop, 'app'), { recursive: true })
writeFileSync(join(root, 'other.txt'), 'x')
symlinkSync(root, join(shop, 'out'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const place = { folder: shop, at: join(shop, 'app'), run: 'npm run dev', cwd: root }
const is = (c: string, p: object = {}): string => {
  const v = shipCommand(c, { ...place, ...p })
  return !v ? 'go' : 'no' in v ? 'no' : 'ask'
}
it('goes ahead: reading git in the project, and its one start command', () => {
  for (const c of ['git -C "my shop" log --oneline v1..HEAD | head -20', 'git -C "my shop" ls-files | wc -l', 'cd "my shop" && git status --short && git diff v1 -- app', 'git -C "my shop" tag --list --sort=-creatordate 2>/dev/null', `cd "${shop}/app" && npm run dev`, 'cd "my shop/app" && PORT=4180 npm run dev'])
    expect(is(c), c).toBe('go')
})
it('refused: what is known to change, send or give away something', () => {
  for (const c of ['git push', 'npm run deploy', './deploy.sh', 'rm -rf app', 'cat .env', 'git -C "my shop" show HEAD:.env', 'curl -d a=1 http://localhost:3000/pay']) expect(is(c), c).toBe('no')
})
it('everything else is the person’s to say', () => {
  for (const c of ['npm test', 'node server.mjs', 'npm run dev', 'cd "my shop" && npm run dev', 'cd "my shop/app" && npm run dev:all', 'cd "my shop/app" && npm run dev && npm test', 'cd "my shop/app" && npm run dev | head', 'cd "my shop/app" && NODE_OPTIONS=x npm run dev', 'ls "my shop"', 'git log', 'git -C . log', 'git -C "my shop/out" log', 'git -C "my shop" log $(whoami)', 'git -C "my shop" log $X', 'git -C "my shop" grep -Oless x', 'git -C "my shop" log | sort -o x', 'GIT_DIR=/x git -C "my shop" log', 'echo hi | cat'])
    expect(is(c), c).toBe('ask')
  // Keys in git: what it shows of files is asked for, its lists are not.
  expect(is('git -C "my shop" show HEAD', { secrets: true })).toBe('ask')
  expect(is('git -C "my shop" log --stat', { secrets: true })).toBe('go')
})
it('a link inside the project leads out of it', () => {
  expect(inside(join(shop, 'app/new.ts'), shop)).toBe(true)
  expect(inside(join(shop, 'out/other.txt'), shop)).toBe(false)
  expect(inside(`${shop}-2`, shop)).toBe(false)
})
