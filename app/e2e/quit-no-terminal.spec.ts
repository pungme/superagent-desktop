import { test, expect } from '@playwright/test'
import { rig } from './_user-apps'

// 2.1.38-beta.7: with no terminal ever opened, the first quit closed the window and left the
// app running (quit-drain.ts). Built application, empty home, stand-in agents only.
test('the first quit ends the app when no terminal was opened', async () => {
  const r = rig()
  const { app } = await r.launch({})
  const proc = app.process()
  const ended = new Promise<number | null>((resolve) => proc.once('exit', resolve))
  try {
    await app.evaluate(({ app }) => void setImmediate(() => app.quit())).catch(() => {})
    const code = await Promise.race([
      ended,
      new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 15_000))
    ])
    expect(code).toBe(0)
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
  }
})
