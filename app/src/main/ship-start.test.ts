import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  for (const dev of ['node server.mjs', 'next dev -p 3000', 'PORT=3000 vite', 'cross-env NODE_ENV=development webpack serve', 'tsc && node dist/server.js', 'npx astro dev', 'node --watch --enable-source-maps server.mjs', 'nodemon --watch src server.js', 'NODE_OPTIONS=--max-old-space-size=4096 next dev', 'tsx watch src/index.ts', 'vite --config vite.dev.js']) expect(is({ dev }), dev).toBe('goes')
  expect(is({ dev: 'concurrently "npm:web" "npm:css"', web: 'next dev', css: 'tailwindcss -w' })).toBe('goes')
  expect(is({ dev: 'npm run web', web: 'vite' })).toBe('goes')
  expect(is({ dev: 'run-p web:*', 'web:a': 'vite', 'web:b': 'vite --port 2' })).toBe('goes')
})
it('one that runs a file or a program of its own beside the app asks', () => {
  for (const dev of ['node tools/go.js && next dev', './run.sh', 'bash start.sh', 'stripe-mock & next dev', 'make dev', 'turbo dev', 'npm run gone', 'npm run $X', 'node $(cat x)']) expect(is({ dev }), dev).toBe('asks')
  expect(is({ dev: 'next dev', predev: 'node tools/go.js' })).toBe('asks')
  expect(is({ dev: 'concurrently "npm:a" "npm:b"', a: 'next dev', b: 'node worker.js' })).toBe('asks')
})
it('one that runs in another package, or something before the app, asks', () => {
  for (const dev of ['npm run dev -w packages/web', 'npm run dev --workspace=packages/web', 'npm run dev --workspaces', 'npm run dev --prefix ../other', 'npm --prefix ../other run dev', 'pnpm -r run dev', 'pnpm --filter web dev', 'pnpm -C web dev', 'yarn --cwd web dev', 'yarn workspace web dev', 'nodemon --exec sh ./start-all.sh', 'nodemon -x ./tools/all server.js', 'node --import ./tools/first.mjs server.mjs', 'node -r ./tools/first.js server.js', 'node --require ./x server.js', 'node --loader ./x.mjs server.js', 'node --experimental-loader=./x.mjs server.js', 'node -e "require(\'./tools/x\')"', 'NODE_OPTIONS="--import ./x.mjs" next dev', 'PATH=./tools:$PATH next dev', 'npm_config_script_shell=./x npm run web', 'tsup --onSuccess "node x.js"', 'vite --config ../other/vite.config.js', 'echo hi | sh', 'deno task all', 'python3 -c "x"', 'python3 -m tools.all'])
    expect(is({ dev, web: 'vite' }), dev).toBe('asks')
  expect(is({ start: 'npm start --prefix server' })).toBe('asks')
})
it('one that starts something from outside the project, or from the web, asks', () => {
  for (const dev of ['node ../other/server.mjs', 'next dev ../other', 'vite ../other', 'vite /srv/other', 'node ~/other/server.mjs', 'node src/../../other/server.mjs', 'deno run -A https://other.example/x.ts', 'php -d auto_prepend_file=tools/x.php -S localhost:3000', 'node --env-file=../other/dev.settings server.mjs', 'vite --config ../other/vite.config.js', 'CONFIG=../other/x.json node server.mjs', 'nodemon start-all.sh', 'nodemon ./tools/all'])
    expect(is({ dev }), dev).toBe('asks')
  for (const dev of ['node ./server.mjs', 'next dev ./web', 'nodemon', 'nodemon server', 'nodemon -w src -e ts,js src/index.ts', 'php -S localhost:3000 -t public', 'wait-on http://localhost:3000 && vite', 'deno run -A main.ts', 'API=http://127.0.0.1:4000 vite']) expect(is({ dev }), dev).toBe('goes')
})
it('shows what stands in the other package, and does not offer what would deploy there', () => {
  mkdirSync(join(dir, 'server'), { recursive: true })
  const there = (start: string): void => writeFileSync(join(dir, 'server', 'package.json'), JSON.stringify({ scripts: { start } }))
  there('node tools/prepare.js && node server.js')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'npm start --prefix server' } }))
  expect(startOf(dir)).toMatchObject({ asks: true, runs: expect.stringContaining('(in server) node tools/prepare.js') })
  there('vercel --prod')
  expect(startOf(dir)).toBeUndefined()
})
it('what comes from the web by a name, or stands behind a $, asks', () => {
  for (const dev of ['deno run -A npm:evil', 'deno run -A jsr:@a/evil', 'bun x evil', 'node $HOME/x.mjs', 'node ${INIT_CWD}/x.mjs', 'deno run -A http://localhost:80@other.invalid/x.ts']) expect(is({ dev }), dev).toBe('asks')
  expect(is({ dev: 'node server.mjs --proxy http://localhost:4000' })).toBe('goes')
})
it('nodemon with commands in its settings asks, and Next and Vite are known by the start command alone', () => {
  writeFileSync(join(dir, 'nodemon.json'), '{"exec":"sh all.sh"}')
  expect(is({ dev: 'nodemon server.js' })).toBe('asks')
  rmSync(join(dir, 'nodemon.json'))
  const dev = (scripts: Record<string, string>): string | undefined => (writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts })), startOf(dir)?.dev)
  expect([dev({ dev: 'next dev -p 3000' }), dev({ dev: 'vite' }), dev({ dev: 'npm run web', web: 'vite --port 3' }), dev({ dev: 'node server.mjs' }), dev({ dev: 'vite build' })]).toEqual(['next', 'vite', 'vite', undefined, undefined])
})
it('what it calls is looked at, however deep, and one that would change something is not offered', () => {
  expect(is({ dev: 'npm run all', all: 'run-s a b', a: 'next build', b: 'vercel --prod' })).toBe('not offered')
  expect(is({ dev: 'concurrently "npm:a" "npm:b"', a: 'next dev', b: 'prisma migrate reset; rm -rf data' })).toBe('not offered')
  expect(is({ dev: 'npm run db:reset && next dev', 'db:reset': 'echo' })).toBe('not offered')
  expect(is({ dev: 'npm run a', a: 'npm run dev' })).toBe('goes')
  expect(is({ build: 'x' })).toBe('not offered')
})
