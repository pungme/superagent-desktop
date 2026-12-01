import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanupWithClaude } from './dictation-cleanup'

/**
 * The dictation benchmark on real recordings (opt-in, spends a few Haiku tokens):
 *
 *   DICTATION_BENCH=<samples dir> DICTATION_BENCH_OUT=<file.json> npx vitest run src/shared/dictation-bench-real.test.ts
 *
 * The samples dir has samples.json ([{id, said, meant}]) and <id>.wav (16 kHz
 * mono). Each is fed to native/dictate at real-time pace, the way the app sends
 * the microphone, then cleaned up with the same code the app runs, on the Claude
 * login in the Keychain. Word error rate against what was said and what was
 * meant, and the time from letting go to the final text.
 */
const dir = process.env.DICTATION_BENCH
const BIN = join(__dirname, '../../native/dictate')
const WORDS = [
  'Superagent',
  'Conductor',
  'WePush',
  'TestFlight',
  'Ingenia',
  'Wispr Flow',
  'Zoltan',
  'Laci',
  'iOS',
  'Option Space',
  'composer',
  '#207 Rebase the payment flow',
  '#216 Keyboard shortcuts'
]

const NUM: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10'
}
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/^\s*(\d+[.)]|[-*•])\s+/gm, ' ')
    .replace(/#/g, ' ')
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => NUM[w] ?? w)
}
export function wer(reference: string, hypothesis: string): number {
  const r = words(reference)
  const h = words(hypothesis)
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)])
  for (let j = 1; j <= h.length; j++) d[0][j] = j
  for (let i = 1; i <= r.length; i++)
    for (let j = 1; j <= h.length; j++)
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1)
      )
  return r.length ? d[r.length][h.length] / r.length : 0
}

/** DICTATION_BENCH_TOKEN_FILE (a setup-token account's token), else the Claude login. */
function loginToken(): string {
  if (process.env.DICTATION_BENCH_TOKEN_FILE)
    return readFileSync(process.env.DICTATION_BENCH_TOKEN_FILE, 'utf8').trim()
  const raw = execFileSync(
    '/usr/bin/security',
    ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
    {
      encoding: 'utf8'
    }
  ).trim()
  const text = /^[0-9a-f]+$/i.test(raw) ? Buffer.from(raw, 'hex').toString('utf8') : raw
  return (JSON.parse(text) as { claudeAiOauth: { accessToken: string } }).claudeAiOauth.accessToken
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`

describe.skipIf(!dir || !existsSync(BIN))('dictation benchmark (real recordings)', () => {
  it('measures the engine and the cleanup', async () => {
    const samples = JSON.parse(readFileSync(join(dir!, 'samples.json'), 'utf8')) as Array<{
      id: string
      said: string
      meant: string
    }>
    const token = loginToken()
    const rows: Array<Record<string, unknown>> = []
    for (const s of samples) {
      const lines = execFileSync(BIN, ['--file', join(dir!, `${s.id}.wav`), '--realtime'], {
        encoding: 'utf8'
      })
        .trim()
        .split('\n')
      const fin = JSON.parse(lines.filter((l) => l.includes('"final"')).pop()!) as {
        text: string
        ms: number
      }
      const c = await cleanupWithClaude(token, { raw: fin.text, words: WORDS })
      const row = {
        id: s.id,
        engineMs: fin.ms,
        cleanupMs: c.ms,
        totalMs: fin.ms + c.ms,
        raw: fin.text,
        clean: c.text,
        cleaned: c.cleaned,
        why: c.why,
        werRawSaid: wer(s.said, fin.text),
        werRawMeant: wer(s.meant, fin.text),
        werCleanMeant: wer(s.meant, c.text)
      }
      rows.push(row)
      console.log(
        `${s.id}: ${fin.ms}+${c.ms} ms  raw ${pct(row.werRawMeant)} → clean ${pct(row.werCleanMeant)}\n  ${fin.text}\n  → ${c.text.replace(/\n/g, ' ⏎ ')}`
      )
    }
    const summary = {
      engineMs: Math.round(mean(rows.map((r) => r.engineMs as number))),
      cleanupMs: Math.round(mean(rows.map((r) => r.cleanupMs as number))),
      cleanupMsMax: Math.max(...rows.map((r) => r.cleanupMs as number)),
      werRawSaid: mean(rows.map((r) => r.werRawSaid as number)),
      werRawMeant: mean(rows.map((r) => r.werRawMeant as number)),
      werCleanMeant: mean(rows.map((r) => r.werCleanMeant as number))
    }
    console.log(
      `engine ${summary.engineMs} ms, cleanup ${summary.cleanupMs} ms (max ${summary.cleanupMsMax}); ` +
        `WER vs meant ${pct(summary.werRawMeant)} raw → ${pct(summary.werCleanMeant)} cleaned`
    )
    if (process.env.DICTATION_BENCH_OUT)
      writeFileSync(process.env.DICTATION_BENCH_OUT, JSON.stringify({ summary, rows }, null, 2))
    expect(rows.every((r) => r.cleaned)).toBe(true)
  }, 120_000)
})
