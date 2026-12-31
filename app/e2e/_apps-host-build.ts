import { build } from 'esbuild'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const app = join(__dirname, '..')
const out = join(app, 'out', 'apps-host')

/** `_apps-host.ts` and the app page's preload, built inside app/ so better-sqlite3 is found. */
export async function buildAppsHost(): Promise<void> {
  const one = { bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' } as const
  await build({
    ...one,
    entryPoints: [join(__dirname, '_apps-host.ts')],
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
  await build({ ...one, entryPoints: [join(app, 'src', 'preload', 'user-app.ts')], outfile: join(out, 'preload', 'user-app.js'), external: ['electron'] })
}

export interface Host {
  port: number
  ask: (path: '/rpc' | '/show' | '/close' | '/in', body: object) => Promise<any> // eslint-disable-line @typescript-eslint/no-explicit-any
  stop: () => Promise<void>
}
export async function startAppsHost(data: string, rows: object[], port = 0): Promise<Host> {
  const file = join(data, 'port')
  rmSync(file, { force: true })
  const bin = createRequire(join(app, 'package.json'))('electron') as string
  const p: ChildProcess = spawn(bin, ['--use-mock-keychain', '--password-store=basic', join(out, 'main', 'index.js')], {
    cwd: dirname(out),
    env: { ...process.env, APPS_HOST_DATA: data, APPS_HOST_ROWS: JSON.stringify(rows), APPS_HOST_PORT: String(port), COVE_USER_DATA: data, COVE_E2E_QUIET: '1' },
    stdio: ['ignore', 'inherit', 'inherit']
  })
  for (let i = 0; i < 200 && !existsSync(file); i++) {
    if (p.exitCode !== null) throw new Error(`the host ended (${p.exitCode})`)
    await new Promise((r) => setTimeout(r, 100))
  }
  const at = Number(readFileSync(file, 'utf8'))
  return {
    port: at,
    ask: async (path, body) => (await fetch(`http://127.0.0.1:${at}${path}`, { method: 'POST', body: JSON.stringify(body) })).json(),
    stop: () => new Promise((done) => { p.once('exit', () => done()); p.kill('SIGKILL') })
  }
}
