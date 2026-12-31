import { create } from 'zustand'
import {
  LOUD, loudness, RATE,
  type Line, type Meeting, type MeetingEvent, type MeetingsState, type Minutes
} from '../../../shared/meetings'
import { cleanTranscript, loadModel, progressListeners, transcribe } from './dictation'
import { openApp } from './user-apps'

/**
 * Meetings in this window: what is on screen, and the microphone while one is recorded. The recorder
 * lives here and not in the page, so going to another chat does not end a recording. It opens only
 * from `record`, which wants the person's own click; main writes the sound down as it comes.
 */
export interface Recording {
  app: string
  id: string
  title: string
  seconds: number
  here: number
  /** Null: the call is not listened to. */
  call: number | null
  /** What is being said right now. */
  now: string
  /** Seconds since each side was last heard. */
  hereQuiet: number
  callQuiet: number
  callEver: boolean
  callWhy?: string
  /** The microphone went away; it comes back by itself. */
  lost: boolean
  stopping: boolean
}
interface State {
  app: string | null
  st: MeetingsState | null
  open: string | null
  doc: { meeting: Meeting; lines: Line[] } | null
  rec: Recording | null
  /** The recorder's page, or the list behind it. */
  recOpen: boolean
  starting: boolean
  trouble: { text: string; fix?: 'mic' } | null
  progress: Record<string, { step: 'model' | 'words' | 'minutes'; part?: number }>
  part: { id: string; title: string; minutes: Minutes } | null
  /** Go to this line once the meeting is on screen. */
  goTo: number | null
  /** Meetings pages on screen: the sign elsewhere in the window steps back for them. */
  shown: number
}
export const useMeetings = create<State>(() => ({
  app: null, st: null, open: null, doc: null, rec: null, recOpen: false, starting: false, trouble: null, progress: {}, part: null, goTo: null, shown: 0
}))
const set = useMeetings.setState
const get = useMeetings.getState
const api = (): typeof window.cove.meetings => window.cove.meetings

let asked = 0
export async function loadMeetings(app: string): Promise<void> {
  const n = ++asked
  // On its way to the Trash it answers nothing; if it comes back, it says so.
  const st = await api().state(app).catch(() => null)
  if (st && n === asked) set({ app, st })
}
async function loadDoc(): Promise<void> {
  const { app, open } = get()
  if (!app || !open) return
  // The whole app can be gone.
  const doc = await api().get(app, open).catch(() => null)
  if (get().open !== open) return
  // Deleted meanwhile: back to the list.
  if (!doc) return set({ open: null, doc: null })
  // Lines that came in while this was read are kept.
  const had = get().doc
  if (had?.meeting.id === open && had.lines.length > doc.lines.length) doc.lines = had.lines
  set({ doc })
}
export function showMeeting(id: string | null, goTo: number | null = null): void {
  const { rec } = get()
  if (id && rec?.id === id) {
    set({ recOpen: true, open: null })
    return void loadRecLines(rec.app, id)
  }
  set({ open: id, goTo, recOpen: false, trouble: null, ...(get().doc?.meeting.id === id ? {} : { doc: null }) })
  void loadDoc()
}
export function showRecording(): void {
  const { rec } = get()
  if (!rec) return
  openApp(rec.app)
  showMeeting(rec.id)
}
export const clearTrouble = (): void => set({ trouble: null })

// --- the microphone -----------------------------------------------------------------------------

const TAP = `registerProcessor('meeting-tap', class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Int16Array(800); this.n = 0 }
  process(inputs) {
    const c = inputs[0][0]
    if (c) for (let i = 0; i < c.length; i++) {
      const v = Math.max(-1, Math.min(1, c[i]))
      this.b[this.n++] = v * 32767
      if (this.n === 800) { this.port.postMessage(this.b.buffer, [this.b.buffer]); this.b = new Int16Array(800); this.n = 0 }
    }
    return true
  }
})`
/** A quarter of a second goes to main (and to the disk) at a time. */
const PIECE = 4000

let mic: { stream: MediaStream; ctx: AudioContext } | null = null
let take: ((pcm: Int16Array) => void) | null = null
let again: ReturnType<typeof setTimeout> | undefined
function closeMic(): void {
  clearTimeout(again)
  take = null
  const m = mic
  mic = null
  m?.stream.getTracks().forEach((t) => t.stop())
  void m?.ctx.close().catch(() => {})
}
async function openMic(): Promise<void> {
  // Everything in the room, also a voice from this computer's own speakers: nothing taken out.
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } })
  const ctx = new AudioContext({ sampleRate: RATE })
  try {
    const url = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }))
    await ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url))
    const tap = new AudioWorkletNode(ctx, 'meeting-tap', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    tap.port.onmessage = (e) => take?.(new Int16Array(e.data as ArrayBuffer))
    ctx.createMediaStreamSource(stream).connect(tap)
    // It only runs when it leads to the output; what comes out of it is silence.
    tap.connect(ctx.destination)
    await ctx.resume()
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop())
    void ctx.close()
    throw e
  }
  mic = { stream, ctx }
  stream.getAudioTracks()[0].onended = () => mic?.stream === stream && lostMic()
}
/** Unplugged in the middle: the same recording goes on with whatever microphone there is. */
function lostMic(): void {
  const keep = take
  closeMic()
  if (!get().rec || !keep) return
  patch({ lost: true, here: 0 })
  const retry = (): void => {
    if (!get().rec || get().rec?.stopping) return
    openMic().then(
      () => {
        if (!get().rec) return closeMic()
        take = keep
        patch({ lost: false })
      },
      () => (again = setTimeout(retry, 1500))
    )
  }
  retry()
}
const patch = (p: Partial<Recording>): void => set((s) => (s.rec ? { rec: { ...s.rec, ...p } } : s))

