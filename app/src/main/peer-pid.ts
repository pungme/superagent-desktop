import { execFile } from 'child_process'

/**
 * Which process is on the other end of a connection to our tool server.
 *
 * The address with its token reaches every agent in a config file an agent's
 * shell can read, so a token proves only that someone read it. For saved logins
 * (logins.ts) that is not enough: a shell in project A could call sign_in with
 * project B's address and use B's "Always". The process that opened the socket
 * cannot be faked: sign_in answers only the agent process Superagent itself
 * started for that chat (agent.ts `agentPidsOf`), never its shell, a curl, or
 * another project's agent.
 */

/**
 * `lsof -F pn` output → the pid whose socket has `clientPort` as its LOCAL end
 * (`127.0.0.1:<clientPort>->…`). Our own end of the same connection (remote =
 * clientPort) is skipped. Null when nobody, or more than one process, holds it.
 */
export function pidOfClientPort(
  lsofOut: string,
  clientPort: number,
  selfPid: number
): number | null {
  const found = new Set<number>()
  let pid = 0
  for (const line of lsofOut.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n')) {
      const [local] = line.slice(1).split('->')
      const port = Number(local.slice(local.lastIndexOf(':') + 1))
      if (port === clientPort && pid > 1 && pid !== selfPid) found.add(pid)
    }
  }
  return found.size === 1 ? [...found][0] : null
}

/** The pid behind a loopback client port, or null when it cannot be told. */
export function peerPid(clientPort: number, selfPid = process.pid): Promise<number | null> {
  if (!Number.isInteger(clientPort) || clientPort <= 0) return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      ['-nP', `-iTCP@127.0.0.1:${clientPort}`, '-sTCP:ESTABLISHED', '-Fpn'],
      { timeout: 5000 },
      (_err, stdout) => resolve(pidOfClientPort(String(stdout ?? ''), clientPort, selfPid))
    )
  })
}

/** Whether `pid` is one of the processes allowed to call (exactly, not a child). */
export function callerAllowed(pid: number | null, allowed: number[]): boolean {
  return pid !== null && allowed.includes(pid)
}
