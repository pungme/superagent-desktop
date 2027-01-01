import { useEffect, useState } from 'react'
import { dayWord } from '../../../shared/builds'
import type { AppleLink } from '../../../shared/apple-builds'
import type { AppleConnectResult, AppleKeysHere, AppleP8Result } from '../../../shared/apple-key'

/**
 * The Builds page's connection to App Store Connect, in place: one quiet line until there is a key, the
 * small form behind it, and the line that says where the statuses come from. The .p8 is read in main
 * (main/apple-key.ts): this window knows its name only. Marked `data-agent-off`: the person's to press.
 */

const KEYS_PAGE = 'https://appstoreconnect.apple.com/access/integrations/api'

export function AppleConnect({
  workspaceId,
  onNote
}: {
  workspaceId: string
  onNote: (note: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  if (open) return <Form workspaceId={workspaceId} onNote={onNote} onClose={() => setOpen(false)} />
  return (
    <p className="bx-apple" data-agent-off="" data-testid="apple-offer">
      GitHub only knows that it was built.{' '}
      <button className="bx-link" onClick={() => setOpen(true)}>
        Show the status at Apple
      </button>
    </p>
  )
}

type Chosen = Extract<AppleP8Result, { ok: true }>
type Problem = Extract<AppleConnectResult, { ok: false }>

function Form({
  workspaceId,
  onNote,
  onClose
}: {
  workspaceId: string
  /** Connected, but the file is still where it was. The page says it: this form is gone by then. */
  onNote: (note: string) => void
  onClose: () => void
}): React.JSX.Element {
  const [here, setHere] = useState<AppleKeysHere | null>(null)
  const [file, setFile] = useState<Chosen | null>(null)
  const [keyId, setKeyId] = useState('')
  const [issuerId, setIssuerId] = useState('')
  const [trash, setTrash] = useState(false)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)

  useEffect(() => {
    let live = true
    void window.cove.appleOffers(workspaceId)
      .catch((): AppleKeysHere => ({ offers: [] }))
      .then((h) => live && setHere(h))
    return () => {
      live = false
      void window.cove.appleLetGo()
    }
  }, [workspaceId])

  const took = (r: AppleP8Result | null): void => {
    if (!r) return
    setProblem(r.ok ? null : { ok: false, error: r.error, field: 'file' })
    if (!r.ok) return
    setFile(r)
    if (r.keyId) setKeyId(r.keyId)
  }
  // Once it worked the page says it is connected and takes this form away; the wait only spares a flash of
  // the line that was here before.
  const run = async (what: () => Promise<AppleConnectResult>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const r = await what().catch(
      (): Problem => ({ ok: false, error: 'That did not work. Try again.' })
    )
    if (r.ok) {
      if (r.note) onNote(r.note)
      setTimeout(onClose, 300)
      return
    }
    setBusy(false)
    setProblem(r)
  }
  const ready = !!here && !!file && !!keyId.trim() && !busy
  const connect = (): void => {
    if (ready)
      void run(() =>
        window.cove.appleConnect({ workspaceId, file: file.id, keyId, issuerId, trash })
      )
  }

  return (
    <div
      className="bx-connect"
      role="group"
      aria-label="Connect App Store Connect"
      data-agent-off=""
      data-testid="apple-form"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onClose()
      }}
    >
      <h4>Show the status at Apple</h4>
      <p>
        Needs an API key with the role Developer.{' '}
        <a className="bx-link" href={KEYS_PAGE} target="_blank" rel="noreferrer">
          Create one in App Store Connect
        </a>
      </p>
      {here?.offers.map((o) => (
        <p key={o.id} style={{ marginTop: 6 }}>
          <button
            className="bx-link"
            disabled={busy}
            onClick={() => void run(() => window.cove.appleShare(workspaceId, o.id))}
          >
            Use the key of {o.projects.join(', ')}
          </button>
        </p>
      ))}
      <div className="bx-drop">
        <span>Key file</span>
        <div
          className={`bx-p8 ${over ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setOver(false)
            const f = e.dataTransfer.files[0]
            if (f && !busy) void window.cove.appleTakeKey(window.cove.getPathForFile(f)).then(took)
          }}
        >
          <span className={file ? '' : 'none'} data-testid="apple-file">
            {file ? file.file : 'Drop the .p8 file here'}
          </span>
          <button
            type="button"
            className="bx-link"
            disabled={busy}
            data-testid="apple-choose"
            onClick={() => void window.cove.appleChooseKey().then(took)}
          >
            {file ? 'Change…' : 'Choose…'}
          </button>
        </div>
      </div>
      <label className="bx-field">
        <span>Key ID</span>
        <input
          type="text"
          value={keyId}
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          aria-invalid={problem?.field === 'keyId'}
          placeholder="Shown beside the key"
          onChange={(e) => setKeyId(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && connect()}
        />
      </label>
      <label className="bx-field">
        <span>Issuer ID</span>
        <input
          type="text"
          value={issuerId}
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          aria-invalid={problem?.field === 'issuerId'}
          placeholder="Empty for an individual key"
          onChange={(e) => setIssuerId(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && connect()}
        />
      </label>
      {file && (
        <label className="bx-tick">
          <input type="checkbox" checked={trash} onChange={(e) => setTrash(e.target.checked)} />
          <span>
            Move the file to the Trash once saved. Agents can read it where it is now; Apple does not
            offer it a second time.
          </span>
        </label>
      )}
      <p style={{ marginTop: 9 }}>
        Kept encrypted on this Mac and used only to read build status. Agents never get it.
      </p>
      {here?.now && (
        <p style={{ marginTop: 9 }} data-testid="apple-replaces">
          {here.now.shared
            ? `This replaces the key ${here.now.keyId} here. It stays saved for the other projects that use it.`
            : `This replaces the key ${here.now.keyId} and deletes it from this Mac.`}
        </p>
      )}
      {problem && (
        <p className="bx-error" role="alert" data-testid="apple-error">
          {problem.error}
        </p>
      )}
      <div className="bx-buttons">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="go"
          disabled={!ready}
          data-testid="apple-connect"
          onClick={connect}
        >
          {busy ? 'Asking Apple…' : 'Connect'}
        </button>
      </div>
    </div>
  )
}

/** Where the statuses come from, and the way out. */
export function AppleFoot({
  workspaceId,
  link,
  now,
  onNote
}: {
  workspaceId: string
  link: AppleLink
  now: number
  onNote: (note: string) => void
}): React.JSX.Element {
  const [sure, setSure] = useState(false)
  const [again, setAgain] = useState(false)
  const [failed, setFailed] = useState(false)
  if (again) return <Form workspaceId={workspaceId} onNote={onNote} onClose={() => setAgain(false)} />
  const rejected = link.problem === 'refused' || link.problem === 'forbidden'
  return (
    <p className="bx-apple bx-foot" data-agent-off="" data-testid="apple-foot">
      {link.checkedAt
        ? `Status from App Store Connect, ${dayWord(link.checkedAt, now)}. `
        : `Connected to App Store Connect. ${link.asking ? 'Asking Apple… ' : ''}`}
      {rejected && (
        <>
          <button className="bx-link" onClick={() => setAgain(true)}>
            Use another key
          </button>
          {' · '}
        </>
      )}
      {sure ? (
        <>
          Delete the key for this project?{' '}
          <button
            className="bx-link"
            data-testid="apple-disconnect-yes"
            onClick={() =>
              void window.cove
                .appleDisconnect(workspaceId)
                .catch(() => false)
                .then((ok) => {
                  setSure(false)
                  setFailed(!ok)
                })
            }
          >
            Disconnect
          </button>
          {' · '}
          <button className="bx-link" onClick={() => setSure(false)}>
            Keep
          </button>
        </>
      ) : (
        <button className="bx-link" data-testid="apple-disconnect" onClick={() => setSure(true)}>
          Disconnect
        </button>
      )}
      {failed && ' It could not be removed. Try again.'}
    </p>
  )
}
