import { useMemo, useRef, useState } from 'react'
import { projectHints, type LoginProject } from '../lib/project-hints'

export type { LoginProject }

/** Only edits the draft selection. Searching never changes who may use a login. */
export function LoginProjectPicker({
  projects,
  selected,
  onChange
}: {
  projects: LoginProject[]
  selected: string[]
  onChange: (ids: string[]) => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)
  const names = new Map(projects.map((p) => [p.id, p.name]))
  // What tells two projects of the same name apart.
  const hints = useMemo(() => projectHints(projects), [projects])
  const label = (id: string): string =>
    [names.get(id) ?? 'unavailable project', hints.get(id)].filter(Boolean).join(', ')
  const search = query.trim().toLocaleLowerCase()
  const visible = projects
    .filter((p) => `${p.name} ${p.path}`.toLocaleLowerCase().includes(search))
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
  const remove = (id: string): void => onChange(selected.filter((s) => s !== id))
  /** The chip goes away with the focus on it: hand that to its neighbour, or to the search box. */
  const removeChip = (id: string, chip: HTMLElement): void => {
    const near = [chip.nextElementSibling, chip.previousElementSibling].find((e) =>
      e?.classList.contains('login-project-chip')
    ) as HTMLElement | undefined
    ;(near ?? searchBox.current)?.focus()
    remove(id)
  }

  return (
    <div className="login-project-picker">
      <div className="login-project-selection">
        <span className="login-project-count">{selected.length} selected</span>
        {selected.map((id) => (
          <button
            type="button"
            className="login-project-chip"
            key={id}
            aria-label={`Remove ${label(id)}`}
            title={projects.find((p) => p.id === id)?.path}
            onClick={(e) => removeChip(id, e.currentTarget)}
          >
            <span>
              {names.get(id) ?? 'Unavailable project'}
              {hints.has(id) && <small>{hints.get(id)}</small>}
            </span>
            <span aria-hidden="true">×</span>
          </button>
        ))}
      </div>
      <input
        ref={searchBox}
        type="search"
        className="login-project-search"
        aria-label="Search projects"
        placeholder="Search projects…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          // Escape clears this search first; only an empty box lets Settings have it.
          if (e.key !== 'Escape' || !query || e.nativeEvent.isComposing) return
          e.preventDefault()
          e.stopPropagation()
          setQuery('')
        }}
      />
      <div className="logins-projects" role="group" aria-label="Projects allowed to use this login">
        {visible.map((p) => (
          <label key={p.id} className="login-project-row">
            <input
              type="checkbox"
              checked={selected.includes(p.id)}
              onChange={(e) => (e.target.checked ? onChange([...selected, p.id]) : remove(p.id))}
            />
            <span className="login-project-avatar" aria-hidden="true">
              {p.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="login-project-name">
              <strong>{p.name}</strong>
              <small>
                {p.path.startsWith('/') ? p.path : hints.get(p.id) || p.path || 'Browser project'}
              </small>
            </span>
          </label>
        ))}
        {!visible.length && (
          <p className="login-project-empty">
            {search ? 'No matching projects' : 'No projects available'}
          </p>
        )}
      </div>
      {!selected.length && (
        <span className="login-project-help">Choose a project to allow access.</span>
      )}
    </div>
  )
}
