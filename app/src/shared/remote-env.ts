/**
 * Remote environments (2026-12-17, "connect a cloud environment to let the agent run there").
 *
 * An environment is a machine reached over SSH where an agent CLI runs instead of on this Mac, so
 * work keeps going when the Mac sleeps. Pure rules only (no Electron, no process): what a host may
 * look like, the ssh command line, the remote command. Design: .superagent/cloud-env/DESIGN.md.
 *
 * Secrets: nothing here holds a password or a key. ssh runs with BatchMode=yes, so it can only
 * authenticate through the Mac's ssh-agent / ~/.ssh keys and never prompts.
 */

export interface RemoteEnv {
  id: string
  /** The name shown to the person ("Hetzner box"). */
  name: string
  /** `host`, `user@host` or an alias from ~/.ssh/config. */
  host: string
  port?: number
  /** The folder on the remote machine the agent works in. */
  cwd?: string
  /** The agent binary on the remote (default `claude`). */
  command?: string
}

const HOST_RE = /^(?:[A-Za-z0-9._-]{1,64}@)?[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/
const COMMAND_RE = /^[A-Za-z0-9._/-]{1,128}$/

export type RemoteEnvCheck = { ok: true; env: RemoteEnv } | { ok: false; why: string }

/** Validates what the person typed. A leading "-" would be read by ssh as an option. */
export function checkRemoteEnv(input: Partial<RemoteEnv> & { host?: string }): RemoteEnvCheck {
  const host = (input.host ?? '').trim()
  if (!host) return { ok: false, why: 'Enter the SSH host, like user@203.0.113.7 or an alias from ~/.ssh/config.' }
  if (host.startsWith('-') || !HOST_RE.test(host))
    return { ok: false, why: `"${host}" is not a host name ssh can use.` }
  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535))
    return { ok: false, why: 'The port must be a number from 1 to 65535.' }
  const cwd = input.cwd?.trim()
  if (cwd && !(cwd.startsWith('/') || cwd === '~' || cwd.startsWith('~/')))
    return { ok: false, why: 'The remote folder must be an absolute path (or start with ~/).' }
  if (cwd && cwd.includes('\0')) return { ok: false, why: 'The remote folder is not valid.' }
  const command = input.command?.trim() || 'claude'
  if (!COMMAND_RE.test(command) || command.startsWith('-'))
    return { ok: false, why: `"${command}" is not a command name.` }
  return {
    ok: true,
    env: {
      id: input.id || `env-${host.replace(/[^A-Za-z0-9]/g, '-')}`,
      name: input.name?.trim() || host,
      host,
      ...(input.port ? { port: input.port } : {}),
      ...(cwd ? { cwd } : {}),
      command
    }
  }
}

/** POSIX single-quote, so the remote shell sees every argument exactly as given. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * The command the remote shell runs: a login shell (so PATH has nvm / ~/.local/bin, as on this Mac),
 * `cd` into the folder (~ stays expandable), then the agent, replacing the shell so a kill reaches it.
 */
export function remoteCommand(env: RemoteEnv, agentArgs: string[], cwd = env.cwd): string {
  const dir = cwd
    ? cwd === '~'
      ? 'cd ~'
      : cwd.startsWith('~/')
        ? `cd ~/${shellQuote(cwd.slice(2))}`
        : `cd ${shellQuote(cwd)}`
    : 'true'
  const agent = [env.command || 'claude', ...agentArgs].map((a, i) => (i === 0 ? a : shellQuote(a))).join(' ')
  return `bash -lc ${shellQuote(`${dir} && exec ${agent}`)}`
}

/** The ssh argument list. BatchMode: never prompt, so a missing key fails fast instead of hanging. */
export function sshArgs(env: RemoteEnv, remote: string, extra: string[] = []): string[] {
  return [
    '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    ...(env.port ? ['-p', String(env.port)] : []),
    ...extra,
    '--',
    env.host,
    remote
  ]
}

/** One line a person can read for an ssh failure (exit 255 is ssh's own, not the agent's). */
export function sshFailureLine(stderr: string, host: string): string {
  const s = stderr.toLowerCase()
  if (s.includes('permission denied'))
    return `${host} refused the Mac's keys. Add the Mac's key to the server (ssh-add, then ssh-copy-id), or check the user name.`
  if (s.includes('host key verification failed') || s.includes('remote host identification has changed'))
    return `${host}'s host key is not trusted yet. Run "ssh ${host}" once in a terminal and check the fingerprint, then try again.`
  if (s.includes('could not resolve') || s.includes('name or service not known'))
    return `Could not find ${host}. Check the address.`
  if (s.includes('timed out') || s.includes('connection refused') || s.includes('no route'))
    return `Could not reach ${host}. Is the server on and the port open?`
  return `Could not connect to ${host} over SSH.`
}
