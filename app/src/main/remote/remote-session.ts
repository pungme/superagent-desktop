import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { AgentBackend, AgentImage, SessionHost } from '../agent-backend'
import {
  MARK_BEGIN,
  MARK_ENDED,
  MARK_NOTMUX,
  attachCommand,
  attachScript,
  runName,
  shellQuote,
  sshArgs,
  sshFailureLine,
  type RemoteEnv
} from '../../shared/remote-env'

/**
 * Runs an agent on a remote machine, in tmux, and shows it here (2026-12-17, "work keeps going when
 * the Mac sleeps"). The agent is the tmux session's, not ssh's: ssh only ATTACHES (see attachScript).
 * When the link drops or the Mac sleeps this reconnects, asks only for what it has not read yet
 * (a byte offset kept in the RunStore), and feeds the same SessionHost a local agent feeds, so the
 * transcript, cards, Conductor and phone need nothing new.
 *
 * Auth is the Mac's own ssh-agent / keys (BatchMode, never a prompt); nothing secret is stored.
 * Not carried over yet: this Mac's MCP tools and permission hooks (they listen on loopback here).
 */
export interface RunRecord {
  run: string
  /** Bytes of the remote's out.log already handed to the host. */
  offset: number
}
export interface RunStore {
  get(): RunRecord | null
  set(r: RunRecord): void
  clear(): void
}

export interface RemoteStartOptions {
  env: RemoteEnv
  chatId: string
  /** Folder on the remote; falls back to the environment's own. */
  cwd?: string
  resumeSessionId?: string | null
  model?: string
  permissionMode?: 'bypassPermissions' | 'acceptEdits' | 'plan'
  /** The ssh binary; a test passes a stand-in. */
  sshBin?: string
  store?: RunStore
  /** Pauses between reconnects; the last one repeats. */
  backoffMs?: number[]
  /** Stop trying (the agent keeps running there) after this long without a link. */
  giveUpAfterMs?: number
  /** Link went down (false) or came back (true), for a quiet line in the chat. */
  onLink?: (up: boolean) => void
}

export function remoteAgentArgs(o: Pick<RemoteStartOptions, 'resumeSessionId' | 'model' | 'permissionMode'>): string[] {
  const args = [
    '-p', '--output-format', 'stream-json', '--input-format', 'stream-json',
    '--include-partial-messages', '--verbose',
    '--permission-mode', o.permissionMode ?? 'bypassPermissions'
  ]
  if (o.model) args.push('--model', o.model)
  if (o.resumeSessionId) args.unshift('--resume', o.resumeSessionId)
  return args
}

const memoryStore = (): RunStore => {
  let r: RunRecord | null = null
  return { get: () => r, set: (x) => (r = x), clear: () => (r = null) }
}

