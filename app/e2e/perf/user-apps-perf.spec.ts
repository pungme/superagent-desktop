import { test, expect } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electronBin from 'electron'

/**
 * What ten installed apps cost while nobody uses them, against the idle budget (budget-perf.spec.ts):
 * the same store with none and with ten, both running at once so both meet the same Mac.
 *
 *   PERF=1 COVE_PERF_DATA=<data_copy folder> npx playwright test e2e/perf/user-apps-perf.spec.ts
 *
 * Nobody drives them, nothing real is started: agents are stand-ins, HOME and folders are scratch.
 */
const DATA = process.env.COVE_PERF_DATA
const BUDGET = Number(process.env.PERF_BUDGET_CPU || 2)
/** Another build for the run without apps (main's, for a before/after). */
const BEFORE = process.env.PERF_BEFORE_MAIN
const MS = Number(process.env.PERF_HIDDEN_MS || 60_000)

test('ten installed apps stay inside the idle budget', async () => {
  test.skip(process.env.PERF !== '1' || !DATA, 'set PERF=1 and COVE_PERF_DATA')
  test.setTimeout(5 * 60_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-apps-perf-'))
  const start = (apps: number): { pid: number; stop: () => Promise<void> } => {
    const base = join(tmp, String(apps))
    const [data, home, proj] = ['data', 'home', 'proj'].map((d) => join(base, d))
    for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
    let sql = `update chats set cwd=case when cwd is null then null else '${proj}' end; update workspaces set path='${proj}';
      create table if not exists user_apps (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'app', color TEXT NOT NULL DEFAULT 'graphite', chatId TEXT NOT NULL, spaceId TEXT, position INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL); delete from user_apps;`
    for (let i = 0; i < apps; i++) {
      const id = (0xa00000000000 + i).toString(16)
      const files = join(data, 'apps', id, 'files')
      mkdirSync(files, { recursive: true })
      // A page that never rests, so one left running would show.
      writeFileSync(join(files, 'index.html'), `<title>App ${i}</title><script>(function f(){requestAnimationFrame(f)})();setInterval(()=>{for(let i=0;i<1e6;i++);},50)</script>`)
      writeFileSync(join(data, 'apps', id, 'data.json'), '{"d:x":"1"}')
      sql += `insert into user_apps values('${id}','App ${i}','app','blue','none-${i}',null,${i},1);`
    }
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), sql])
    const c = spawn(electronBin as unknown as string, ['--use-mock-keychain', '--password-store=basic', (!apps && BEFORE) || join(__dirname, '..', '..', 'out', 'main', 'index.js')], {
      env: {
        ...process.env,
        HOME: home,
        COVE_USER_DATA: data,
        COVE_E2E_QUIET: '1',
        COVE_E2E_TRUE_SIGHT: '1',
        COVE_E2E_FAKE_WORKING: '1',
        COVE_E2E_CLAUDE_BIN: '/usr/bin/false',
        COVE_E2E_AGY_BIN: '/usr/bin/false',
        COVE_NO_GIT_FETCH: '1',
        NODE_ENV: 'production'
      },
      stdio: 'ignore'
    })
    return {
      pid: c.pid!,
      stop: async () => {
        const gone = new Promise((r) => c.once('exit', r))
        c.kill()
        await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))])
      }
    }
  }
  const tree = (root: number): number[] => {
    const rows = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' }).split('\n').map((l) => l.trim().split(/\s+/).map(Number))
    const out = [root]
    for (const p of out) out.push(...rows.filter((r) => r[1] === p).map((r) => r[0]))
    return out
  }
  const read = (pids: number[]): Map<number, { cpu: number; rss: number }> => {
    let s = ''
    try {
      s = execFileSync('ps', ['-o', 'pid=,rss=,time=', '-p', pids.join(',')], { encoding: 'utf8' })
    } catch (e) {
      s = String((e as { stdout?: string }).stdout ?? '')
    }
    return new Map(
      s.split('\n').flatMap((l) => {
        const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)/.exec(l)
        return m ? [[Number(m[1]), { rss: Number(m[2]) / 1024, cpu: Number(m[3] ?? 0) * 3600 + Number(m[4]) * 60 + Number(m[5]) }] as const] : []
      })
    )
  }
  const kind = (pid: number): string => {
    try {
      const c = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
      return /--utility-sub-type=(\S+)/.exec(c)?.[1] ?? /--type=(\S+)/.exec(c)?.[1] ?? c.trim().split(/\s/)[0].split('/').pop()!
    } catch {
      return 'gone'
    }
  }
  const runs = [0, 10].map((n) => ({ n, ...start(n) }))
  try {
    await new Promise((r) => setTimeout(r, Number(process.env.PERF_SETTLE_MS || 30_000)))
    const before = runs.map((r) => read(tree(r.pid)))
    const t0 = Date.now()
    await new Promise((r) => setTimeout(r, MS))
    const secs = (Date.now() - t0) / 1000
    const got = runs.map((r, i) => {
      const after = read([...before[i].keys()])
      let cpu = 0
      let rss = 0
      const by: Record<string, number> = {}
      for (const [pid, v] of after) {
        const used = v.cpu - before[i].get(pid)!.cpu
        const what = kind(pid)
        by[what] = Math.round(((by[what] ?? 0) + (used / secs) * 100) * 10) / 10
        cpu += used
        rss += v.rss
      }
      return { apps: r.n, processes: after.size, cpuPct: Math.round((cpu / secs) * 1000) / 10, memMB: Math.round(rss), by }
    })
    console.log('USERAPPS', JSON.stringify(got))
    for (const g of got) expect(g.processes, 'the app is running').toBeGreaterThan(2)
    expect(got[1].processes, 'no app has a process of its own while closed').toBeLessThanOrEqual(got[0].processes)
    expect(got[1].cpuPct).toBeLessThan(BUDGET)
  } finally {
    await Promise.all(runs.map((r) => r.stop()))
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})
