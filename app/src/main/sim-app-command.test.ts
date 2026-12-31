import { expect, it } from 'vitest'
import { appCleanupCommand } from './sim-app-command'

it('bounds a hung child and kills it', async () => {
  await expect(appCleanupCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], new AbortController().signal))
    .rejects.toMatchObject({ killed: true, signal: 'SIGKILL' })
})
it('does not launch a child after cancellation', async () => {
  const c = new AbortController()
  c.abort()
  await expect(appCleanupCommand('nonexistent-command', [], c.signal)).rejects.toThrow('device claimed')
})
it.skipIf(process.platform !== 'darwin')('converts real-shaped listapps plist without writing a file', async () => {
  const plist = '{ "example.app" = { ApplicationType = User; CFBundleIdentifier = "example.app"; }; }'
  const out = await appCleanupCommand('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], new AbortController().signal, plist)
  expect(JSON.parse(out)).toEqual({ 'example.app': { ApplicationType: 'User', CFBundleIdentifier: 'example.app' } })
})
