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

// ---- Detached runs: the agent lives in tmux on the remote, ssh only attaches --------------------

/** Markers the attach script prints; everything before BEGIN is login-shell noise (motd, profile). */
export const MARK_BEGIN = '@@SA-BEGIN'
export const MARK_ENDED = '@@SA-ENDED'
export const MARK_NOTMUX = '@@SA-NOTMUX'

/** A run's name on the remote: one per agent process, so a finished run is never "reattached". */
export const runName = (chatId: string, runId: string): string =>
  `sa-${chatId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}-${runId}`

/**
 * The script ssh runs. One script both starts and attaches:
 *  - run folder ~/.superagent/runs/<run> holds `in` (a fifo claude reads, kept open read-write so a
 *    writer going away is never EOF), `out.log` (everything claude printed) and `exit` (its status);
 *  - missing folder: start claude inside `tmux new-session -d`, so it keeps running when ssh drops,
 *    the Mac sleeps or quits; present: just attach;
 *  - attach = copy our stdin into `in`, and `tail -c +<offset+1>` the log from where the Mac stopped
 *    reading, so nothing is lost or shown twice across a reconnect;
 *  - when `exit` appears, print @@SA-ENDED <code> and finish.
 * Detaching (ssh closing our stdin) stops only the cat and tail, never the agent.
 */
export function attachScript(o: {
  run: string
  offset: number
  cwd?: string
  command: string
  agentArgs: string[]
}): string {
  const dir = o.cwd
    ? o.cwd === '~'
      ? 'cd ~'
      : o.cwd.startsWith('~/')
        ? `cd ~/${shellQuote(o.cwd.slice(2))}`
        : `cd ${shellQuote(o.cwd)}`
    : 'cd ~'
  const agent = [o.command, ...o.agentArgs.map(shellQuote)].join(' ')
  // What tmux runs: a small script of its own, so the exit status is recorded for the attach side.
  const runSh = [
    'D=$(dirname "$0")',
    `${dir} && exec 3<>"$D/in" && ${agent} <&3 >>"$D/out.log" 2>>"$D/err.log"`,
    'echo $? > "$D/exit"'
  ].join('\n')
  return [
    `D="$HOME/.superagent/runs/${o.run}"`,
    `command -v tmux >/dev/null 2>&1 || { echo ${MARK_NOTMUX}; exit 127; }`,
    `if [ ! -d "$D" ]; then`,
    `  mkdir -p "$D" && mkfifo "$D/in" && : > "$D/out.log" && : > "$D/err.log"`,
    `  cat > "$D/run.sh" <<'SA_EOS'`,
    runSh,
    `SA_EOS`,
    `  tmux new-session -d -s ${shellQuote(o.run)} "sh \\"$D/run.sh\\"" || { echo "@@SA-STARTFAIL"; exit 126; }`,
    `fi`,
    `exec 2>/dev/null`,
    `echo ${MARK_BEGIN}`,
    `exec 4<&0`,
    `cat <&4 >> "$D/in" & C=$!`,
    `tail -c +${Math.max(0, Math.floor(o.offset)) + 1} -F "$D/out.log" 2>/dev/null & T=$!`,
    `( while [ ! -e "$D/exit" ] && kill -0 $C 2>/dev/null; do sleep 1; done; [ -e "$D/exit" ] && sleep 1; kill $T 2>/dev/null ) & W=$!`,
    `wait $T`,
    `kill $C $W 2>/dev/null`,
    `if [ -e "$D/exit" ]; then echo "${MARK_ENDED} $(cat "$D/exit")"; fi`
  ].join('\n')
}

/** The ssh remote command for the attach script (a login shell, for the same PATH as a terminal). */
export const attachCommand = (script: string): string => `bash -lc ${shellQuote(script)}`

/** One round trip to see whether a host is usable: ssh works, tmux and the agent are installed. */
export const probeScript = (command = 'claude'): string =>
  `bash -lc ${shellQuote(
    `echo SA-OK; command -v tmux >/dev/null 2>&1 && echo SA-TMUX; command -v ${command} >/dev/null 2>&1 && echo SA-AGENT; true`
  )}`

export interface ProbeResult {
  ok: boolean
  tmux: boolean
  agent: boolean
  /** A sentence for the person: what works, or what to fix. */
  line: string
}

export function parseProbe(stdout: string, stderr: string, code: number | null, env: RemoteEnv): ProbeResult {
  if (code !== 0 || !stdout.includes('SA-OK'))
    return { ok: false, tmux: false, agent: false, line: sshFailureLine(stderr, env.host) }
  const tmux = stdout.includes('SA-TMUX')
  const agent = stdout.includes('SA-AGENT')
  const missing = [
    ...(tmux ? [] : ['tmux (so work keeps going when the link drops)']),
    ...(agent ? [] : [`${env.command || 'claude'} (installed and signed in on that machine)`])
  ]
  return {
    ok: tmux && agent,
    tmux,
    agent,
    line: missing.length ? `Connected, but ${env.host} still needs ${missing.join(' and ')}.` : `Connected. tmux and ${env.command || 'claude'} are ready.`
  }
}
