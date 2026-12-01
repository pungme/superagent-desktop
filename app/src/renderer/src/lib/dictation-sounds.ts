/**
 * The small sounds dictation makes, the way macOS dictation and Wispr Flow do:
 * a soft rising pair of notes when listening starts, the same pair falling when
 * it stops, and one low muted note when it could not start. Made here with Web
 * Audio (sine waves with a soft attack and tail), so there is no sound file to
 * license and nothing loud: about -26 dB.
 *
 * Quiet when macOS has "Play user interface sound effects" off, or when
 * Settings → Dictation → "Dictation sounds" is off (localStorage
 * `cove.dictation.sounds` = '0'). Every cue is also announced as the
 * `cove:dictation-cue` event, which the mic button uses for its own visual cue
 * (so a muted Mac still sees it) and tests listen for.
 */

export type Cue = 'start' | 'stop' | 'error'

export const SOUNDS_KEY = 'cove.dictation.sounds'

export function soundsSettingOn(): boolean {
  return localStorage.getItem(SOUNDS_KEY) !== '0'
}

/** The notes of each cue: frequency (Hz), when it starts (s), how long (s). */
export const CUE_NOTES: Record<Cue, Array<{ hz: number; at: number; dur: number }>> = {
  // A rising fifth: "I'm listening".
  start: [
    { hz: 784, at: 0, dur: 0.07 },
    { hz: 1175, at: 0.06, dur: 0.11 }
  ],
  // The same, falling: "got it".
  stop: [
    { hz: 1175, at: 0, dur: 0.07 },
    { hz: 784, at: 0.06, dur: 0.11 }
  ],
  // One low, short, muffled note.
  error: [{ hz: 330, at: 0, dur: 0.12 }]
}

/** Peak loudness of a note: soft. The error note is softer still. */
const PEAK: Record<Cue, number> = { start: 0.05, stop: 0.045, error: 0.035 }

let ctx: AudioContext | null = null
let systemOn: { value: boolean; at: number } | null = null

/** macOS's own switch for interface sounds, asked at most every 30 s. */
async function systemSoundsOn(): Promise<boolean> {
  if (systemOn && Date.now() - systemOn.at < 30_000) return systemOn.value
  let value = true
  try {
    value = (await window.cove.dictationSystemSounds?.()) ?? true
  } catch {
    /* unknown is on */
  }
  systemOn = { value, at: Date.now() }
  return value
}

function play(cue: Cue): void {
  ctx ??= new AudioContext()
  const c = ctx
  if (c.state === 'suspended') void c.resume()
  const t0 = c.currentTime + 0.01
  for (const n of CUE_NOTES[cue]) {
    const osc = c.createOscillator()
    const gain = c.createGain()
    osc.type = 'sine'
    osc.frequency.value = n.hz
    // A soft attack and an exponential tail: a tap, not a beep.
    gain.gain.setValueAtTime(0.0001, t0 + n.at)
    gain.gain.exponentialRampToValueAtTime(PEAK[cue], t0 + n.at + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.dur)
    osc.connect(gain)
    gain.connect(c.destination)
    osc.start(t0 + n.at)
    osc.stop(t0 + n.at + n.dur + 0.02)
  }
}

/** Play a cue (unless sounds are off) and announce it either way. */
export async function cue(kind: Cue): Promise<void> {
  const audible = soundsSettingOn() && (await systemSoundsOn())
  window.dispatchEvent(new CustomEvent('cove:dictation-cue', { detail: { kind, audible } }))
  if (!audible) return
  try {
    play(kind)
  } catch {
    /* no audio device: the visual cue is still there */
  }
}