export function startRemoteSession(opts: RemoteStartOptions, host: SessionHost): void {
  const store = opts.store ?? memoryStore()
  const ssh = opts.sshBin ?? 'ssh'
  const backoff = opts.backoffMs ?? [1000, 2000, 5000, 10_000, 30_000]
  const giveUpAfter = opts.giveUpAfterMs ?? 6 * 3600_000
  let rec = store.get() ?? { run: runName(opts.chatId, randomBytes(3).toString('hex')), offset: 0 }
  store.set(rec)

  let proc: ChildProcessWithoutNullStreams | null = null
  let finished = false // the host has been told the session is over
  let killed = false
  let everAttached = false
  let downSince = 0
  let attempt = 0
  let timer: NodeJS.Timeout | null = null
  const queue: string[] = []

  const finish = (code: number, reason?: string): void => {
    if (finished) return
    finished = true
    if (timer) clearTimeout(timer)
    host.exit(code, reason)
  }

  const write = (line: string): boolean => {
    if (killed || finished) return false
    if (proc && proc.stdin.writable) proc.stdin.write(line + '\n')
    else queue.push(line) // link is down: delivered on the next attach
    return true
  }
  const send = (payload: Record<string, unknown>): boolean => write(JSON.stringify(payload))

  const remoteCleanup = (): void => {
    const cmd = `bash -lc ${shellQuote(`tmux kill-session -t ${shellQuote(rec.run)} 2>/dev/null; rm -rf "$HOME/.superagent/runs/${rec.run}"`)}`
    try {
      const p = spawn(ssh, sshArgs(opts.env, cmd), { shell: false, stdio: 'ignore' })
      p.on('error', () => {})
      setTimeout(() => p.kill('SIGKILL'), 15_000).unref()
    } catch {
      // best effort: the run folder is small and tmux ends with the agent
    }
  }

  const backend: AgentBackend = {
    get pid() {
      return proc?.pid
    },
    get writable() {
      return !killed && !finished
    },
    send(text: string, images: AgentImage[]) {
      const content = [
        ...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } })),
        ...(text ? [{ type: 'text', text }] : [])
      ]
      return send({ type: 'user', message: { role: 'user', content } })
    },
    interrupt() {
      send({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
    },
    async hardInterrupt() {
      this.interrupt()
      await new Promise((r) => setTimeout(r, 700))
      if (finished) return true
      this.kill()
      return true
    },
    kill() {
      if (killed) return
      killed = true
      if (timer) clearTimeout(timer)
      proc?.kill('SIGTERM')
      remoteCleanup()
      store.clear()
      finish(143, undefined)
    }
  }

  const connect = (): void => {
    if (killed || finished) return
    const script = attachScript({
      run: rec.run,
      offset: rec.offset,
      cwd: opts.cwd ?? opts.env.cwd,
      command: opts.env.command || 'claude',
      agentArgs: remoteAgentArgs(opts)
    })
    const p = spawn(ssh, sshArgs(opts.env, attachCommand(script)), { shell: false }) as ChildProcessWithoutNullStreams
    proc = p
    p.stdin.on('error', () => {})
    let began = false
    let ended: number | null = null
    let said = ''
    let buffer = ''
    const decoder = new StringDecoder('utf8')

    const line = (raw: string): void => {
      if (!began) {
        if (raw === MARK_BEGIN) {
          began = true
          everAttached = true
          attempt = 0
          if (downSince) opts.onLink?.(true)
          downSince = 0
          while (queue.length && p.stdin.writable) p.stdin.write(queue.shift() + '\n')
        } else if (raw.startsWith('@@SA-')) said = raw
        return // login-shell noise before the marker
      }
      if (raw.startsWith(MARK_ENDED)) {
        ended = Number(raw.slice(MARK_ENDED.length).trim()) || 0
        return
      }
      rec = { run: rec.run, offset: rec.offset + Buffer.byteLength(raw, 'utf8') + 1 }
      store.set(rec)
      if (!raw.trim()) return
      try {
        host.event(JSON.parse(raw))
      } catch {
        // not an event
      }
    }

    p.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk)
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const l = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        line(l)
      }
    })
    let stderr = ''
    p.stderr.on('data', (c: Buffer) => {
      const t = c.toString('utf8')
      stderr += t
      host.stderr(t)
    })
    p.on('error', (err) => finish(1, `Could not start ssh: ${err.message}`))
    p.on('close', () => {
      if (proc === p) proc = null
      if (killed || finished) return
      if (ended !== null) {
        store.clear()
        return finish(ended)
      }
      if (said === MARK_NOTMUX) {
        store.clear()
        return finish(127, `tmux is not installed on ${opts.env.host}. Install it there (apt install tmux) so work keeps going when the link drops.`)
      }
      if (said === '@@SA-STARTFAIL') {
        store.clear()
        return finish(126, `Could not start the agent on ${opts.env.host}.`)
      }
      if (!everAttached) {
        // Never got in: a refused key or an unreachable host is the person's to fix, not ours to retry forever.
        store.clear()
        return finish(255, sshFailureLine(stderr, opts.env.host))
      }
      // We were attached and the link went: sleep, Wi-Fi, a reboot of the router. The agent is still there.
      if (!downSince) {
        downSince = Date.now()
        opts.onLink?.(false)
      }
      if (Date.now() - downSince > giveUpAfter)
        return finish(255, `Lost the link to ${opts.env.host}. The agent keeps running there and is picked up again next time.`)
      const wait = backoff[Math.min(attempt, backoff.length - 1)]
      attempt++
      timer = setTimeout(connect, wait)
      timer.unref()
    })
  }

  host.ready(backend)
  connect()
}
