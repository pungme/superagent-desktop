import { useEffect, useState } from 'react'
import { useStore } from '../state'
import { ConductorPicture, ConductorWords } from './ConductorIntro'
import { PENDING_CONDUCTOR_KEY, addFolderProject, folderProjects } from '../lib/start-surface'

/** Set once the Conductor has been introduced, so setting up again goes straight past it. */
export const CONDUCTOR_STEP_KEY = 'cove.conductorIntroduced'

/**
 * Setting up, after the choices: the Conductor, Superagent's headline feature, in one calm step.
 * The picture is the real app; the words are the landing's. It can be started right here, on a
 * project the person already has or on a folder they pick now (the Start Conductor sheet opens as
 * soon as the app is on screen); Later says where to find it.
 */
export function ConductorStep({ onDone }: { onDone: () => void }): React.JSX.Element {
  const tree = useStore((s) => s.tree)
  const projects = folderProjects(tree)
  const first = projects[0] ?? null
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (useStore.getState().tree.length === 0) void useStore.getState().refresh()
  }, [])

  const finish = (startOn?: string): void => {
    localStorage.setItem(CONDUCTOR_STEP_KEY, '1')
    if (startOn) localStorage.setItem(PENDING_CONDUCTOR_KEY, startOn)
    onDone()
  }

  const pick = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      const p = await addFolderProject()
      if (p) finish(p.id)
    } catch {
      setErr('That folder could not be added. Try another one.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="onboarding">
      <div className="onboarding-card conductor-card" data-testid="onboarding-conductor">
        <div className="cs-grid">
          <div className="cs-text">
            <p className="onboarding-sub">Step 3 of 4 · The Conductor</p>
            <ConductorWords title />
            <div className="cs-actions">
              {first ? (
                <button
                  className="onboarding-continue"
                  onClick={() => finish(first.id)}
                  data-testid="onboarding-conductor-start"
                >
                  Start a Conductor for {first.name}
                </button>
              ) : (
                <button
                  className="onboarding-continue"
                  onClick={() => void pick()}
                  disabled={busy}
                  data-testid="onboarding-conductor-pick"
                >
                  {busy ? 'Choosing a folder…' : 'Pick a folder to start'}
                </button>
              )}
              {first && (
                <button className="cs-quiet" onClick={() => void pick()} disabled={busy}>
                  Another folder…
                </button>
              )}
              <button
                className="cs-quiet"
                onClick={() => finish()}
                data-testid="onboarding-conductor-later"
              >
                Later
              </button>
            </div>
            {err && <p className="cs-err">{err}</p>}
            <p className="cs-later-note">
              Later, it is in the sidebar’s Conductor section, or press <kbd>⌘K</kbd> and type
              “Start Conductor”.
            </p>
          </div>
          <ConductorPicture />
        </div>
      </div>
    </div>
  )
}
