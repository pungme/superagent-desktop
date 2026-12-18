import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
  QUICK_INSTRUCTIONS,
  TITLE_INSTRUCTIONS,
  cleanAppleTitle,
  parseQuick
} from '../shared/apple-model'

/**
 * The real helper (native/fm) against the real model. CI runs the unit tests before the native
 * build, and many Macs have no Apple Intelligence: both skip.
 */
const bin = join(__dirname, '../../native/fm')
const built = existsSync(bin) && process.platform === 'darwin' && process.arch === 'arm64'

function talk(
  lines: object[],
  until: (ev: Record<string, unknown>) => boolean
): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] })
    const got: Record<string, unknown>[] = []
    let buf = ''
    const t = setTimeout(() => {
      p.kill()
      reject(new Error('helper too slow: ' + JSON.stringify(got)))
    }, 25_000)
    p.stdout.on('data', (c: Buffer) => {
      buf += c.toString()
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const ev = JSON.parse(buf.slice(0, i)) as Record<string, unknown>
        buf = buf.slice(i + 1)
        got.push(ev)
        if (until(ev)) {
          clearTimeout(t)
          p.stdin.end()
          resolve(got)
        }
      }
    })
    for (const l of lines) p.stdin.write(JSON.stringify(l) + '\n')
  })
}

describe.skipIf(!built)('native/fm', () => {
  it('answers status, then a title and a quick reply on-device, and falls back from PCC', async () => {
    const [ready, status] = await talk([{ t: 'status' }], (e) => e.t === 'status')
    expect(ready.t).toBe('ready')
    const gated = await talk([{ t: 'status', pcc: true }], (e) => e.t === 'status')
    expect(gated.at(-1)?.pcc).toBe('notEntitled')
    if (status.onDevice !== 'available') return // no Apple Intelligence on this Mac
    const evs = await talk(
      [
        {
          t: 'ask',
          id: 1,
          instructions: TITLE_INSTRUCTIONS,
          prompt:
            'Summarize what this conversation is about as a title of at most 6 words.\n\nUser: the login page crashes on Safari when I press Sign in',
          maxTokens: 30
        },
        {
          t: 'ask',
          id: 2,
          instructions: QUICK_INSTRUCTIONS,
          prompt: 'Fix the failing tests in this repo',
          maxTokens: 60
        },
        { t: 'ask', id: 3, model: 'pcc', prompt: 'Say hi', maxTokens: 20, stream: true }
      ],
      (() => {
        const ended = new Set<unknown>()
        return (e: Record<string, unknown>) => {
          if (e.t === 'done' || e.t === 'error') ended.add(e.id)
          return ended.size === 3
        }
      })()
    )
    const done = (id: number): Record<string, unknown> | undefined =>
      evs.find((e) => e.id === id && (e.t === 'done' || e.t === 'error'))
    expect(cleanAppleTitle(String(done(1)?.text ?? ''))).toBeTruthy()
    expect(parseQuick(String(done(2)?.text ?? ''))?.kind).toBe('doing')
    const pcc = done(3)
    expect(pcc?.t).toBe('done')
    // Either PCC answered, or it said why and on-device did.
    if (pcc?.model === 'on-device') expect(String(pcc.fallback)).toMatch(/^pcc /)
    expect(evs.some((e) => e.t === 'delta' && e.id === 3)).toBe(true)
  }, 30_000)
})
