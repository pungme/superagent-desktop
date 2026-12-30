import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = join(__dirname, '..')
const out = join(root, 'out', 'app-close')

test('closed and opened again while the first page is slow to go: the newer value stays, and what came late shows', async () => {
  test.setTimeout(90_000)
  const one = { bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' } as const
  await build({
    ...one,
    entryPoints: [join(__dirname, '_app-close-host.ts')],
    outfile: join(out, 'main', 'index.js'),
    packages: 'external',
    plugins: [
      {
        // electron-vite's own endings: the words of a file, or the place of one this host never uses.
        name: 'vite-endings',
        setup(b) {
          b.onResolve({ filter: /\?(raw|asset|nodeWorker|modulePath)$/ }, (a) => {
            const [path, how] = a.path.split('?')
            return { path: resolve(a.resolveDir, path), namespace: how === 'raw' ? 'raw' : 'none' }
          })
          b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: readFileSync(a.path, 'utf8'), loader: 'text' }))
          b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'module.exports = ""', loader: 'js' }))
        }
      }
    ]
  })
  await build({ ...one, entryPoints: [join(root, 'src', 'preload', 'user-app.ts')], outfile: join(out, 'preload', 'user-app.js'), external: ['electron'] })
  const data = mkdtempSync(join(tmpdir(), 'cove-app-close-'))
  try {
    execFileSync(createRequire(join(root, 'package.json'))('electron') as string, ['--use-mock-keychain', '--password-store=basic', join(out, 'main', 'index.js')], {
      env: { ...process.env, APP_CLOSE_DATA: data, COVE_USER_DATA: data, COVE_E2E_QUIET: '1' },
      timeout: 40_000
    })
    expect(JSON.parse(readFileSync(join(data, 'result.json'), 'utf8'))).toEqual({ page: ['newer', 'late'], disk: { 'd:a': '"newer"', 'd:b': '"late"' } })
  } finally {
    rmSync(data, { recursive: true, force: true })
  }
})
