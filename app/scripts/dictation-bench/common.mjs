// Shared bits of the dictation benchmark: the samples, reading a 16 kHz WAV,
// and word error rate against what was said and what was meant.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function samplesDir() {
  return process.env.DICTATION_SAMPLES || join(process.cwd(), '../../.superagent/dictation/samples')
}

export function loadSamples() {
  const dir = samplesDir()
  const list = JSON.parse(readFileSync(join(dir, 'samples.json'), 'utf8'))
  return list.map((s) => ({ ...s, wav: join(dir, `${s.id}.wav`) }))
}

/** 16-bit PCM mono WAV → Float32 samples (the header's data chunk found by name). */
export function readWav(path) {
  const buf = readFileSync(path)
  let at = 12
  while (at < buf.length) {
    const id = buf.toString('ascii', at, at + 4)
    const size = buf.readUInt32LE(at + 4)
    if (id === 'data') {
      const n = size / 2
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(at + 8 + i * 2) / 32768
      return out
    }
    at += 8 + size
  }
  throw new Error(`no data chunk in ${path}`)
}

const NUM = {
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

/** Words for scoring: lower case, no punctuation or list markers, number words as digits. */
export function words(text) {
  return text
    .toLowerCase()
    .replace(/^\s*(\d+[.)]|[-*•])\s+/gm, ' ')
    .replace(/#/g, ' ')
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => NUM[w] ?? w)
}

/** Word error rate: (substitutions + deletions + insertions) / reference words. */
export function wer(reference, hypothesis) {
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

export const pct = (x) => `${(x * 100).toFixed(1)}%`
export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
