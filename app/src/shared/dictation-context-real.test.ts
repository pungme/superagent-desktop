import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import {
  acceptRewrite,
  classifyContext,
  rewriteInstructions,
  rewritePrompt,
  type FocusContext
} from './dictation-context'

/**
 * Opt-in, with Apple's real on-device model: FM_BIN=<native/fm> DICT_OUT=<file> npx vitest run
 * src/shared/dictation-context-real.test.ts. The same spoken words, five places.
 */
const FM = process.env.FM_BIN
const SAID =
  'um hi anna so I wanted to say the invoice is attached and uh we can talk on thursday no friday if that works'

const PLACES: [string, FocusContext][] = [
  [
    'Mail',
    {
      bundleId: 'com.apple.mail',
      appName: 'Mail',
      windowTitle: 'New Message',
      role: 'AXTextArea',
      editable: true
    }
  ],
  [
    'Messages',
    { bundleId: 'com.apple.MobileSMS', appName: 'Messages', role: 'AXTextArea', editable: true }
  ],
  [
    'Gmail in Chrome',
    {
      bundleId: 'com.google.Chrome',
      appName: 'Google Chrome',
      url: 'https://mail.google.com/mail/u/0/',
      role: 'AXTextArea',
      editable: true
    }
  ],
  [
    'Xcode',
    { bundleId: 'com.apple.dt.Xcode', appName: 'Xcode', role: 'AXTextArea', editable: true }
  ],
  [
    'Terminal',
    { bundleId: 'com.apple.Terminal', appName: 'Terminal', role: 'AXTextArea', editable: true }
  ]
]

function ask(bin: string, prompt: string, instructions: string): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    let buf = ''
    const t = setTimeout(() => (p.kill(), resolve(null)), 20000)
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      for (const line of buf.split('\n')) {
        try {
          const ev = JSON.parse(line) as { t: string; text?: string }
          if (ev.t === 'ready') {
            p.stdin.write(
              JSON.stringify({
                t: 'ask',
                id: 1,
                prompt,
                instructions,
                model: 'on-device',
                maxTokens: 400,
                temperature: 0.2
              }) + '\n'
            )
            buf = ''
          } else if (ev.t === 'done' || ev.t === 'error') {
            clearTimeout(t)
            p.kill()
            resolve(ev.t === 'done' ? (ev.text ?? '') : null)
          }
        } catch {
          /* partial line */
        }
      }
    })
  })
}

describe.skipIf(!FM || !existsSync(FM))('real on-device model, same words in five places', () => {
  it('shapes each for its place', async () => {
    const rows: string[] = [`SAID: ${SAID}`, '']
    for (const [name, ctx] of PLACES) {
      const kind = classifyContext(ctx)
      const t0 = Date.now()
      const raw = await ask(FM!, rewritePrompt(SAID), rewriteInstructions(kind, ctx))
      const out = acceptRewrite(SAID, raw, kind)
      rows.push(
        `## ${name} (${kind}, ${Date.now() - t0} ms, ${raw === null ? 'RULE FALLBACK' : 'model'})`,
        out,
        ''
      )
      expect(out.length).toBeGreaterThan(0)
      expect(out.toLowerCase()).not.toMatch(/\bum\b|\buh\b/)
    }
    if (process.env.DICT_OUT) writeFileSync(process.env.DICT_OUT, rows.join('\n'))
    console.log(rows.join('\n'))
  }, 120000)
})
