import { useEffect, useRef, useState } from 'react'
import { clock } from '../../../../shared/meetings'
import { hearCall, stopRecording, useMeetings } from '../../lib/meetings'
import { Icon, SoundLine } from './bits'

/** This long without a sound from a side, and it is said. */
const QUIET = 8
/** Nobody in a call talks: that is normal for a while once they were heard. */
const QUIET_LATER = 90

export function RecordingPage(): React.JSX.Element {
  const rec = useMeetings((s) => s.rec)!
  const st = useMeetings((s) => s.st)
  const lines = useMeetings((s) => (s.doc?.meeting.id === s.rec?.id ? s.doc?.lines : undefined))
  const [folded, setFolded] = useState(() => localStorage.getItem('meetings.words') === '0')
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  // Follows what is said, unless the person scrolled back to read.
  useEffect(() => {
    const e = box.current
    if (e && follow.current) e.scrollTop = e.scrollHeight
  }, [lines?.length, rec.now, folded])
  const onCall = rec.call !== null
  const noMic = !rec.lost && rec.hereQuiet > QUIET && rec.seconds < 60 && !lines?.length
  const noCall = onCall && rec.callQuiet > (rec.callEver ? QUIET_LATER : QUIET)
  const last = lines?.slice(-60) ?? []
  return (
    <div className="mt-recording" data-testid="meetings-recording">
      <div className="mt-stage">
        <div className="mt-on-air">
          <i /> Recording
        </div>
        <h1>{rec.title}</h1>
        <time className="mt-clock">{clock(rec.seconds)}</time>
        <div className="mt-sides">
          <div className={`mt-side${noMic || rec.lost ? ' quiet' : ''}`}>
            <Icon is="mic" />
            <b>{onCall ? 'You' : 'The room'}</b>
            <SoundLine level={rec.here} />
          </div>
          {(onCall || st?.call.can) && (
            <div className={`mt-side${!onCall ? ' off' : noCall ? ' quiet' : ''}`}>
              <Icon is="people" />
              <b>The others</b>
              {onCall ? (
                <SoundLine level={rec.call ?? 0} />
              ) : (
                <button className="mt-link" data-agent-off onClick={hearCall}>
                  {rec.callWhy ? 'Try again' : 'On a call? Hear the others too'}
                </button>
              )}
            </div>
          )}
        </div>
        {!onCall && st?.call.can && <p className="mt-small mt-right">macOS asks for this Mac’s sound the first time. Allowing it covers programs your agents run too; leave this off to avoid that.</p>}
        <div className="mt-warns" role="status">
          {rec.lost && <p>The microphone is gone. Connect it again; the recording goes on by itself.</p>}
          {noMic && <p>I can’t hear you. Check which microphone is on in System Settings → Sound.</p>}
          {noCall && (
            <p>
              I can’t hear the others.
              {rec.callEver ? ' Nothing from the call for a while.' : ' If they are talking, allow Superagent in System Settings → Privacy & Security → Screen & System Audio Recording.'}
            </p>
          )}
          {!onCall && rec.callWhy && <p>The call can’t be heard: {rec.callWhy.replace(/\.$/, '')}. Your microphone is still recorded.</p>}
        </div>
        <button className="mt-stop" data-agent-off data-testid="meetings-stop" disabled={rec.stopping} onClick={() => void stopRecording()}>
          <span />
          {rec.stopping ? 'Saving…' : 'Stop and write the minutes'}
        </button>
        <p className="mt-small">Saved as it goes. You can work in another window or chat.</p>
      </div>
      <section className={`mt-live${folded ? ' folded' : ''}`}>
        <button
          className="mt-fold"
          aria-expanded={!folded}
          onClick={() => {
            localStorage.setItem('meetings.words', folded ? '1' : '0')
            setFolded(!folded)
          }}
        >
          <Icon is="text" /> {folded ? 'Show the words' : 'Hide the words'}
        </button>
        {!folded && (
          <div
            className="mt-live-words"
            data-testid="meetings-live"
            ref={box}
            onScroll={(e) => (follow.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)}
          >
            {!last.length && !rec.now && <p className="mt-none">{st?.engine === 'whisper' ? 'The words come in every half minute.' : 'The words appear here as they are said.'}</p>}
            {last.map((l, i) => (
              <p key={(lines?.length ?? 0) - last.length + i}>
                <time>{clock(l.from)}</time>
                <span>{l.text}</span>
              </p>
            ))}
            {rec.now && (
              <p className="now">
                <time />
                <span>{rec.now}</span>
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
