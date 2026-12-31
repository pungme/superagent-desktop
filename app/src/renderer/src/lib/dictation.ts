import { useCallback, useEffect, useRef, useState } from 'react'
import { POLISH_DEADLINE_MS, withDeadline } from './dictation-deadline'
import { cue } from './dictation-sounds'

/**
 * Push-to-talk dictation, Wispr Flow-style: the words appear while you speak,
 * the moment you let go they are all there, and about a second later a cleaned
 * version (no "um", self-corrections applied, punctuation, names spelled the
 * project's way) takes their place. The raw transcript can be had back.
 *
 * Two engines, both on the Mac:
 * - Apple's SpeechTranscriber (macOS 26+), in our helper `native/dictate`
 *   behind main/dictation.ts. The page records the microphone and streams the
 *   samples there; words come back as they are heard, and the final text tens
 *   of milliseconds after the key is let go.
 * - Whisper (transformers.js) in a worker (asr.worker.ts), when the helper is
 *   not there (older macOS). It guesses about once a second while you speak
 *   and transcribes the whole clip again when you stop.
 *
 * The cleanup (shared/dictation-cleanup.ts, through main) sends the TEXT, never
 * the audio, to Claude Haiku on the person's own account, with the project's
 * names and the last lines of the chat. It is started speculatively at pauses
 * while the person is still talking, so it is usually back by the time they
 * let go. Off in Settings → Dictation (`cove.dictation.cleanup` = '0').
 *
 * The Web Speech API is not an option: Electron ships Chromium without Google's
 * speech service keys, so SpeechRecognition fails with `network`.
 */

export type DictationState = 'idle' | 'loading-model' | 'recording' | 'transcribing' | 'polishing'

/** Working out the words: the mic button waits. */
export function dictationBusy(state: DictationState): boolean {
  return state === 'transcribing' || state === 'loading-model' || state === 'polishing'
}

export const CLEANUP_KEY = 'cove.dictation.cleanup'
export function cleanupSettingOn(): boolean {
  return localStorage.getItem(CLEANUP_KEY) !== '0'
}

const SAMPLE_RATE = 16_000
/** How often a fresh guess is made while speaking (Whisper only). */
const GUESS_EVERY_MS = 700
/** A guess covers at most this much audio; past it, what was heard is kept and a new window starts. */
const GUESS_WINDOW_S = 24
/** Recording goes on this long after the key is let go: people let go on the last syllable. */
const TAIL_MS = 140
/** A pause this long while speaking starts a cleanup of what was said so far. */
const SPECULATE_AFTER_MS = 250
const SPECULATE_MAX = 8

// --- the Whisper worker (fallback) ---------------------------------------------

let worker: Worker | null = null
let ready = false
let loading: Promise<void> | null = null
let nextId = 1
const waiting = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>()
export const progressListeners = new Set<(pct: number) => void>()

/** Where the ONNX runtime's files are, resolved against the page (see asr.worker.ts). */
const ortBase = (): string => new URL('ort/', document.baseURI).href

function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./asr.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (ev: MessageEvent): void => {
    const m = ev.data as
      | { type: 'progress'; pct: number }
      | { type: 'ready' }
      | { type: 'result'; id: number; text: string }
      | { type: 'error'; id?: number; message: string }
    if (m.type === 'progress') progressListeners.forEach((f) => f(m.pct))
    else if (m.type === 'result') {
      waiting.get(m.id)?.resolve(m.text)
      waiting.delete(m.id)
    } else if (m.type === 'error' && m.id !== undefined) {
      waiting.get(m.id)?.reject(new Error(m.message))
      waiting.delete(m.id)
    }
  }
  return worker
}

/** Build the pipeline (downloading the model the first time). */
export function loadModel(): Promise<void> {
  if (ready) return Promise.resolve()
  if (!loading) {
    const w = getWorker()
    loading = new Promise<void>((resolve, reject) => {
      const on = (ev: MessageEvent): void => {
        const m = ev.data as { type: string; id?: number; message?: string }
        if (m.type === 'ready') {
          w.removeEventListener('message', on)
          ready = true
          resolve()
        } else if (m.type === 'error' && m.id === undefined) {
          w.removeEventListener('message', on)
          loading = null // a failed download can be tried again
          reject(new Error(m.message))
        }
      }
      w.addEventListener('message', on)
      w.postMessage({ type: 'load', ortBase: ortBase() })
    })
  }
  return loading
}

