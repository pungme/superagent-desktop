import { describe, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { writeFileSync } from 'fs'

/**
 * Opt-in (COMPUTER_BENCH=1, COMPUTER_BENCH_OUT=<file>): how long the computer tools' own waits take
 * for a few real tasks, with the REAL tool handlers and real timers, and the Mac stood in for by
 * fixed latencies (capture 280 ms as measured in T1, a helper run 25 ms and an AX read 60 ms as
 * stated assumptions, the same before and after). It measures the tools' pauses, not the model.
 * Run it on two revisions to compare; the mock reads pauseAfter when the revision has it, else 450.
 */
const ON = process.env.COMPUTER_BENCH === '1'
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const MAC = { capture: 280, helper: 25, ax: 60, frontAfter: 120 }
const sim = vi.hoisted(() => ({ openedAt: 0, target: '' }))

vi.mock('./computer-use', async () => {
  let pause: ((k: string, q: boolean) => number) | null = null
  try {
    const t = (await import('./computer-timing')) as { pauseAfter?: (k: string, q: boolean) => number }
    pause = t.pauseAfter ?? null
  } catch {
    pause = null
  }
  return {
    computerUseEnabled: () => true,
    notReady: () => null,
    permissionsMissing: () => [],
    hasConsent: () => true,
    grantConsent: () => undefined,
    touchConsent: () => undefined,
    act: async () => sleep(MAC.helper),
    settle: (ms = 450) => sleep(ms),
    settleAfterAction: async (_o: string, kind?: string, quiet?: boolean) => {
      await sleep(pause ? pause(kind ?? 'click', !!quiet) : 450)
      return { changed: true }
    },
    armSettle: async () => undefined,
    readUi: async () => {
      await sleep(MAC.ax)
      return { app: 'TextEdit', window: 'Untitled', lines: ['button "Save" at 1,1'] }
    },
    appNamed: async (n: string) => ({ id: `com.apple.${n}`, name: n }),
    offLimitsFor: () => null,
    appApproved: () => true,
    appsToAsk: async () => [],
    approveApp: () => undefined,
    pressControl: async () => sleep(MAC.helper),
    fillControl: async () => sleep(MAC.helper),
    pickMenu: async () => sleep(MAC.helper),
    riskAt: async () => null,
    frontApp: async () => {
      await sleep(30)
      return Date.now() - sim.openedAt >= MAC.frontAfter ? { id: sim.target, name: 'x' } : null
    },
    stepByStep: () => false,
    controlAt: async () => ({ role: 'AXButton', label: '' }),
    takeScreenshot: async () => {
      await sleep(MAC.capture)
      return {
        shot: { width: 1440, height: 900, area: { x: 0, y: 0, width: 1440, height: 900 } },
        jpeg: Buffer.from('j'),
        hidden: [],
        displays: [{ index: 0, width: 1440, height: 900, current: true }]
      }
    }
  }
})
vi.mock('./sign-in-seal', () => ({ anySealed: () => false }))
vi.mock('./computer-log', () => ({ noteComputer: () => undefined, noteTiming: () => undefined }))
vi.mock('./hooks', () => ({ hooksIntact: () => true, requestApproval: async () => true }))
vi.mock('node:child_process', async (orig) => {
  const real = (await orig()) as typeof import('node:child_process')
  return {
    ...real,
    execFile: ((file: string, args: string[], _o: unknown, cb: (e: null, o: string, s: string) => void) => {
      if (file === '/usr/bin/open') {
        sim.openedAt = Date.now()
        sim.target = String(args[args.length - 1])
      }
      setTimeout(() => cb(null, '', ''), 15)
    }) as unknown as typeof real.execFile
  }
})

const { registerComputerTools } = await import('./computer-tools')
const call = (c: Client, name: string, args: Record<string, unknown> = {}) =>
  c.callTool({ name, arguments: args })
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)]

const TASKS: { name: string; run: (c: Client) => Promise<unknown> }[] = [
  {
    name: 'TextEdit: open, new doc, type a sentence, save, name it, Return (one batch)',
    run: (c) =>
      call(c, 'computer_do', {
        steps: [
          { do: 'open_app', name: 'TextEdit' },
          { do: 'key', keys: 'cmd+n' },
          { do: 'type', text: 'The quick brown fox.' },
          { do: 'key', keys: 'cmd+s' },
          { do: 'type', text: 'fox' },
          { do: 'key', keys: 'return' }
        ]
      })
  },
  {
    name: 'Calculator: open and type 12+34= (one batch)',
    run: (c) =>
      call(c, 'computer_do', {
        steps: [
          { do: 'open_app', name: 'Calculator' },
          { do: 'type', text: '12+34' },
          { do: 'key', keys: 'return' }
        ]
      })
  },
  { name: 'one computer_type, picture back', run: (c) => call(c, 'computer_type', { text: 'hello' }) },
  { name: 'one computer_press, text back', run: (c) => call(c, 'computer_press', { index: 3, name: 'Save' }) }
]

describe.skipIf(!ON)('computer tools bench', () => {
  it('measures the tools', async () => {
    const server = new McpServer({ name: 'bench', version: '1' })
    registerComputerTools(server, { workspaceId: 'w', sessionId: 'c' })
    const client = new Client({ name: 'b', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    await client.connect(b)
    const out: { task: string; medianMs: number; runs: number[] }[] = []
    for (const t of TASKS) {
      const runs: number[] = []
      for (let i = 0; i < 9; i++) {
        const s = Date.now()
        await t.run(client)
        runs.push(Date.now() - s)
      }
      out.push({ task: t.name, medianMs: median(runs), runs })
    }
    writeFileSync(process.env.COMPUTER_BENCH_OUT ?? '/dev/null', JSON.stringify(out, null, 1))
    console.log(out.map((o) => `${o.medianMs} ms  ${o.task}`).join('\n'))
  }, 120_000)
})
