import { useEffect, useState } from 'react'
import { useStore } from '../state'
import {
  CONDUCTOR_HEADLINE,
  PENDING_CONDUCTOR_KEY,
  addFolderProject,
  folderProjects
} from '../lib/start-surface'

/** Set once the Conductor has been introduced, so setting up again goes straight past it. */
export const CONDUCTOR_STEP_KEY = 'cove.conductorIntroduced'

export interface ConductorStepParts {
  body: React.JSX.Element
  /** The footer's main button. */
  primary: {
    label: string
    onClick: () => void
    disabled?: boolean
    testId: string
    /** Return does not press it: it takes a click. */
    clickOnly?: boolean
  }
  /** A quiet button at the footer's left, when there is a second way. */
  secondary: { label: string; onClick: () => void; disabled?: boolean } | null
  /** Skip / Esc: go on without starting one. */
  skip: () => void
}

/**
 * Setting up's last step: the Conductor, Superagent's headline feature, named in one sentence
 * beside the setup's one picture (OnboardingExample), which now lights up its Conductor part.
 * It can be started right here, on a project the person already has or on a folder they pick
 * now (the Start Conductor sheet opens as soon as the app is on screen). The frame round it is
 * Onboarding's, so nothing moves between steps.
 */
export function useConductorStep(onDone: () => void): ConductorStepParts {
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

  const body = (
    <div className="ob-text" data-testid="onboarding-conductor">
      <p className="ob-kicker">The Conductor</p>
      <h1>{CONDUCTOR_HEADLINE}</h1>
      <p className="ob-lede">
        One chat per project. You describe the goal; it starts agents that build it side by side and
        asks you only what needs you.
      </p>
      {err && <p className="cs-err">{err}</p>}
      <p className="ob-note">
        {first
          ? `Start it for ${first.name}, or skip: it waits in the sidebar, and ⌘K “Start Conductor” starts one later.`
          : 'Choose the project it should run, or skip: it waits in the sidebar, and ⌘K “Start Conductor” starts one later.'}
      </p>
    </div>
  )

  return {
    body,
    primary: first
      ? {
          label: `Start a Conductor for ${first.name}`,
          onClick: () => finish(first.id),
          testId: 'onboarding-conductor-start'
        }
      : {
          label: busy ? 'Choosing a folder…' : 'Choose a project folder…',
          onClick: () => void pick(),
          disabled: busy,
          testId: 'onboarding-conductor-pick'
        },
    secondary: first
      ? { label: 'Another folder…', onClick: () => void pick(), disabled: busy }
      : null,
    skip: () => finish()
  }
}
