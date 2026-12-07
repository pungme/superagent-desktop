import { describe, expect, it } from 'vitest'
import { createServer, request } from 'http'
import type { AddressInfo } from 'net'
import { spawn } from 'child_process'
import { callerAllowed, peerPid, pidOfClientPort } from './peer-pid'

describe('who is on the other end of a tool call', () => {
  const out = [
    'p100',
    'n127.0.0.1:8123->127.0.0.1:52000',
    'p4242',
    'n127.0.0.1:52000->127.0.0.1:8123',
    ''
  ].join('\n')

  it('is the process whose LOCAL end is the client port, never our own end', () => {
    expect(pidOfClientPort(out, 52000, 100)).toBe(4242)
    expect(pidOfClientPort(out, 52001, 100)).toBeNull()
    expect(pidOfClientPort('', 52000, 100)).toBeNull()
  })

  it('cannot be told when two processes share the socket (a forked child): refused', () => {
    expect(
      pidOfClientPort(out + 'p5000\nn127.0.0.1:52000->127.0.0.1:8123\n', 52000, 100)
    ).toBeNull()
  })

  it("only the chat's own agent process, exactly: not its shell, not a child, not unknown", () => {
    expect(callerAllowed(4242, [4242])).toBe(true)
    expect(callerAllowed(4243, [4242])).toBe(false)
    expect(callerAllowed(null, [4242])).toBe(false)
    expect(callerAllowed(4242, [])).toBe(false)
  })

  it.runIf(process.platform === 'darwin')(
    'names the real process behind a connection: this one, and a curl child',
    async () => {
      const seen: (number | null)[] = []
      const srv = createServer(async (req, res) => {
        seen.push(await peerPid(req.socket.remotePort ?? 0, -1))
        res.end('ok')
      })
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
      const port = (srv.address() as AddressInfo).port
      // A request from a separate process (an agent's shell running curl): its own pid,
      // which is not ours. Asked first, while this test's process holds no connection.
      const curl = spawn('/usr/bin/curl', [
        '-s',
        '-H',
        'Connection: close',
        `http://127.0.0.1:${port}/`
      ])
      const curlPid = curl.pid
      await new Promise((r) => curl.on('exit', r))
      await new Promise<void>((r) =>
        request({ port, host: '127.0.0.1', agent: false }, (res) =>
          res.resume().on('end', () => r())
        ).end()
      )
      srv.close()
      expect(seen[0]).toBe(curlPid)
      expect(seen[1]).toBe(process.pid)
    }
  )
})