function joined(pieces: Int16Array[]): ArrayBuffer {
  const out = new Int16Array(pieces.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of pieces) {
    out.set(p, at)
    at += p.length
  }
  return out.buffer
}

/** Record: only ever the person's own click on the button. */
export async function record(click: { nativeEvent: Event }, app: string, o: { call: boolean; title?: string }): Promise<void> {
  if (!click.nativeEvent.isTrusted || get().starting || get().rec) return
  set({ starting: true, trouble: null })
  try {
    // macOS asks here, once; then it simply goes on.
    const may = await window.cove.micAccess()
    if (may === 'denied' || may === 'restricted') throw Object.assign(new Error(), { name: 'NotAllowedError' })
    let held: Int16Array[] = []
    await openMic()
    take = (p) => held.push(p)
    const { st } = get()
    const r = await api().start(app, { lang: st?.lang ?? 'en-US', call: o.call, ...(o.title ? { title: o.title } : {}) })
    if ('why' in r) {
      closeMic()
      return set({ trouble: r.why === 'mic' ? { text: MIC, fix: 'mic' } : { text: r.why } })
    }
    const { id } = r
    let samples = 0
    const quiet = { here: 0, call: 0 }
    set({
      open: null, doc: null, recOpen: true,
      rec: { app, id, title: o.title ?? '', seconds: 0, here: 0, call: o.call ? 0 : null, now: '', hereQuiet: 0, callQuiet: 0, callEver: false, lost: false, stopping: false }
    })
    void loadRecLines(app, id)
    take = (p) => {
      held.push(p)
      samples += p.length
      const here = loudness(p)
      const s = p.length / RATE
      quiet.here = here > LOUD ? 0 : quiet.here + s
      const rec = get().rec
      const call = rec?.call ?? null
      quiet.call = call !== null && call > LOUD ? 0 : quiet.call + s
      patch({ here, seconds: samples / RATE, hereQuiet: quiet.here, callQuiet: quiet.call, ...(call !== null && call > LOUD ? { callEver: true } : {}) })
      if (held.reduce((n, x) => n + x.length, 0) < PIECE) return
      api().audio(app, id, joined(held))
      held = []
    }
    flush = () => {
      if (held.length) api().audio(app, id, joined(held))
      held = []
    }
  } catch (e) {
    closeMic()
    const name = e instanceof Error ? e.name : ''
    set({
      trouble:
        name === 'NotAllowedError' || name === 'SecurityError'
          ? { text: MIC, fix: 'mic' }
          : { text: name === 'NotFoundError' ? 'There is no microphone. Connect one, then press Record again.' : 'The microphone could not be opened. Another app may hold it; close it, then press Record again.' }
    })
  } finally {
    set({ starting: false })
  }
}
const MIC = 'Superagent may not use the microphone yet. Allow it in System Settings, then press Record again.'
let flush: (() => void) | null = null
async function loadRecLines(app: string, id: string): Promise<void> {
  const got = await api().get(app, id)
  if (got && get().rec?.id === id) set((s) => ({ doc: s.doc?.meeting.id === id && s.doc.lines.length ? s.doc : got, rec: s.rec && { ...s.rec, title: got.meeting.title } }))
}

export async function stopRecording(): Promise<void> {
  const { rec } = get()
  if (!rec || rec.stopping) return
  patch({ stopping: true })
  flush?.()
  over(rec.id)
  await api().stop(rec.app, rec.id)
  void loadDoc()
}
/** The microphone closes the moment the recording is over, whoever ended it; its page shows what happens next. */
function over(id: string): void {
  const { rec, recOpen } = get()
  if (rec?.id !== id) return
  closeMic()
  flush = null
  set({ rec: null, recOpen: false, ...(recOpen ? { open: id } : {}) })
}
export function hearCall(): void {
  const { rec } = get()
  if (!rec) return
  patch({ call: 0, callWhy: undefined, callQuiet: 0, callEver: false })
  void api().hearCall(rec.app, rec.id)
}
export async function setPrefs(app: string, o: { lang?: string; call?: boolean; agent?: 'claude' | 'codex' }): Promise<void> {
  await api().set(app, o)
  await loadMeetings(app)
}

// --- a file -------------------------------------------------------------------------------------

