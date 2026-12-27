import { describe, expect, it } from 'vitest'
import type { ProcRow } from './agent-processes'
import { BigWatch, bigToldAgent, bigToldConductor, parseTopMem, plainCommand } from './big-procs'

const S = 'Wed Dec 23 21:24:02 2026'
const JAVA = 'java -jar /Users/me/.cache/firebase/emulators/cloud-firestore-emulator-v1.22.0.jar --port 8591'
const row = (pid: number, ppid: number, args: string, rssMb = 50): ProcRow => ({
  pid, ppid, start: S, cpu: 0, rssKb: rssMb * 1024, cpuSec: 1, ageSec: 60, args
})
const SHELL = `/bin/zsh -c source /Users/me/.claude/shell-snapshots/s.sh 2>/dev/null || true && eval 'npm run test:rules' < /dev/null`
const rows = [row(5, 2, 'claude --resume x'), row(10, 5, SHELL), row(11, 10, 'npm run test:rules'), row(12, 11, JAVA, 6600), row(13, 5, 'xcodebuild test', 9000), row(99, 1, JAVA, 9000)]
const ownerOf = (p: { pid: number }): string | null => (p.pid >= 10 && p.pid < 99 ? 'chat' : null)

describe('a process of an agent that grew very large', () => {
  it('is told once with its real size and what started it, and again only when it doubled', () => {
    const w = new BigWatch()
    const at = (mb: number, live = rows, pressure = false) => w.update({ rows: live, realMb: new Map([[12, mb]]), ownerOf, pressure })
    const [p, ...rest] = at(11_264)
    expect(rest).toEqual([]) // not the compiler, not one no agent started
    expect(p).toMatchObject({ pid: 12, chatId: 'chat', name: 'Firestore emulator', mb: 11_264, startedBy: 'npm run test:rules' })
    expect(bigToldAgent(p)).toContain('Firestore emulator (pid 12) now holds 11.0 GB')
    expect(bigToldConductor('#12 Rules', p)).toContain('#12 Rules runs a Firestore emulator that holds 11.0 GB')
    expect(at(15_000)).toEqual([])
    // the shell is gone by now: what started it is still known
    expect(at(23_000, rows.slice(3))[0].startedBy).toBe('npm run test:rules')
  })
  it('sooner when the Mac is short of memory, never for an ordinary one', () => {
    const small = [row(12, 11, JAVA, 100)]
    const w = new BigWatch()
    expect(w.update({ rows: small, realMb: new Map([[12, 3000]]), ownerOf, pressure: false })).toEqual([])
    expect(w.update({ rows: small, realMb: new Map([[12, 3000]]), ownerOf, pressure: true })).toHaveLength(1)
    expect(new BigWatch().update({ rows: small, realMb: new Map(), ownerOf, pressure: true })).toEqual([])
  })
})

it('reads top and the typed command', () => {
  expect([...parseTopMem('PID    MEM\n418    1529M \n53881  11G+\n7  980K-\n0 512M\n')]).toEqual([[418, 1529], [53881, 11264], [7, 1], [0, 512]])
  expect(plainCommand(SHELL)).toBe('npm run test:rules')
  expect(plainCommand(`bash -lc make emulators`)).toBe('make emulators')
  expect(plainCommand('x'.repeat(300))).toHaveLength(120)
})
