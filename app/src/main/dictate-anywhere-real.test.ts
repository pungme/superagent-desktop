import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDictateAnywhere, type DictateOutcome, type FocusRead } from './dictate-anywhere-core'

/**
 * Opt-in, on a real Mac, everything after the microphone: the app in front is read by the real
 * helper (native/focusctx ctx), the words are shaped by Apple's on-device model (native/fm) or the
 * rules, and typed by the real helper (focusctx insert --pid) into whatever text field has the
 * focus. Put the caret in a text field first (an empty TextEdit document), then:
 *
 *   DICT_REAL=1 [FM_BIN=native/fm] [DICT_SAID="…"] [DICT_REAL_OUT=<file>] \
 *     npx vitest run src/main/dictate-anywhere-real.test.ts
 *
 * The transcript stands in for the speech engine (no microphone in a test). The helper needs
 * Accessibility for the process that runs it.
 */
const HELPER = join(__dirname, '../../native/focusctx')
const FM = process.env.FM_BIN
const SAID =
  process.env.DICT_SAID ??
  'um so the invoice for december is attached and uh we can go over it on thursday no friday'

function helper(args: string[], stdin = ''): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const p = spawn(HELPER, args, { stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
    p.on('close', () => {
      try {
        resolve(JSON.parse(out.trim().split('\n').pop() ?? '') as Record<string, unknown>)
      } catch {
        resolve(null)
      }
    })
    p.stdin.end(stdin)
  })
}

function fmAsk(bin: string, prompt: string, instructions: string): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    let buf = ''
    const t = setTimeout(() => (p.kill(), resolve(null)), 15000)
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      for (const line of buf.split('\n')) {
        try {
          const ev = JSON.parse(line) as { t: string; text?: string }
          if (ev.t === 'ready') {
            p.stdin.write(
              JSON.stringify({ t: 'ask', id: 1, prompt, instructions, model: 'on-device', maxTokens: 500, temperature: 0.2 }) + '\n'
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

describe.skipIf(process.env.DICT_REAL !== '1' || !existsSync(HELPER))('dictate anywhere, real Mac', () => {
  it('reads the place, shapes the words and types them into the focused field', async () => {
    const said: string[] = []
    let outcome: DictateOutcome | null = null
    let where: FocusRead | null = null
    const engine = createDictateAnywhere(
      {
        readContext: async () => (where = (await helper(['ctx'])) as unknown as FocusRead),
        requestAccessibility: async () => undefined,
        micOk: async () => true,
        startListening: async () => true,
        stopListening: async () => SAID,
        rewrite: async (prompt, instructions) =>
          FM && existsSync(FM) ? fmAsk(FM, prompt, instructions) : null,
        insert: async (text, pid) => {
          const r = await helper(['insert', ...(pid ? ['--pid', String(pid)] : [])], text)
          return { ok: r?.ok === true, why: typeof r?.why === 'string' ? r.why : undefined }
        },
        say: (l) => said.push(l),
        cue: () => undefined,
        denied: () => []
      },
      (o) => (outcome = o)
    )
    await engine.press()
    expect(said, said.join(' / ')).toEqual([])
    expect(engine.state()).toBe('listening')
    await engine.press()
    const report = { where, outcome, said }
    console.log('DICTREAL', JSON.stringify(report, null, 1))
    if (process.env.DICT_REAL_OUT) writeFileSync(process.env.DICT_REAL_OUT, JSON.stringify(report, null, 2))
    expect(said).toEqual([])
    expect(outcome!.inserted).toBe(true)
  }, 60_000)
})
