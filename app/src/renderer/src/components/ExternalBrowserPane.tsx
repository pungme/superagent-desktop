import { useEffect, useState } from 'react'
import { BrowserSourceMenu } from './BrowserSourceMenu'
import type { BrowserChoice } from '../../../preload'

/**
 * The pane for a project whose agent browses in the user's real browser: that
 * tab, streamed live (Chrome's screencast), with a way to jump to the window.
 * Watch-only — to click around yourself, use the real window.
 */
export function ExternalBrowserPane({
  paneId,
  browserId,
  browserName,
  visible,
  onClose
}: {
  paneId: string
  browserId: BrowserChoice
  browserName: string
  visible: boolean
  onClose: () => void
}): React.JSX.Element {
  const [frame, setFrame] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [signingIn, setSigningIn] = useState<'no' | 'signing-in' | 'signed-in'>('no')
  const [byHand, setByHand] = useState(false)
  const [signInWindow, setSignInWindow] = useState<string | null>(null)
  const [requestedSignIn, setRequestedSignIn] = useState(false)
  const [doneScope, setDoneScope] = useState<string | undefined>()
  const ownsSignIn = !doneScope || doneScope === paneId.split('::').slice(0, 2).join('::')
  useEffect(
    () =>
      window.cove.onBrowsersSigningIn((s) => {
        if (s.name !== browserName) return
        setSigningIn(!s.on ? 'no' : s.signedIn ? 'signed-in' : 'signing-in')
        setByHand(s.byHand === true)
        setSignInWindow(s.on ? s.windowId : null)
        setRequestedSignIn(!!s.requestedByScope)
        setDoneScope(s.doneScope ?? s.requestedByScope)
      }),
    [browserName]
  )
  // A new pane (another chat) starts blank rather than showing the last one's page.
  const [seen, setSeen] = useState(paneId)
  if (seen !== paneId) {
    setSeen(paneId)
    setFrame(null)
    setUrl('')
  }
  useEffect(() => {
    if (!visible) return
    const offFrame = window.cove.onBrowsersFrame((f) => {
      if (f.paneId === paneId) setFrame(`data:image/jpeg;base64,${f.data}`)
    })
    const offUrl = window.cove.onBrowsersUrl((u) => {
      if (u.paneId === paneId) setUrl(u.url)
    })
    window.cove.browsersWatch(paneId)
    return () => {
      window.cove.browsersUnwatch(paneId)
      offFrame()
      offUrl()
    }
  }, [paneId, visible])

  return (
    <div className="external-pane">
      <div className="external-pane-bar">
        <BrowserSourceMenu paneId={paneId} url={url} live />
        <span className="external-pane-url" title={url}>
          {!url ? 'Waiting for the agent to open a page' : url === 'about:blank' ? 'New tab' : url}
        </span>
        {signingIn === 'no' && (
          <button
            className="external-pane-btn"
            title={`Reopens this page in ${browserName} without the agent. For a sign-in or security check that fails while it is connected.`}
            onClick={() => void window.cove.browsersSignIn(browserId, paneId)}
          >
            Sign in yourself
          </button>
        )}
        <button className="external-pane-btn" onClick={() => void window.cove.browsersShow(paneId)}>
          Open window
        </button>
        <button className="external-pane-close" onClick={onClose} title="Close">
          ×
        </button>
      </div>
      {signingIn !== 'no' && (
        <div className="external-pane-signin">
          <span>
            {!ownsSignIn
              ? `${browserName} is being used for a sign-in in another chat. The agent waits until it finishes.`
              : signingIn === 'signed-in'
                ? `Saving your sign-in. ${browserName} closes in a moment and the agent carries on.`
                : byHand
                  ? `${browserName} is open without the agent. Sign in there, then press I’m signed in. The agent waits until then.`
                  : `Sign in in the ${browserName} window. The agent carries on once you have, or when you press I’m signed in.`}
            {signingIn === 'signing-in' &&
              ownsSignIn &&
              requestedSignIn &&
              ' You can also reply in the chat that requested this sign-in.'}
          </span>
          {signingIn === 'signing-in' && ownsSignIn && (
            <button
              className="external-pane-btn"
              onClick={() => {
                if (signInWindow)
                  void window.cove.browsersSignInDone(browserId, signInWindow, paneId)
              }}
            >
              I’m signed in
            </button>
          )}
        </div>
      )}
      <div className="external-pane-view">
        {frame ? (
          <img src={frame} alt={`${browserName}: ${url}`} />
        ) : (
          <div className="external-pane-empty">
            The agent browses in {browserName} for this project. Its tab shows here, live, once it
            opens a page.
          </div>
        )}
      </div>
    </div>
  )
}
