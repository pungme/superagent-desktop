import { useState } from 'react'
import type { UserApp } from '../../../shared/user-apps'

/** An app's name being typed; Return keeps it, Esc does not. */
export function AppName({ app, done, className }: { app: UserApp; done: () => void; className: string }): React.JSX.Element {
  const [name, setName] = useState(app.name)
  return (
    <input
      className={className}
      aria-label="App name"
      value={name}
      autoFocus
      maxLength={40}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => {
        const n = name.trim()
        if (n && n !== app.name) void window.cove.userApps.rename(app.id, n)
        done()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setName(app.name)
          done()
        }
      }}
    />
  )
}
