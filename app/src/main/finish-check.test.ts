import { COMPACT_NOTE } from '../shared/tidy'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync, spawn } from 'child_process'
import { createServer, type Server } from 'http'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  answerBody,
  createFinishChecker,
  compactHookSettings,
  ensureFinishHook,
  findCheckScript,
  finishHookSettings,
  runCheck
} from './finish-check'

const dir = mkdtempSync(join(tmpdir(), 'finish-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the Stop hook script, run by sh as Claude Code runs it', () => {
  let server: Server
  let url = ''
  let reply = '0\n'
  let got = ''
  beforeAll(async () => {
    server = createServer((req, res) => {
      let b = ''
      req.on('data', (c) => (b += c))
      req.on('end', () => {
        got = `${req.url} ${b}`
        res.end(reply)
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const a = server.address()
    url = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/hook/s3cret`
  })
  afterAll(() => server.close())

  const run = (env: Record<string, string>, input = '{"session_id":"s1"}') =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const script = ensureFinishHook(dir)!
      const p = spawn('sh', [script], { env: { PATH: process.env.PATH ?? '', ...env } })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (err += d))
      p.on('close', (code) => resolve({ code, out, err }))
      // A hook with nothing to ask may be gone before it reads: that is its answer, not an error.
      p.stdin.on('error', () => undefined)
      p.stdin.end(input)
    })

  it('exits 2 with stderr when Superagent says so', async () => {
    reply = answerBody({
      code: 2,
      stderr: 'Superagent finish check, try 1 of 3: tests failed\nFAIL x',
      tries: 1
    })
    const r = await run({ COVE_HOOK_URL: url })
    expect(r.code).toBe(2)
    expect(r.err).toContain('try 1 of 3')
    expect(r.err).toContain('FAIL x')
    expect(r.out).toBe('')
    expect(got).toContain('/FinishCheck {"session_id":"s1"}')
  })
  it('exits 0 and prints the systemMessage when it is let stop', async () => {
    reply = answerBody({ code: 0, stdout: '{"systemMessage":"gave up"}', tries: 0 })
    const r = await run({ COVE_HOOK_URL: url })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out).systemMessage).toBe('gave up')
  })
  it('fails open: no Superagent, an app that is gone, or a garbled answer', async () => {
    expect((await run({})).code).toBe(0)
    expect((await run({ COVE_HOOK_URL: 'http://127.0.0.1:9/hook/x' })).code).toBe(0)
    reply = '<html>500</html>'
    const r = await run({ COVE_HOOK_URL: url })
    expect(r.code).toBe(0)
    expect(r.out).toBe('')
  })
  it('is a valid sh script and goes in --settings as a Stop hook with the 600 s limit', () => {
    const script = ensureFinishHook(dir)!
    expect(spawnSync('sh', ['-n', script]).status).toBe(0)
    expect(ensureFinishHook(dir, 'win32')).toBeNull()
    const s = finishHookSettings("/Users/me/Library/Application Support/Super'agent/x.sh") as {
      Stop: { hooks: { type: string; command: string; timeout: number }[] }[]
    }
    expect(s.Stop[0].hooks[0]).toEqual({
      type: 'command',
      command: "sh '/Users/me/Library/Application Support/Super'\\''agent/x.sh'",
      timeout: 600
    })
  })
})

describe("a Conductor's compaction note", () => {
  it('is printed by a PreCompact hook for every compaction, from a folder with a quote in its name too', () => {
    const odd = join(dir, "Super'agent data")
    mkdirSync(odd, { recursive: true })
    const s = compactHookSettings(odd) as { PreCompact: { matcher?: string; hooks: { command: string }[] }[] }
    expect(s.PreCompact[0].matcher).toBeUndefined()
    const r = spawnSync('sh', ['-c', s.PreCompact[0].hooks[0].command], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe(COMPACT_NOTE)
    // What only the conversation has is asked for by name.
    for (const w of [/person's own words, quoted exactly/, /open question/, /Every go the person gave/, /safety rule and limit/, /not saved with conductor_remember/])
      expect(COMPACT_NOTE).toMatch(w)
    // Never exit code 2: that would block the compaction.
    rmSync(join(odd, 'superagent-compact-note.txt'))
    expect(spawnSync('sh', ['-c', s.PreCompact[0].hooks[0].command]).status).toBe(1)
    expect(compactHookSettings(join(dir, 'not there'))).toEqual({})
    expect(compactHookSettings(odd, 'win32')).toEqual({})
  })
})

describe('runCheck', () => {
  it('passes, fails with output, and times out', async () => {
    const p = join(dir, 'proj')
    mkdirSync(join(p, 'scripts'), { recursive: true })
    expect(findCheckScript(p)).toBeNull()
    writeFileSync(join(p, 'scripts/check.sh'), 'echo running; echo "FAIL: adds" >&2; exit 1\n')
    expect(findCheckScript(p)).toBe('scripts/check.sh')
    const f = await runCheck(p, 'scripts/check.sh')
    expect(f).toMatchObject({ ok: false, timedOut: false })
    expect(f.output).toContain('FAIL: adds')
    writeFileSync(join(p, 'scripts/check.sh'), 'exit 0\n')
    expect((await runCheck(p, 'scripts/check.sh')).ok).toBe(true)
    writeFileSync(join(p, 'scripts/check.sh'), 'sleep 30\n')
    const t0 = Date.now()
    const t = await runCheck(p, 'scripts/check.sh', 300)
    expect(t).toMatchObject({ ok: false, timedOut: true })
    expect(Date.now() - t0).toBeLessThan(5000)
  })
})

describe('createFinishChecker', () => {
  const transcript = join(dir, 't.jsonl')
  const done = [
    JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: 'go' }] } }),
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Fixed.\n\nDONE' }] }
    })
  ].join('\n')
  const make = (o: { gated?: boolean; ok?: boolean; changed?: boolean } = {}) => {
    const notices: string[] = []
    const kv = new Map<string, string>()
    let runs = 0
    const root = join(dir, 'agent')
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'acc.test.ts'), 'a')
    const c = createFinishChecker({
      chatOf: (s) => (s === 's1' ? 'c1' : null),
      cwdOf: () => root,
      checkGated: () => o.gated ?? true,
      kv: { get: (k) => kv.get(k), set: (k, v) => void kv.set(k, v) },
      run: async (_cwd, script) => {
        runs++
        return { script, ok: o.ok ?? false, timedOut: false, output: 'FAIL' }
      },
      findScript: () => 'scripts/check.sh',
      tail: (p) => readFileSync(p, 'utf8'),
      notice: (_c, l) => notices.push(l)
    })
    return { c, notices, runs: () => runs, kv, root }
  }
  it('sends back 3 times, then lets go with a notice; a new prompt starts the count again', async () => {
    writeFileSync(transcript, done)
    const { c, notices } = make()
    const body = { session_id: 's1', transcript_path: transcript }
    const codes: number[] = []
    for (let k = 0; k < 4; k++) codes.push((await c.answer(body)).code)
    expect(codes).toEqual([2, 2, 2, 0])
    expect(notices).toHaveLength(4)
    expect(notices[0]).toBe('Finish check sent it back (try 1 of 3): scripts/check.sh failed.')
    expect(notices[3]).toMatch(/still failing after 3 tries/)
    c.newTurn('s1')
    expect((await c.answer(body)).code).toBe(2)
  })
  it('sends back an agent without the switch that changed a test it is judged by', async () => {
    writeFileSync(transcript, done)
    const m = make({ gated: false })
    const { setJudged } = await import('./judged-tests')
    setJudged({ get: (k) => m.kv.get(k), set: (k, v) => void m.kv.set(k, v) }, 'c1', m.root, [
      'acc.test.ts'
    ])
    expect((await m.c.answer({ session_id: 's1', transcript_path: transcript })).code).toBe(0)
    writeFileSync(join(m.root, 'acc.test.ts'), 'changed')
    const a = await m.c.answer({ session_id: 's1', transcript_path: transcript })
    expect(a.code).toBe(2)
    expect(a.stderr).toContain('acc.test.ts')
    expect(m.notices[0]).toMatch(/it changed tests it is judged by \(acc\.test\.ts\)/)
    expect(m.runs()).toBe(0)
  })
  it('runs no check for an agent without the switch, and none when it does not claim done', async () => {
    writeFileSync(transcript, done)
    const off = make({ gated: false })
    expect((await off.c.answer({ session_id: 's1', transcript_path: transcript })).code).toBe(0)
    expect(off.runs()).toBe(0)
    writeFileSync(transcript, done.replace('DONE', 'Want me to go on?'))
    const on = make()
    expect((await on.c.answer({ session_id: 's1', transcript_path: transcript })).code).toBe(0)
    expect(on.runs()).toBe(0)
    expect((await on.c.answer({ session_id: 'unknown', transcript_path: transcript })).code).toBe(0)
  })
})
