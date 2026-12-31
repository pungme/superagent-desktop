import { execFile } from 'child_process'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { afterEach, describe, expect, it } from 'vitest'
import { OWN_HOOK_JS, keepRunningAppOut, listenerOf, ownHook } from './own-app'

const REAL = 'http://127.0.0.1:64541/hook/abc'
const OWN = 'http://127.0.0.1:50123/hook/def'
const listener = (port: string): number | null => (port === '50123' ? 700 : port === '64541' ? 1 : null)

let server: Server | undefined
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())).then(() => void (server = undefined)))
/** A stand-in "running app" of this test's own, and what reached it. */
async function standIn(): Promise<{ url: string; got: string[] }> {
  const got: string[] = []
  server = createServer((q, r) => {
    got.push(q.url ?? '')
    r.end()
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook/x`, got }
}

describe('a test speaks only to the app it started', () => {
  it('takes the running app out of the environment, and remembers its addresses', () => {
    const env: Record<string, string | undefined> = {
      COVE_HOOK_URL: REAL, COVE_MCP_URL: 'http://127.0.0.1:64540/mcp?k=1', COVE_WORKSPACE_ID: 'w', COVE_PERF_DATA: '/copy', PATH: '/bin'
    }
    keepRunningAppOut(env)
    const clean = { COVE_PERF_DATA: '/copy', PATH: '/bin', COVE_E2E_RUNNING_APP: '127.0.0.1:64541,127.0.0.1:64540' }
    expect(env).toEqual(clean)
    // Playwright reads its config again in each worker.
    keepRunningAppOut(env)
    expect(env).toEqual(clean)
    const outside = { PATH: '/bin' }
    keepRunningAppOut(outside)
    expect(outside).toEqual({ PATH: '/bin' })
  })

  it('lets the test app’s own address through', () => {
    expect(ownHook(OWN, 700, { env: { COVE_E2E_RUNNING_APP: '127.0.0.1:64541' }, listener })).toBe(OWN)
  })

  it('refuses the running app’s, whoever is said to listen there', () => {
    expect(() => ownHook(REAL, 1, { env: { COVE_E2E_RUNNING_APP: '127.0.0.1:64541' }, listener })).toThrow('running app')
    expect(() => ownHook(REAL, 1, { env: { COVE_HOOK_URL: REAL }, listener })).toThrow('running app')
  })

  it('refuses what is not surely its own', () => {
    // The mistake of 2026-12-30: an unknown address, held by another process.
    expect(() => ownHook(REAL, 700, { env: {}, listener })).toThrow('another process')
    expect(() => ownHook('http://127.0.0.1:50999/hook/x', 700, { env: {}, listener })).toThrow('another process')
    expect(() => ownHook(OWN, undefined, { env: {}, listener })).toThrow('another process')
    expect(() => ownHook('http://example.com:50123/hook', 700, { env: {}, listener })).toThrow('not on this Mac')
    for (const none of [undefined, '', 'undefined']) expect(() => ownHook(none, 700, { env: {}, listener })).toThrow('there is none')
  })

  it.skipIf(process.platform === 'win32')('asks the system who listens', async () => {
    const { url } = await standIn()
    const port = new URL(url).port
    expect(listenerOf(port)).toBe(process.pid)
    expect(ownHook(url, process.pid, { env: {} })).toBe(url)
    expect(() => ownHook(url, process.pid + 1, { env: {} })).toThrow('another process')
  })

  it('a stand-in agent sends nothing to the running app, and does to its own', async () => {
    const { url, got } = await standIn()
    const run = (env: Record<string, string>): Promise<number> =>
      new Promise((r) =>
        execFile(process.execPath, ['-e', `${OWN_HOOK_JS}\nfetch(ownHook() + '/PreToolUse', { method: 'POST' })`], { env: { PATH: process.env.PATH, ...env } }, (e) => r(e ? Number(e.code) : 0))
      )
    expect(await run({ COVE_HOOK_URL: url, COVE_E2E_RUNNING_APP: new URL(url).host })).toBe(1)
    expect(await run({})).toBe(1)
    expect(got).toEqual([])
    expect(await run({ COVE_HOOK_URL: url, COVE_E2E_RUNNING_APP: '127.0.0.1:1' })).toBe(0)
    expect(got).toEqual(['/hook/x/PreToolUse'])
  })
})
