import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { AgentBackend, AgentImage, SessionHost } from '../agent-backend'
import { remoteCommand, sshArgs, sshFailureLine, type RemoteEnv } from '../../shared/remote-env'

/**
 * Runs a Claude Code session on a remote machine over SSH and streams its stream-json back through
 * the same SessionHost a local session uses, so the transcript, cards and phone need nothing new.
 *
 * Auth is the Mac's own ssh-agent / keys (BatchMode, never a prompt). Nothing is stored here.
 * What is NOT carried over yet: the local MCP tools and permission hooks (they listen on this Mac's
 * loopback; DESIGN.md "Next" says to reverse-forward them with -R).
 */
export interface RemoteStartOptions {
  env: RemoteEnv
  /** Folder on the remote; falls back to the environment's own. */
  cwd?: string
  resumeSessionId?: string | null
  model?: string
  permissionMode?: 'bypassPermissions' | 'acceptEdits' | 'plan'
  /** The ssh binary; a test passes a stand-in. */
  sshBin?: string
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

export function startRemoteSession(opts: RemoteStartOptions, host: SessionHost): void {
  const args = sshArgs(opts.env, remoteCommand(opts.env, remoteAgentArgs(opts), opts.cwd))
  const proc = spawn(opts.sshBin ?? 'ssh', args, { shell: false }) as ChildProcessWithoutNullStreams
  proc.stdin.on('error', () => {})
  host.ready(backend(proc))

  let buffer = ''
  const decoder = new StringDecoder('utf8')
  proc.stdout.on('data', (chunk: Buffer) => {
    buffer += decoder.write(chunk)
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      try {
        host.event(JSON.parse(line))
      } catch {
        // A banner or motd line from the remote shell: not an event.
      }
    }
  })
  let stderr = ''
  proc.stderr.on('data', (c: Buffer) => {
    const t = c.toString('utf8')
    stderr += t
    host.stderr(t)
  })
  proc.on('error', (err) => host.exit(1, `Could not start ssh: ${err.message}`))
  proc.on('close', (code) => {
    // 255 is ssh's own failure (no route, key refused, link dropped), not the agent's exit.
    if (code === 255) host.exit(255, sshFailureLine(stderr, opts.env.host))
    else host.exit(code ?? 0)
  })
}

function backend(proc: ChildProcessWithoutNullStreams): AgentBackend {
  const write = (payload: Record<string, unknown>): boolean => {
    if (!proc.stdin.writable) return false
    proc.stdin.write(JSON.stringify(payload) + '\n')
    return true
  }
  const gone = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (proc.exitCode !== null || proc.signalCode !== null) return true
      await new Promise((r) => setTimeout(r, 40))
    }
    return false
  }
  return {
    get pid() {
      return proc.pid
    },
    get writable() {
      return proc.stdin.writable
    },
    send(text: string, images: AgentImage[]) {
      const content = [
        ...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } })),
        ...(text ? [{ type: 'text', text }] : [])
      ]
      return write({ type: 'user', message: { role: 'user', content } })
    },
    interrupt() {
      write({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })
    },
    async hardInterrupt() {
      this.interrupt()
      if (await gone(700)) return true
      // Closing ssh's stdin and killing the local ssh drops the channel; sshd then HUPs the remote agent.
      proc.kill('SIGTERM')
      if (await gone(1200)) return true
      proc.kill('SIGKILL')
      return true
    },
    kill() {
      proc.kill('SIGTERM')
    }
  }
}
