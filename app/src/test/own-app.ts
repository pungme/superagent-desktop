import { execFileSync } from 'child_process'

/**
 * A test speaks only to the app it started. An agent's shell carries the hook and tool addresses of the
 * person's RUNNING app, and `env: { ...process.env }` hands them on to the app under test and to its stand-in
 * agents: on 2026-12-30 a spec's made-up requests showed there as real cards. So playwright.config.ts takes
 * them out for every spec, and what posts to a hook asks here first.
 */
const HANDED_ON = ['COVE_HOOK_URL', 'COVE_MCP_URL', 'COVE_WORKSPACE_ID']
/** The running app's addresses ("127.0.0.1:64541"), so they are still refused once the rest is gone. */
const RUNNING = 'COVE_E2E_RUNNING_APP'

type Env = Record<string, string | undefined>

const hostOf = (url: string | undefined): string | null => {
  try {
    return url ? new URL(url).host || null : null
  } catch {
    return null
  }
}

/** Take the running app out of a test run's environment, and note which addresses are its. Twice does no harm. */
export function keepRunningAppOut(env: Env): void {
  const found = [...(env[RUNNING] ?? '').split(','), hostOf(env.COVE_HOOK_URL), hostOf(env.COVE_MCP_URL)]
  const known = [...new Set(found.filter(Boolean))].join(',')
  for (const k of HANDED_ON) delete env[k]
  if (known) env[RUNNING] = known
}

/** The process that listens on a port of this Mac; null when none, or more than one. */
export function listenerOf(port: string): number | null {
  try {
    const out = execFileSync('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' })
    const pids = [...new Set(out.split('\n').filter(Boolean).map(Number))]
    return pids.length === 1 ? pids[0] : null
  } catch {
    return null
  }
}

/** This hook address, if it is that of the app the test started (`appPid`). Anything else, or not sure: throws. */
export function ownHook(
  url: string | undefined,
  appPid: number | undefined,
  { env = process.env, listener = listenerOf }: { env?: Env; listener?: (port: string) => number | null } = {}
): string {
  const no = (why: string): never => {
    throw new Error(`Not the test app's own hook address: ${why}. Nothing was sent.`)
  }
  const host = hostOf(url)
  if (!url || !host) return no('there is none')
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return no('it is not on this Mac')
  if ((env[RUNNING] ?? '').split(',').includes(host) || host === hostOf(env.COVE_HOOK_URL)) return no('it is the running app’s')
  if (!appPid || listener(new URL(url).port) !== appPid) return no('another process answers there')
  return url
}

/**
 * The same for a stand-in agent, a script of its own (put it at its top, then `ownHook()`): the address its app
 * gave it, unless that is the running app's. It cannot know its app's process; the environment is clean already.
 */
export const OWN_HOOK_JS = `
function ownHook() {
  const url = process.env.COVE_HOOK_URL
  const host = url ? new URL(url).host : ''
  if (!host || (process.env.${RUNNING} || '').split(',').includes(host)) {
    console.error("Not the test app's own hook address. Nothing was sent.")
    process.exit(1)
  }
  return url
}
`