export function transcribe(samples: Float32Array, long: boolean): Promise<string> {
  const id = nextId++
  return new Promise<string>((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    getWorker().postMessage({ type: 'run', id, samples, long, ortBase: ortBase() })
  })
}

/** Whisper's markers for silence and noise ("[BLANK_AUDIO]", "(wind blowing)") are not words. */
export function cleanTranscript(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The recorded pieces as one run of samples, from `from` on. */
function joined(pieces: Float32Array[], total: number, from = 0): Float32Array {
  const out = new Float32Array(Math.max(0, total - from))
  let at = 0
  let skip = from
  for (const p of pieces) {
    if (skip >= p.length) {
      skip -= p.length
      continue
    }
    const part = skip ? p.subarray(skip) : p
    skip = 0
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Said when macOS has the microphone off for Superagent. */
export const MIC_OFF =
  'Superagent is not allowed to use the microphone. Allow it in System Settings → Privacy & Security → Microphone.'

/** What the cleanup is told about where the words go; asked for when it runs. */
export interface DictationContext {
  /** Project, agent and file names to spell right. */
  words: string[]
  /** The text already before the caret. */
  before?: string
  /** The last lines of the conversation. */
  context?: string
  /** The chat the words go into. */
  chatId?: string
}

export interface DictationOptions {
  context?: () => DictationContext
  /** True where nothing may be sent to be cleaned up (an incognito chat): the words go in as heard. */
  asHeard?: () => boolean
}

const cleansUp = (o: DictationOptions): boolean =>
  !!o.context && !o.asHeard?.() && cleanupSettingOn()

/** The last dictation's two versions, so the cleaned text can be undone. */
export interface DictationResult {
  raw: string
  text: string
}

interface Dictation {
  state: DictationState
  /** Which engine the last dictation used. */
  engine: 'apple' | 'whisper' | null
  /** macOS has the microphone off for Superagent: System Settings is the fix. */
  micDenied: boolean
  /** 0–1 (Whisper: 0–100) while a speech model downloads the first time. */
  progress: number
  /** Live input level, 0–1, while recording — so the button can show it's hearing you. */
  level: number
  /** What has been heard so far, while recording and until the final text is in. */
  partial: string
  error: string | null
  /** Start the engine before the first press (hover on the mic). */
  prepare: () => void
  /** Opens the microphone; false when it did not (refused, failed, or called off meanwhile). */
  start: () => Promise<boolean>
  /** Stops recording and resolves with the text to insert ('' if nothing was said). */
  stop: () => Promise<string>
  /** The raw and cleaned text of the dictation that just finished, when they differ. */
  lastResult: () => DictationResult | null
  /** Use the words as heard now, without waiting for the cleanup (the person started typing). */
  skipPolish: () => void
  /** Throw the recording away and close the mic — the way out of a stuck hold. */
  cancel: () => void
  /** Take the error line down. It also goes by itself on the next attempt. */
  dismiss: () => void
}

/** Two transcripts that differ only in case, punctuation or spacing are the same words. */
export function sameWords(a: string, b: string): boolean {
  const n = (t: string): string =>
    t
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  return n(a) === n(b)
}

let nextSession = 1
let prepared = false

export function useDictation(opts: DictationOptions = {}): Dictation {
  const [state, setState] = useState<DictationState>('idle')
  const [engine, setEngine] = useState<'apple' | 'whisper' | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [micDenied, setMicDenied] = useState(false)
  const [level, setLevel] = useState(0)
  const [partial, setPartial] = useState('')
  const optsRef = useRef(opts)
  useEffect(() => {
    optsRef.current = opts
  })
  const ctxRef = useRef<AudioContext | null>(null)
  const rafRef = useRef<number | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recordingRef = useRef(false)
  /** Counts starts and cancels: a start that finds it moved on was called off while the mic opened. */
  const startRef = useRef(0)
  /** The recording so far, as 16 kHz mono pieces. */
  const piecesRef = useRef<Float32Array[]>([])
  const totalRef = useRef(0)
  /** This dictation's number with the helper, and whether the helper took it. */
  const sessionRef = useRef(0)
  const appleRef = useRef<'pending' | 'yes' | 'no'>('no')
  const sentRef = useRef(0)
  /** The guess in flight, so the final pass waits for it (one at a time in the worker). */
  const guessRef = useRef<Promise<void> | null>(null)
  const guessTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  /** Where the current guess window starts, what was heard before it, and what it last said. */
  const windowRef = useRef({ start: 0, kept: '', said: '', saidUpTo: 0 })
  /** A cleanup started at a pause, and for which words. */
  const specRef = useRef<{
    raw: string
    result: Promise<{ text: string; cleaned: boolean }>
  } | null>(null)
  const specTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const specCountRef = useRef(0)
  const lastRef = useRef<DictationResult | null>(null)
  const skipRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    progressListeners.add(setProgress)
    return () => {
      progressListeners.delete(setProgress)
    }
  }, [])

  const runCleanup = useCallback((raw: string): Promise<{ text: string; cleaned: boolean }> => {
    const c = optsRef.current.context?.() ?? { words: [] }
    const call = window.cove.dictationCleanup?.({
      raw,
      words: c.words,
      before: c.before ?? '',
      context: c.context ?? '',
      chatId: c.chatId
    })
    if (!call) return Promise.resolve({ text: raw, cleaned: false })
    return call.catch(() => ({ text: raw, cleaned: false }))
  }, [])

  /** At a pause in speech, clean up what was said so far; usually it is the whole thing. */
  const speculate = useCallback(
    (text: string): void => {
      if (specTimerRef.current) clearTimeout(specTimerRef.current)
      if (!cleansUp(optsRef.current)) return
      specTimerRef.current = setTimeout(() => {
        const raw = text.trim()
        if (!recordingRef.current || raw.split(/\s+/).length < 3) return
        if (specRef.current && sameWords(specRef.current.raw, raw)) return
        if (specCountRef.current >= SPECULATE_MAX) return
        specCountRef.current++
        specRef.current = { raw, result: runCleanup(raw) }
      }, SPECULATE_AFTER_MS)
    },
    [runCleanup]
  )

  // The helper's words as they come.
  useEffect(() => {
    const offPartial = window.cove.onDictationPartial?.((p) => {
      if (p.id !== sessionRef.current || !recordingRef.current) return
      setPartial(p.text)
      speculate(p.text)
    })
    const offAssets = window.cove.onDictationAssets?.((p) => {
      setProgress(Math.round(p.progress * 100))
    })
    return () => {
      offPartial?.()
      offAssets?.()
    }
  }, [speculate])

  /** Close the microphone and everything listening to it. */
  const closeMic = useCallback((): void => {
    recordingRef.current = false
    if (guessTimerRef.current) clearInterval(guessTimerRef.current)
    guessTimerRef.current = null
    if (specTimerRef.current) clearTimeout(specTimerRef.current)
    specTimerRef.current = null
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
    void ctxRef.current?.close().catch(() => {})
    ctxRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setLevel(0)
  }, [])

  /** One Whisper guess at what has been said so far, if the model is ready and there is new audio. */
  const guess = useCallback((): void => {
    if (appleRef.current !== 'no') return
    if (!ready || guessRef.current || !recordingRef.current) return
    const w = windowRef.current
    const total = totalRef.current
    if (total < SAMPLE_RATE * 0.6 || total - w.saidUpTo < SAMPLE_RATE * 0.4) return
    // A long dictation: keep what the last window heard, and start a new one.
    if (total - w.start > SAMPLE_RATE * GUESS_WINDOW_S && w.said) {
      w.kept = [w.kept, w.said].filter(Boolean).join(' ')
      w.start = w.saidUpTo
      w.said = ''
    }
    const samples = joined(piecesRef.current, total, w.start)
    const upTo = total
    guessRef.current = transcribe(samples, false)
      .then((text) => {
        if (!recordingRef.current) return
        w.said = cleanTranscript(text)
        w.saidUpTo = upTo
        const now = [w.kept, w.said].filter(Boolean).join(' ')
        setPartial(now)
        speculate(now)
      })
      .catch(() => {
        /* a failed guess is only a missing preview; the final pass decides */
      })
      .finally(() => {
        guessRef.current = null
      })
  }, [speculate])

  /** Send the helper what it has not had yet. */
  const flushToHelper = useCallback((): void => {
    if (appleRef.current !== 'yes') return
    const pieces = piecesRef.current
    while (sentRef.current < pieces.length) {
      window.cove.dictationAudio?.(sessionRef.current, pieces[sentRef.current])
      sentRef.current++
    }
  }, [])

  const prepare = useCallback((): void => {
    if (prepared) return
    prepared = true
    void window.cove.dictationPrepare?.().catch(() => {})
  }, [])

  const stop = useCallback(async (): Promise<string> => {
    if (!recordingRef.current) return ''
    // Keep listening a moment: the key comes up on the last syllable.
    await new Promise((r) => setTimeout(r, TAIL_MS))
    if (!recordingRef.current) return '' // cancelled during the tail
    flushToHelper()
    closeMic()
    void cue('stop')
    const total = totalRef.current
    const pieces = piecesRef.current
    piecesRef.current = []
    totalRef.current = 0
    const usedApple = appleRef.current === 'yes'
    const session = sessionRef.current
    lastRef.current = null
    try {
      // A very short clip is a mis-press, not speech.
      if (total < SAMPLE_RATE * 0.3) {
        if (usedApple) window.cove.dictationCancel?.(session)
        return ''
      }
      setState('transcribing')
      let raw: string | null = null
      if (usedApple) {
        const fin = await window.cove.dictationEnd?.(session).catch(() => null)
        raw = fin ? fin.text.trim() : null
      }
      if (raw === null) {
        // Whisper: the fallback engine, or the helper went away mid-dictation.
        if (!ready) setState('loading-model')
        await loadModel()
        setState('transcribing')
        await guessRef.current
        raw = cleanTranscript(await transcribe(joined(pieces, total), true))
      }
      if (!raw) return ''
      if (!cleansUp(optsRef.current)) return raw
      setPartial(raw)
      setState('polishing')
      const spec = specRef.current
      const cleaning = spec && sameWords(spec.raw, raw) ? spec.result : runCleanup(raw)
      // Typing while it is polished takes the words as they are, at once.
      const skipped = new Promise<{ text: string; cleaned: boolean }>((resolve) => {
        skipRef.current = () => resolve({ text: raw, cleaned: false })
      })
      // A cleanup that never answers must not keep the shimmer up for ever.
      const result = await Promise.race([
        withDeadline(cleaning, POLISH_DEADLINE_MS, { text: raw, cleaned: false }),
        skipped
      ])
      skipRef.current = null
      const text = result.cleaned && result.text ? result.text : raw
      if (text !== raw) lastRef.current = { raw, text }
      return text
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Transcription failed')
      void cue('error')
      return ''
    } finally {
      appleRef.current = 'no'
      specRef.current = null
      setState('idle')
      setProgress(0)
      setPartial('')
    }
  }, [closeMic, flushToHelper, runCleanup])

  const start = useCallback(async (): Promise<boolean> => {
    if (recordingRef.current) return true
    const mine = ++startRef.current
    setError(null)
    setMicDenied(false)
    setPartial('')
    specRef.current = null
    specCountRef.current = 0
    // The app asks macOS for the microphone first: from the dot, a panel that
    // is never the active app, Chromium's own asking shows nothing and fails.
    try {
      const access = await window.cove.micAccess?.()
      if (access === 'denied' || access === 'restricted') {
        setMicDenied(true)
        setError(MIC_OFF)
        void cue('error')
        return false
      }
    } catch {
      /* no answer is not a no: the page's own request below still decides */
    }
    if (startRef.current !== mine) return false
    const session = nextSession++
    sessionRef.current = session
    sentRef.current = 0
    appleRef.current = 'pending'
    // The engine starts while the microphone opens; audio waits for its answer.
    const words = optsRef.current.context?.().words ?? []
    const helper: Promise<{ ok: boolean }> = Promise.resolve()
      .then(() => window.cove.dictationStart(session, { words }))
      .catch(() => ({ ok: false }))
    void helper.then((r) => {
      if (sessionRef.current !== session) return
      appleRef.current = r.ok ? 'yes' : 'no'
      setEngine(r.ok ? 'apple' : 'whisper')
      if (r.ok) flushToHelper()
      // Whisper: warm the model while the person speaks, so a first-run
      // download overlaps with the recording instead of stalling after it.
      else void loadModel().catch(() => {})
    })
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      // Cancelled (or started again) while the microphone was opening: this one must not stay on.
      if (startRef.current !== mine) {
        stream.getTracks().forEach((t) => t.stop())
        void helper.then(() => window.cove.dictationCancel?.(session))
        return false
      }
      streamRef.current = stream
      // The samples both engines want, straight from the mic: 16 kHz, mono.
      const ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
      ctxRef.current = ctx
      const source = ctx.createMediaStreamSource(stream)
      // Small pieces (64 ms): the helper hears the words sooner, and the last
      // piece before the key comes up is short.
      const tap = ctx.createScriptProcessor(1024, 1, 1)
      piecesRef.current = []
      totalRef.current = 0
      windowRef.current = { start: 0, kept: '', said: '', saidUpTo: 0 }
      tap.onaudioprocess = (e): void => {
        if (!recordingRef.current) return
        const piece = new Float32Array(e.inputBuffer.getChannelData(0))
        piecesRef.current.push(piece)
        totalRef.current += piece.length
        if (appleRef.current === 'yes') flushToHelper()
      }
      // A processor only runs when connected through to the output; silenced.
      const mute = ctx.createGain()
      mute.gain.value = 0
      source.connect(tap)
      tap.connect(mute)
      mute.connect(ctx.destination)
      // Meter the input so the button can show it is actually hearing something.
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      source.connect(analyser)
      const data = new Uint8Array(analyser.frequencyBinCount)
      const tick = (): void => {
        analyser.getByteTimeDomainData(data)
        let peak = 0
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128)
        setLevel(peak)
        rafRef.current = requestAnimationFrame(tick)
      }
      tick()
      recordingRef.current = true
      setState('recording')
      void cue('start')
      guessTimerRef.current = setInterval(guess, GUESS_EVERY_MS)
      return true
    } catch (e) {
      if (startRef.current !== mine) return false
      closeMic()
      if ((appleRef.current as string) !== 'no') window.cove.dictationCancel?.(session)
      appleRef.current = 'no'
      setState('idle')
      void cue('error')
      const name = e instanceof Error ? e.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setMicDenied(true)
        setError(MIC_OFF)
      } else setError(e instanceof Error ? e.message : 'Could not access the microphone')
      return false
    }
  }, [closeMic, guess, flushToHelper])

  /**
   * Abandon a recording without transcribing it. Hold-to-talk has no exit if the
   * release is ever missed — the window losing focus mid-hold, or ⌥Space being
   * swallowed by a system shortcut — and a mic stuck open with no way to close
   * it is not something the user should have to restart the app over.
   */
  const cancel = useCallback((): void => {
    const wasRecording = recordingRef.current
    startRef.current++
    closeMic()
    if (appleRef.current !== 'no') window.cove.dictationCancel?.(sessionRef.current)
    appleRef.current = 'no'
    sessionRef.current = 0
    piecesRef.current = []
    totalRef.current = 0
    specRef.current = null
    setPartial('')
    setState('idle')
    setProgress(0)
    if (wasRecording) void cue('stop')
  }, [closeMic])

  const dismiss = useCallback((): void => {
    setError(null)
    setMicDenied(false)
  }, [])

  const lastResult = useCallback((): DictationResult | null => lastRef.current, [])
  const skipPolish = useCallback((): void => skipRef.current?.(), [])

  return {
    state,
    engine,
    progress,
    level,
    partial,
    error,
    micDenied,
    prepare,
    start,
    stop,
    lastResult,
    skipPolish,
    cancel,
    dismiss
  }
}

/**
 * The composer while you dictate: what you typed, with the words heard so far
 * at the caret, as they come. They become real text when you stop.
 */
export function dictatingInto(input: string, at: number, heard: string): string {
  if (!heard) return input
  const cut = Math.min(at, input.length)
  const before = input.slice(0, cut)
  const after = input.slice(cut)
  const spacer = before && !/\s$/.test(before) ? ' ' : ''
  return before + spacer + heard + after
}
