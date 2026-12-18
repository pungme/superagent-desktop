import { useState } from 'react'

/**
 * "Add API key…" inside a chat's Account menu (2026-12-18, "why cant i switch to add api key?"):
 * paste a key, it is checked with Anthropic and saved the same way Settings → Agents does
 * (`accountsAddClaude`), then the chat moves to it. Never sends the person to Settings.
 */
export function AccountKeyForm({
  onAdded,
  onCancel
}: {
  onAdded: (accountId: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (): Promise<void> => {
    const k = key.trim()
    if (!k || busy) return
    setBusy(true)
    setError(null)
    try {
      const a = await window.cove.accountsAddClaude(name.trim(), k)
      setKey('')
      onAdded(a.id)
    } catch (e) {
      setError(
        String((e as Error)?.message ?? e).replace(
          /^Error invoking remote method '[^']*': (Error: )?/,
          ''
        )
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="easy-account-key"
      data-testid="account-key-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      // Keys typed here are the form's: never the chat's shortcuts or the menu's.
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
      }}
    >
      <span className="easy-account-key-title">Add an API key</span>
      <span className="easy-account-key-hint">
        Paste a key from console.anthropic.com. Turns on it are billed to its credits.
      </span>
      <input
        name="key"
        className="easy-account-key-input"
        placeholder="sk-ant-…"
        value={key}
        onChange={(e) => {
          setKey(e.target.value)
          setError(null)
        }}
        spellCheck={false}
        autoComplete="off"
        autoFocus
        disabled={busy}
      />
      <input
        name="name"
        className="easy-account-key-input"
        placeholder="Name (optional), e.g. Work API"
        value={name}
        onChange={(e) => setName(e.target.value)}
        disabled={busy}
      />
      {error && <span className="easy-account-key-error">{error}</span>}
      <span className="easy-account-key-actions">
        <button type="button" className="easy-account-key-btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="easy-account-key-btn" disabled={busy || !key.trim()}>
          {busy ? 'Checking…' : 'Add and use'}
        </button>
      </span>
    </form>
  )
}