export async function addSound(app: string, file: File | null): Promise<void> {
  set({ trouble: null, starting: true })
  try {
    const lang = get().st?.lang ?? 'en-US'
    if (!/Mac/.test(navigator.platform) && file) return await decoded(app, file, lang)
    const r = await api().file(app, file ? window.cove.getPathForFile(file) : null, lang)
    if (!r) return
    if ('why' in r) set({ trouble: { text: r.why } })
    else showMeeting(r.id)
  } catch {
    set({ trouble: { text: 'There is no sound in this file that can be read.' } })
  } finally {
    set({ starting: false })
  }
}
/** Without macOS's converter the window reads the file itself. */
async function decoded(app: string, file: File, lang: string): Promise<void> {
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer())
  const r = await api().start(app, { lang, file: file.name })
  if ('why' in r) return set({ trouble: { text: r.why } })
  const chans = Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i))
  for (let at = 0; at < sound.length; at += RATE * 10) {
    const out = new Int16Array(Math.min(RATE * 10, sound.length - at))
    for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, chans.reduce((n, c) => n + c[at + i], 0) / chans.length)) * 32767
    api().audio(app, r.id, out.buffer)
  }
  await api().stop(app, r.id)
  showMeeting(r.id)
}

// --- words made in this window (Whisper, where the Mac's own engine is not there) -----------------

const listening = new Set<string>()
async function listen(app: string, id: string): Promise<void> {
  if (listening.has(id)) return
  listening.add(id)
  const pct = (p: number): void => set((s) => ({ progress: { ...s.progress, [id]: { step: 'model', part: p / 100 } } }))
  try {
    progressListeners.add(pct)
    await loadModel().finally(() => progressListeners.delete(pct))
    for (;;) {
      const p = await api().piece(app, id)
      if (!p) return
      if (p === 'wait') {
        await new Promise((r) => setTimeout(r, 1000))
        continue
      }
      await api().said(app, id, p.to, cleanTranscript(await transcribe(p.samples, false)))
    }
  } catch (e) {
    await api().cannotHear(app, id, e instanceof Error ? e.message : 'the speech engine stopped').catch(() => {})
  } finally {
    listening.delete(id)
  }
}

// --- what main says -----------------------------------------------------------------------------

let listTimer: ReturnType<typeof setTimeout> | undefined
function hear(e: MeetingEvent & { app: string }): void {
  const s = get()
  switch (e.t) {
    case 'list':
      clearTimeout(listTimer)
      listTimer = setTimeout(() => get().app === e.app && void loadMeetings(e.app), 60)
      return
    case 'meeting':
      if (s.open === e.id) void loadDoc()
      clearTimeout(listTimer)
      listTimer = setTimeout(() => get().app === e.app && void loadMeetings(e.app), 60)
      if (s.part?.id === e.id) set({ part: null })
      // Stopped from the menu bar.
      if (s.rec?.id === e.id && !s.rec.stopping) void api().get(e.app, e.id).then((d) => d && d.meeting.step !== 'recording' && (over(e.id), void loadDoc()))
      return
    case 'line':
      if (s.doc?.meeting.id === e.id && s.doc.lines.length <= e.n) {
        const lines = s.doc.lines.slice()
        lines[e.n] = e.line
        set({ doc: { ...s.doc, lines } })
      }
      if (s.rec?.id === e.id) patch({ now: '' })
      return
    case 'now':
      if (s.rec?.id === e.id) patch({ now: e.text })
      return
    case 'call':
      if (s.rec?.id !== e.id) return
      if (e.level === null) return patch({ call: null, callWhy: e.why ?? 'It stopped' })
      return patch({ call: e.level })
    case 'progress':
      return set({ progress: { ...s.progress, [e.id]: { step: e.step, ...(e.part !== undefined ? { part: e.part } : {}) } } })
    case 'part':
      return set({ part: { id: e.id, title: e.title, minutes: e.minutes } })
    case 'listen':
      return void listen(e.app, e.id)
    case 'over':
      if (s.rec?.id !== e.id) return
      over(e.id)
      return void loadDoc()
    case 'ended':
      set({ trouble: { text: e.why } })
      return over(e.id)
    case 'show':
      return showRecording()
  }
}
/** Once, when the window starts. */
export function startMeetings(): () => void {
  const off = api()?.on(hear)
  return () => off?.()
}

/** The meeting the calendar has now, for the button's name. */
export async function meetingNow(at = new Date()): Promise<string | null> {
  const p = (n: number): string => String(n).padStart(2, '0')
  const local = (d: Date): string => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
  const day = local(at).slice(0, 10)
  const all = (await window.cove.calendarList(day, `${day}T23:59`).catch(() => [])) ?? []
  // From ten minutes before it starts; one without an end is taken for an hour.
  const soon = local(new Date(at.getTime() + 10 * 60_000))
  return (
    all.filter((e) => !e.allDay && e.start <= soon && (e.end ? e.end > local(at) : e.start > local(new Date(at.getTime() - 3600_000))))
      .sort((a, b) => b.start.localeCompare(a.start))[0]?.title.trim().slice(0, 60) || null
  )
}
