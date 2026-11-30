import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { IdleClock, devRuntime, folderLabel, listProcesses, parseListeners, parseProcRows, processLine, stopChoices } from '../shared/agent-processes'

/**
 * Opt-in, read-only (REAL_PROCS=1, REAL_PROCS_OUT=<file>): what conductor_list_processes would show on THIS
 * Mac for servers no agent of ours started. Nothing is stopped.
 */
const on = process.env.REAL_PROCS === '1'
const sh = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64e6, timeout: 30_000 })
  } catch (e) {
    return String((e as { stdout?: string }).stdout ?? '')
  }
}
describe.skipIf(!on)('real listing', () => {
  it('lists the dev servers on this Mac', () => {
    const rows = parseProcRows(sh('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,pcpu=,rss=,cputime=,etime=,args=']))
    const listeners = parseListeners(sh('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']))
    const cands = rows.filter((r) => devRuntime(r.args)).map((r) => r.pid)
    const cwd = new Map<number, string>()
    let pid = 0
    for (const l of sh('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', cands.join(',')]).split('\n')) {
      if (l.startsWith('p')) pid = +l.slice(1)
      else if (l.startsWith('n') && pid) cwd.set(pid, l.slice(1))
    }
    const DB = join(homedir(), 'Library/Application Support/SuperAgent/cove.db')
    const projects = sh('/usr/bin/sqlite3', ['-readonly', '-separator', '\t', DB, "select name, path from workspaces where path != ''"])
      .trim().split('\n').map((l) => { const [name, path] = l.split('\t'); return { name, path } })
    // Superagent's own tree is excluded by the app; here: anything under the running app's process.
    const app = rows.find((r) => /SuperAgent\.app\/Contents\/MacOS\/SuperAgent$/.test(r.args))
    const ours = new Set<number>()
    if (app) {
      const kids = new Map<number, number[]>()
      for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid])
      const st = [app.pid]
      while (st.length) { const p = st.pop()!; ours.add(p); st.push(...(kids.get(p) ?? [])) }
    }
    const list = listProcesses({
      rows, ownerOf: () => null, chats: new Map(), listeners,
      cwdOf: (p) => cwd.get(p) ?? null,
      labelOf: (c) => folderLabel(c, projects, ['/tmp', '/private/tmp', tmpdir()]),
      ours, idleMs: new IdleClock().update(rows, Date.now()), selfPid: process.pid
    })
    const out = process.env.REAL_PROCS_OUT ?? '/tmp/real-procs.txt'
    mkdirSync(join(out, '..'), { recursive: true })
    writeFileSync(out, `servers not started by an agent Superagent saw (${list.length}), ${new Date().toISOString()}\n`)
    for (const p of list) appendFileSync(out, processLine(p) + '\n')
    appendFileSync(out, '\nask block options:\n' + JSON.stringify(stopChoices(list), null, 1) + '\n')
    expect(list.every((p) => p.verdict === 'list')).toBe(true)
  }, 120_000)
})
