// The dictation as it was before: Whisper base.en through transformers.js on
// the WASM backend, one thread, fp32 — what the renderer's worker runs. The
// final pass at stop transcribes the whole clip, so its time is the wait the
// person sees between letting go and the text landing.
//
//   node scripts/dictation-bench/whisper.mjs [--json out.json]
import { writeFileSync } from 'node:fs'
import { loadSamples, readWav, wer, pct, mean } from './common.mjs'

const { pipeline, env } = await import('@huggingface/transformers')
env.allowLocalModels = false
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1

const asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base.en', {
  dtype: { encoder_model: 'fp32', decoder_model_merged: 'fp32' },
  device: process.env.WHISPER_DEVICE || 'cpu'
})
// One warm-up run so the first sample does not pay for building sessions.
await asr(new Float32Array(16000), {})

const rows = []
for (const s of loadSamples()) {
  const audio = readWav(s.wav)
  const t0 = performance.now()
  const out = await asr(audio, {})
  const ms = performance.now() - t0
  const text = out.text
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  rows.push({
    id: s.id,
    seconds: audio.length / 16000,
    finalMs: Math.round(ms),
    text,
    werSaid: wer(s.said, text),
    werMeant: wer(s.meant, text)
  })
  console.log(
    `${s.id}  ${Math.round(ms)} ms  said ${pct(wer(s.said, text))}  meant ${pct(wer(s.meant, text))}  | ${text}`
  )
}
console.log(
  `\nWhisper base.en (node cpu — accuracy only; in-app latency comes from the e2e): stop→text mean ${Math.round(mean(rows.map((r) => r.finalMs)))} ms, ` +
    `WER vs said ${pct(mean(rows.map((r) => r.werSaid)))}, vs meant ${pct(mean(rows.map((r) => r.werMeant)))}`
)
const i = process.argv.indexOf('--json')
if (i > 0) writeFileSync(process.argv[i + 1], JSON.stringify(rows, null, 2))
