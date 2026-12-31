import { useEffect, useState } from 'react'
import { mailOf, type Meeting, type MinutesItem } from '../../../../shared/meetings'
import { useStore } from '../../state'
import { CopyButton, Sheet } from './bits'

/** The follow-up mail, ready to read and change. It becomes a draft; nothing here sends. */
export function MailSheet({ app, m, close }: { app: string; m: Meeting; close: () => void }): React.JSX.Element {
  const [o, setO] = useState(() => ({ to: '', ...mailOf(m) }))
  const [says, setSays] = useState<{ ok?: boolean; text: string; connect?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    setBusy(true)
    const r = await window.cove.meetings.mailDraft(app, o)
    setBusy(false)
    setSays('ok' in r ? { ok: true, text: 'It is in your Mail drafts. You send it.' } : r.why === 'connect' ? { connect: true, text: 'Superagent is not connected to Apple Mail yet.' } : { text: `It was not saved: ${r.why}` })
  }
  const link = `mailto:${encodeURIComponent(o.to)}?subject=${encodeURIComponent(o.subject)}&body=${encodeURIComponent(o.body)}`
  return (
    <Sheet title="Follow-up mail" close={close}>
      <label className="mt-field">
        <span>To</span>
        <input autoFocus value={o.to} placeholder="You can fill this in later" onChange={(e) => setO({ ...o, to: e.target.value })} />
      </label>
      <label className="mt-field">
        <span>Subject</span>
        <input value={o.subject} onChange={(e) => setO({ ...o, subject: e.target.value })} />
      </label>
      <textarea className="tall" aria-label="Mail" value={o.body} onChange={(e) => setO({ ...o, body: e.target.value })} />
      {says && (
        <p className={`mt-says${says.ok ? ' ok' : ''}`} role="status">
          {says.text}{' '}
          {says.connect && (
            <button className="mt-link" onClick={() => window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'connections' } }))}>
              Connect
            </button>
          )}
        </p>
      )}
      <div className="mt-sheet-foot">
        <CopyButton text={`${o.subject}\n\n${o.body}`} />
        <a className="mt-bt" href={link} target="_blank" rel="noreferrer">
          Open in my mail app
        </a>
        <i />
        <button onClick={close}>{says?.ok ? 'Done' : 'Cancel'}</button>
        {!says?.ok && (
          <button className="go" data-agent-off disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save as a draft'}
          </button>
        )}
      </div>
    </Sheet>
  )
}

/** One to-do to a project: a card on its board, or an agent that starts on it. */
export function SendSheet({ app, m, item, to, close }: { app: string; m: Meeting; item: MinutesItem; to: 'board' | 'agent'; close: () => void }): React.JSX.Element {
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null)
  const [project, setProject] = useState(() => localStorage.getItem('meetings.project') ?? '')
  const [text, setText] = useState(item.text)
  const [why, setWhy] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.cove.meetings.projects(app).then((p) => {
      setProjects(p)
      setProject((have) => (p.some((x) => x.id === have) ? have : (p[0]?.id ?? '')))
    })
  }, [app])
  const go = async (): Promise<void> => {
    setBusy(true)
    localStorage.setItem('meetings.project', project)
    const r = to === 'board' ? await window.cove.meetings.toBoard(app, m.id, item.id, project, text) : await window.cove.meetings.toAgent(app, m.id, item.id, project, text)
    setBusy(false)
    if ('why' in r) return setWhy(r.why)
    if (to === 'agent') void useStore.getState().refreshChats()
    close()
  }
  return (
    <Sheet title={to === 'board' ? 'Add to a board' : 'Give to an agent'} close={close}>
      {projects && !projects.length ? (
        <p className="mt-none">There is no project yet. Add one in the sidebar first.</p>
      ) : (
        <>
          <label className="mt-field">
            <span>Project</span>
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              {projects?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <textarea autoFocus aria-label={to === 'board' ? 'Card' : 'What the agent should do'} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="mt-small">{to === 'board' ? 'The card gets the date and the words that were said.' : 'A new chat starts in this project with these words. What was said goes along as background.'}</p>
        </>
      )}
      {why && <p className="mt-says">{why}</p>}
      <div className="mt-sheet-foot">
        <i />
        <button onClick={close}>Cancel</button>
        <button className="go" data-agent-off disabled={busy || !project || !text.trim()} onClick={() => void go()}>
          {to === 'board' ? 'Add the card' : 'Start the agent'}
        </button>
      </div>
    </Sheet>
  )
}
