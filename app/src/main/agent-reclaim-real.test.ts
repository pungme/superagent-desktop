import { describe, expect, it } from 'vitest'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createReclaimer } from './agent-reclaim-core'
import { parseProcs } from '../shared/agent-leftovers'

/**
 * A REAL run on this Mac, opt-in (REAL_RECLAIM=1, REAL_RECLAIM_OUT=<folder for the evidence>): a
 * stand-in agent (a process of its own) starts a dev server and boots a real simulator; a bystander
 * server (the user's) and a second agent's server run beside it. The agent finishes (Done); the
 * reclaimer, with the real `ps`, real signals and real simulator shutdown, must free the agent's
 * server and simulator and nothing else. Uses a throwaway simulator it creates and deletes.
 */
const on = process.env.REAL_RECLAIM === '1'
const out = process.env.REAL_RECLAIM_OUT ?? '/tmp/reclaim-real'

const sh = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 120_000 })
  } catch (e) {
    return String((e as { stdout?: string }).stdout ?? '')
  }
}
const log = (line: string): void => {
  appendFileSync(join(out, 'evidence.txt'), line + '\n')
  console.log(line)
}
const portUp = (port: number): boolean => {
  try {
    execFileSync('/usr/bin/curl', ['-s', '-m', '2', '-o', '/dev/null', `http://127.0.0.1:${port}/`])
    return true
  } catch {
    return false
  }
}
const psRows = (): ReturnType<typeof parseProcs> =>
  parseProcs(sh('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,pcpu=,args=']))
const simState = (udid: string): string => {
  const j = JSON.parse(sh('xcrun', ['simctl', 'list', 'devices', '--json'])) as {
    devices: Record<string, { udid: string; state: string }[]>
  }
  for (const l of Object.values(j.devices)) for (const d of l) if (d.udid === udid) return d.state
  return 'gone'
}

describe.skipIf(!on)('real run: an agent that boots a simulator and runs a dev server', () => {
  it('frees its server and its simulator when it is done, and nothing else', async () => {
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'evidence.txt'), `real reclaim run ${new Date().toISOString()}\n`)
    const PA = 18431
    const PB = 18432
    const PU = 18433
    // a throwaway simulator
    const rt = JSON.parse(sh('xcrun', ['simctl', 'list', 'runtimes', '--json'])) as {
      runtimes: { identifier: string; isAvailable: boolean; platform?: string; supportedDeviceTypes: { identifier: string; name: string }[] }[]
    }
    const runtime = rt.runtimes.find((r) => r.isAvailable && /iOS/i.test(r.platform ?? r.identifier))!
    const type = runtime.supportedDeviceTypes.find((t) => /^iPhone/.test(t.name))!
    const udid = sh('xcrun', ['simctl', 'create', 'Superagent iPhone (reclaim test)', type.identifier, runtime.identifier]).trim()
    log(`created throwaway simulator ${udid} (${type.name}, ${runtime.identifier})`)

    // agent A (backend process) runs a dev server and a watcher; agent B runs its own server
    // Each waits for its go-file (so the baseline look comes first, like a tool call after start-up).
    const go = (n: string): string => join(out, `go-${n}`)
    const agent = (n: string, body: string): ReturnType<typeof spawn> =>
      spawn('/bin/sh', ['-c', `while [ ! -f ${go(n)} ]; do sleep 0.2; done; ${body}`], { detached: true, stdio: 'ignore' })
    const agentA = agent('A', `python3 -m http.server ${PA} --bind 127.0.0.1 & sleep 900 & wait`)
    const agentB = agent('B', `python3 -m http.server ${PB} --bind 127.0.0.1 & wait`)
    // the user's own server, nobody's child of an agent
    const user = spawn('python3', ['-m', 'http.server', String(PU), '--bind', '127.0.0.1'], { detached: true, stdio: 'ignore' })
    try {
      const alive = new Set(['A', 'B'])
      const sims = new Map<string, string[]>([['A', []]])
      const r = createReclaimer({
        ps: async () => psRows(),
        kill: (pid, sig) => {
          try {
            process.kill(pid, sig)
          } catch {
            // gone
          }
        },
        selfPid: process.pid,
        rootsOf: (c) => (alive.has(c) ? [c === 'A' ? agentA.pid! : agentB.pid!] : []),
        runningChats: () => [...alive],
        ownsSims: (c) => (sims.get(c) ?? []).length > 0,
        shutSims: async (c) => {
          const list = sims.get(c) ?? []
          for (const u of list) await new Promise((res) => execFile('xcrun', ['simctl', 'shutdown', u], () => res(null)))
          sims.set(c, [])
          return list.length
        },
        closed: () => false,
        done: (c) => c === 'A',
        generating: () => false,
        waitingOn: () => 0
      })
      await new Promise((res) => setTimeout(res, 800))
      await r.sample() // first look: its own plumbing
      writeFileSync(go('A'), '')
      writeFileSync(go('B'), '') // both agents now run their "tool calls"
      await new Promise((res) => setTimeout(res, 1500))
      // the agent boots a simulator (sim_boot / the shell) and keeps working
      sh('xcrun', ['simctl', 'boot', udid])
      sims.set('A', [udid])
      await new Promise((res) => setTimeout(res, 1500))
      await r.sample()
      log(`BEFORE  A server :${PA} up=${portUp(PA)}  B server :${PB} up=${portUp(PB)}  user server :${PU} up=${portUp(PU)}  simulator=${simState(udid)}`)
      log(`BEFORE  ps (agent A tree + others):\n${psRows().filter((p) => /http\.server|sleep 900|sh -c python3/.test(p.args)).map((p) => `  ${p.pid} ppid=${p.ppid} ${p.args}`).join('\n')}`)
      expect(portUp(PA) && portUp(PB) && portUp(PU)).toBe(true)
      expect(simState(udid)).toBe('Booted')

      // A finishes (Done): the next look frees what it left
      const done = await r.tick()
      log(`TICK    ${JSON.stringify(done.map((d) => ({ reason: d.reason, freed: d.freed })))}`)
      await new Promise((res) => setTimeout(res, 800))
      log(`AFTER   A server :${PA} up=${portUp(PA)}  B server :${PB} up=${portUp(PB)}  user server :${PU} up=${portUp(PU)}  simulator=${simState(udid)}`)
      log(`AFTER   ps:\n${psRows().filter((p) => /http\.server|sleep 900/.test(p.args)).map((p) => `  ${p.pid} ppid=${p.ppid} ${p.args}`).join('\n')}`)
      log(`FREED   ${JSON.stringify(r.freedOf('A'))}  (B: ${JSON.stringify(r.freedOf('B'))})`)

      expect(portUp(PA)).toBe(false) // A's server is gone
      expect(simState(udid)).toBe('Shutdown') // A's simulator is down
      expect(portUp(PB)).toBe(true) // the other agent's server runs on
      expect(portUp(PU)).toBe(true) // the user's too
      expect(r.freedOf('A')?.sims).toBe(1)
      expect(r.freedOf('A')?.procs).toBeGreaterThanOrEqual(2)
    } finally {
      for (const p of [agentA, agentB, user]) {
        try {
          process.kill(-p.pid!, 'SIGKILL')
        } catch {
          // gone
        }
      }
      sh('xcrun', ['simctl', 'delete', udid])
      log(`cleanup: throwaway simulator ${udid} deleted, test processes stopped`)
    }
  }, 180_000)
})
