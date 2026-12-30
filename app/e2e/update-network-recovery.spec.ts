import { test, expect, _electron as electron } from '@playwright/test'
import { buildSync } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// A separate, windowless Electron app. Only PIDs returned by THIS app's metrics are signalled.
test('updater recovers checks and verified downloads after its network service crashes', async () => {
  test.setTimeout(90_000)
  const dir = join(__dirname, '../.cache/update-network-test')
  mkdirSync(dir, { recursive: true })
  buildSync({
    entryPoints: [join(__dirname, '../src/main/update-executor.ts')],
    bundle: true,
    platform: 'node',
    external: ['electron', 'electron-updater/*'],
    outfile: join(dir, 'executor.cjs')
  })
  buildSync({
    entryPoints: [join(__dirname, '../src/main/recovering-fetch.ts')],
    bundle: true,
    platform: 'node',
    external: ['electron'],
    outfile: join(dir, 'fetch.cjs')
  })
  writeFileSync(
    join(dir, 'main.cjs'),
    `globalThis.testRequire=require; const {app}=require('electron'); app.setPath('userData', ${JSON.stringify(join(dir, 'data'))}); app.whenReady().then(()=>app.dock?.hide());`
  )
  const instance = await electron.launch({
    args: [join(dir, 'main.cjs'), '--use-mock-keychain', '--password-store=basic']
  })
  try {
    const result = await instance.evaluate(
      async ({ app, session, net }, executorPath) => {
        const require = (globalThis as any).testRequire
        const { RecoveringUpdateExecutor } = require(executorPath)
        const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor')
        const { CancellationToken } = require('builder-util-runtime')
        const { createServer } = require('node:http')
        const { createHash } = require('node:crypto')
        const { readFileSync } = require('node:fs')
        const bytes = Buffer.alloc(1024 * 1024, 97)
        const hash = createHash('sha512').update(bytes).digest('base64')
        let crashDuringDownload = false
        const crash = () => {
          const service = app
            .getAppMetrics()
            .find((m) => m.serviceName === 'network.mojom.NetworkService')
          if (!service) throw new Error('No network service owned by test app')
          process.kill(service.pid, 'SIGKILL')
        }
        const server = createServer((req, res) => {
          res.writeHead(200, { 'Content-Length': bytes.length })
          if (crashDuringDownload) {
            crashDuringDownload = false
            res.write(bytes.subarray(0, 100))
            setTimeout(() => {
              crash()
              res.destroy()
            }, 40)
          } else res.end(bytes)
        })
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
        const url = new URL(`http://127.0.0.1:${server.address().port}/update.zip`)
        const opts = {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port,
          path: url.pathname
        }
        const old = new ElectronHttpExecutor()
        const fixed = new RecoveringUpdateExecutor(() => {})
        try {
          await old.request(opts)
          await fixed.request(opts)
          await net.fetch(url.href) // Other main-process net.fetch callers use the default session.
          crash()
          await new Promise((r) => setTimeout(r, 500))
          const stale = await old.request(opts).then(() => 'unexpected success', String)
          await session.fromPartition('electron-updater', { cache: false }).closeAllConnections()
          const closed = await old.request(opts).then(() => 'unexpected success', String)
          const check = (await fixed.request(opts)).length
          const defaultFetch = await net.fetch(url.href).then((r) => r.status, String)
          const { recoveringFetch } = require(
            require('node:path').join(require('node:path').dirname(executorPath), 'fetch.cjs')
          )
          const recoveredFetch = await recoveringFetch(url.href).then((r) => r.status)
          crash()
          await new Promise((r) => setTimeout(r, 500))
          const dest = require('node:path').join(app.getPath('userData'), 'download.zip')
          await fixed.download(url, dest, {
            cancellationToken: new CancellationToken(),
            sha512: hash
          })
          const downloaded = readFileSync(dest).equals(bytes)
          crashDuringDownload = true
          await fixed.download(url, dest, {
            cancellationToken: new CancellationToken(),
            sha512: hash
          })
          const interruptedDownload = readFileSync(dest).equals(bytes)
          const badHash = await fixed
            .download(url, dest, { cancellationToken: new CancellationToken(), sha512: 'wrong' })
            .then(() => 'unexpected success', String)
          return {
            stale,
            closed,
            check,
            defaultFetch,
            recoveredFetch,
            downloaded,
            interruptedDownload,
            badHash
          }
        } finally {
          server.closeAllConnections()
          server.close()
        }
      },
      join(dir, 'executor.cjs')
    )
    console.log(JSON.stringify(result))
    // Electron 45 opens its connection again by itself after the crash; 39 stayed on ERR_FAILED,
    // which is what the recovering executor is for. If this fails again, the engine lost that.
    expect(result.stale).not.toContain('net::ERR_FAILED')
    expect(result.closed).not.toContain('net::ERR_FAILED')
    expect(result.check).toBe(1024 * 1024)
    expect(result.downloaded).toBe(true)
    expect(result.interruptedDownload).toBe(true)
    expect(result.badHash).toContain('checksum mismatch')
    expect(result.defaultFetch).toBe(200)
    expect(result.recoveredFetch).toBe(200)
  } finally {
    await instance.close()
  }
})
