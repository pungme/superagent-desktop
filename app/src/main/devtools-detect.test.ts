import { describe, expect, it } from 'vitest'
import { spawn } from 'child_process'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { devtoolsIn } from './external-browser'

/**
 * Saved logins refuse to fill while developer tools are open in the person's
 * browser (logins.ts). DEVTOOLS_REAL=1 runs it against the real Brave or Chrome
 * installed here, over the same private pipe Superagent uses, with a throwaway
 * profile and its window off screen.
 */
describe('developer tools open in the person’s browser', () => {
  it('are told from the target list', () => {
    expect(
      devtoolsIn([{ url: 'about:blank' }, { url: 'devtools://devtools/bundled/devtools_app.html' }])
    ).toBe(true)
    expect(devtoolsIn([{ url: 'chrome-devtools://devtools/x' }])).toBe(true)
    expect(devtoolsIn([{ url: 'https://example.com/devtools://' }, { url: 'about:blank' }])).toBe(
      false
    )
  })

  const BIN = [
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].find((b) => existsSync(b))
  it.runIf(process.env.DEVTOOLS_REAL === '1' && !!BIN)(
    'in the real browser: seen when open, not when closed',
    async () => {
      const seen = async (open: boolean): Promise<boolean> => {
        const profile = mkdtempSync(join(tmpdir(), 'dt-real-'))
        const p = spawn(
          BIN!,
          [
            '--remote-debugging-pipe',
            `--user-data-dir=${profile}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--window-position=-2400,-2400',
            '--window-size=400,300',
            ...(open ? ['--auto-open-devtools-for-tabs'] : []),
            'about:blank'
          ],
          { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
        )
        const out = p.stdio[3] as NodeJS.WritableStream
        const inp = p.stdio[4] as NodeJS.ReadableStream
        let buf = ''
        const answer = new Promise<{ targetInfos: { url: string }[] }>((resolve) =>
          inp.on('data', (d) => {
            buf += String(d)
            for (let i; (i = buf.indexOf('\0')) >= 0; buf = buf.slice(i + 1)) {
              const m = JSON.parse(buf.slice(0, i)) as {
                id?: number
                result?: { targetInfos: { url: string }[] }
              }
              if (m.id === 1 && m.result) resolve(m.result)
            }
          })
        )
        await new Promise((r) => setTimeout(r, 4000))
        out.write(
          JSON.stringify({ id: 1, method: 'Target.getTargets', params: { filter: [{}] } }) + '\0'
        )
        const r = await answer
        p.kill()
        await new Promise((res) => setTimeout(res, 500))
        rmSync(profile, { recursive: true, force: true })
        return devtoolsIn(r.targetInfos)
      }
      expect(await seen(true)).toBe(true)
      expect(await seen(false)).toBe(false)
    },
    40_000
  )
})
