import { useState } from 'react'
import { RESERVED_NAME, reservedName, type UserApp } from '../../../shared/user-apps'

/** An app's name being typed; Return keeps it, Esc does not. */
export function AppName({ app, done, className }: { app: UserApp; done: () => void; className: string }): React.JSX.Element {
  const [name, setName] = useState(app.name)
  const [no, setNo] = useState(false)
  return (
    <>
    <input
      className={className}
      aria-label="App name"
      aria-invalid={no}
      value={name}
      autoFocus
      maxLength={40}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => (setNo(false), setName(e.target.value))}
      onBlur={() => {
        const n = name.trim()
        // Said once; leaving it a second time keeps the old name.
        if (reservedName(n) && n !== app.name) return no ? done() : setNo(true)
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
    {no && <small role="alert" className="app-name-no">{RESERVED_NAME}</small>}
    </>
  )
}
