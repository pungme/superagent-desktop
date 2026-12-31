import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { startOf } from './ship-start'

const dir = mkdtempSync(join(tmpdir(), 'ship-start-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const is = (scripts: Record<string, string>): string => {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }))
  const s = startOf(dir)
  return !s ? 'not offered' : s.asks ? 'asks' : 'goes'
}
it('a start that only starts the app goes ahead', () => {
  for (const dev of ['node server.mjs', 'next dev -p 3000', 'PORT=3000 vite', 'cross-env NODE_ENV=development webpack serve', 'tsc && node dist/server.js', 'npx astro dev']) expect(is({ dev }), dev).toBe('goes')
  expect(is({ dev: 'concurrently "npm:web" "npm:css"', web: 'next dev', css: 'tailwindcss -w' })).toBe('goes')
  expect(is({ dev: 'npm run web', web: 'vite' })).toBe('goes')
  expect(is({ dev: 'run-p web:*', 'web:a': 'vite', 'web:b': 'vite --port 2' })).toBe('goes')
})
it('one that runs a file or a program of its own beside the app asks', () => {
  for (const dev of ['node tools/go.js && next dev', './run.sh', 'bash start.sh', 'stripe-mock & next dev', 'make dev', 'turbo dev', 'npm run gone', 'npm run $X', 'node $(cat x)']) expect(is({ dev }), dev).toBe('asks')
  expect(is({ dev: 'next dev', predev: 'node tools/go.js' })).toBe('asks')
  expect(is({ dev: 'concurrently "npm:a" "npm:b"', a: 'next dev', b: 'node worker.js' })).toBe('asks')
})
it('what it calls is looked at, however deep, and one that would change something is not offered', () => {
  expect(is({ dev: 'npm run all', all: 'run-s a b', a: 'next build', b: 'vercel --prod' })).toBe('not offered')
  expect(is({ dev: 'concurrently "npm:a" "npm:b"', a: 'next dev', b: 'prisma migrate reset; rm -rf data' })).toBe('not offered')
  expect(is({ dev: 'npm run db:reset && next dev', 'db:reset': 'echo' })).toBe('not offered')
  expect(is({ dev: 'npm run a', a: 'npm run dev' })).toBe('goes')
  expect(is({ build: 'x' })).toBe('not offered')
})
