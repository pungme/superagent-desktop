import { useEffect, useRef, useState } from 'react'
import { settingDef, settingMark, settingTitle } from '../lib/settings-index'
import { AbsentNote, SettingIcon } from './SettingRow'
import QRCode from 'qrcode'
import type { CompanionState } from '../../../preload'
import { settingsWords } from '../../../shared/remote-control-words'
import { relayUsageView } from '../../../shared/relay-usage'

/**
 * Settings → Phone. Pair an iPhone (a QR + a code you confirm), see which
 * phones are paired and connected, revoke one, and — for people who run
 * their own relay — point the Mac at it.
 */

/** Where the iPhone app is downloaded (TestFlight; no App Store page exists yet). */
export const IPHONE_APP_URL = 'https://testflight.apple.com/join/hvg9RGMh'

const DEFAULT_RELAY = 'wss://superagent-relay.superagent-relay.workers.dev'

/** Both phones that read one QR show the same code, so comparing cannot tell them apart. */
export const PAIR_CONFLICT =
  'Two phones used that code, so neither was paired. Show a new code and scan it with one phone.'

export function encodePayload(p: object): string {
  const json = JSON.stringify(p)
  const b64 = btoa(unescape(encodeURIComponent(json)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `superagent://pair#${b64}`
}

function RelayUsageRow({
  usage
}: {
  usage: NonNullable<CompanionState['relay']['usage']>
}): React.JSX.Element {
  const v = relayUsageView(usage)
  const [upgradeError, setUpgradeError] = useState<string | null>(null)
  return (
    <div className="settings-row" {...settingMark('phone.data')}>
      <div className="settings-label">
        <SettingIcon name={settingDef('phone.data').icon} />
        <strong>{v.isPlus ? 'Data used today · Plus' : 'Data used today'}</strong>
        <span>
          {v.summary}. {v.note}
        </span>
        <div
          className="relay-usage"
          role="img"
          aria-label={`${v.share}% of today's relay allowance used`}
        >
          <i className={v.near ? 'hot' : ''} style={{ width: `${v.share}%` }} />
        </div>
        {v.showUpgrade && (
          <>
            <button
              className="phone-btn relay-upgrade"
              onClick={async () => {
                setUpgradeError(null)
                const r = await window.cove.companionPlusCheckout()
                if (!r.ok) setUpgradeError(r.error)
              }}
            >
              Get Superagent Plus
            </button>
            {upgradeError && <span className="phone-error">{upgradeError}</span>}
          </>
        )}
      </div>
    </div>
  )
}

export function PhoneSettings(): React.JSX.Element {
  const [state, setState] = useState<CompanionState | null>(null)
  const [qr, setQr] = useState<{ k: string; url: string } | null>(null)
  const [relayDraft, setRelayDraft] = useState<string | null>(null)
  /** Why pairing couldn't start — the keychain said no, most likely. */
  const [pairError, setPairError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  // Short-lived feedback: which phone just got a test banner, and the phone
  // that just paired (so accepting doesn't silently collapse into the list).
  const [tested, setTested] = useState<{ id: string; ok: boolean } | null>(null)
  const [justPaired, setJustPaired] = useState<string | null>(null)
  const knownIds = useRef<Set<string> | null>(null)

  useEffect(() => {
    // A device that shows up while the page is open just paired: say so,
    // instead of letting Accept silently collapse into the list.
    const absorb = (s: CompanionState): void => {
      const ids = new Set(s.devices.map((d) => d.id))
      const known = knownIds.current
      const fresh = known ? s.devices.find((d) => !known.has(d.id)) : undefined
      knownIds.current = ids
      if (fresh) {
        setJustPaired(fresh.name)
        setTimeout(() => setJustPaired(null), 8000)
      }
      setState(s)
    }
    void window.cove.companionState().then(absorb)
    const off = window.cove.onCompanionState(absorb)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      off()
      clearInterval(tick)
      // Deliberately not cancelling the pairing here. Copy link exists so you
      // can pair a phone with no camera, which means opening that link
      // somewhere else — and leaving this pane was killing the pairing before
      // the phone ever got there. It expires on its own after two minutes, and
      // Cancel is right there for ending one on purpose.
    }
  }, [])

  // Render the QR whenever a pairing opens; keyed by its secret so a stale
  // image never shows for a newer pairing.
  const payload = state?.pairing.open ? state.pairing.payload : undefined
  useEffect(() => {
    if (!payload) return
    let alive = true
    QRCode.toDataURL(encodePayload(payload), { errorCorrectionLevel: 'M', margin: 1, width: 256 })
      .then((url) => alive && setQr({ k: payload.k, url }))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [payload])

  if (!state) return <section className="settings-section" />

  const pairing = state.pairing
  const request = pairing.request
    ? { device: pairing.request.device, code: pairing.code ?? '' }
    : null
  const qrUrl = qr && payload && qr.k === payload.k ? qr.url : null
  const secondsLeft =
    pairing.open && pairing.expiresAt ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0
  // No phone paired and none being paired: the Mac isn't dialling the relay
  // at all, on purpose — that is idle, not a failure.
  const relayIdle = state.devices.length === 0 && !pairing.open
  const relayLabel = relayIdle
    ? 'Not connected'
    : state.relay.state === 'connected'
      ? 'Connected'
      : state.relay.state === 'reconnecting'
        ? 'Reconnecting…'
        : 'Offline'

  return (
    <section className="settings-section">
      <div className="phone-intro">
        <strong>Your iPhone, anywhere.</strong>
        <span>
          Pair the app once; it then follows this Mac from any network.
        </span>
        <span>
          Don&rsquo;t have the app yet?{' '}
          <a
            href={IPHONE_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            Get it on TestFlight
          </a>{' '}
          — open this link on your iPhone.
        </span>
      </div>

      {/* Pairing */}
      {!pairing.open ? (
        <div className="settings-row" {...settingMark('phone.pair')}>
          <div className="settings-label">
            <SettingIcon name={settingDef('phone.pair').icon} />
            <strong>{settingTitle('phone.pair')}</strong>
            <span>
              Open Superagent on your iPhone, tap Pair, and scan the code that appears here.{' '}
              <b>macOS will ask once</b> to let Superagent use your login keychain &mdash; that is
              where the pairing key is kept. Choose <b>Always Allow</b>.
            </span>
            {pairing.conflict && (
              <span className="phone-error" role="alert">
                {PAIR_CONFLICT}
              </span>
            )}
            {pairError && <span className="phone-error">{pairError}</span>}
          </div>
          <button
            className="phone-btn primary"
            onClick={() => {
              setPairError(null)
              window.cove.companionPairStart().catch((e: unknown) => {
                setPairError(e instanceof Error ? e.message : String(e))
              })
            }}
          >
            Show pairing code
          </button>
        </div>
      ) : (
        <div className="phone-pair" {...settingMark('phone.pair')}>
          <div className="phone-qr-wrap">
            {qrUrl ? (
              <img className="phone-qr" src={qrUrl} alt="Pairing QR code" />
            ) : (
              <div className="phone-qr" />
            )}
          </div>
          <div className="phone-pair-text">
            {request ? (
              <>
                <strong>{request.device.name} wants to pair</strong>
                <span>Is this the code on your phone? If it is not, someone else is trying to pair.</span>
                <div className="phone-code" aria-label="Pairing code">
                  {request.code.slice(0, 3)} {request.code.slice(3)}
                </div>
                <div className="phone-pair-actions">
                  <button
                    className="phone-btn"
                    data-agent-off="" onClick={() => window.cove.companionPairDecide(false)}
                  >
                    No, don&rsquo;t pair
                  </button>
                  <button
                    className="phone-btn primary"
                    data-agent-off=""
                    onClick={() => window.cove.companionPairDecide(true)}
                  >
                    The codes match
                  </button>
                </div>
              </>
            ) : (
              <>
                <strong>Scan with your iPhone</strong>
                <span>In the Superagent app: Pair a Mac → point the camera here.</span>
                <div className="phone-code" aria-label="Pairing code">
                  {pairing.code?.slice(0, 3)} {pairing.code?.slice(3)}
                </div>
                <span className="phone-muted">
                  Your phone will show this code too. Expires in {secondsLeft}s.
                </span>
                <div className="phone-pair-actions">
                  <button className="phone-btn" onClick={() => window.cove.companionPairCancel()}>
                    Cancel
                  </button>
                  {/* No camera handy (or a simulator)? The same link, as text. */}
                  <button
                    className="phone-btn"
                    onClick={() => {
                      if (!pairing.payload) return
                      window.cove.clipboardWrite(encodePayload(pairing.payload))
                      setCopied(true)
                      setTimeout(() => setCopied(false), 1800)
                    }}
                  >
                    {copied ? 'Copied ✓' : 'Copy link'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Devices */}
      <div className="phone-devices">
        <div className="phone-subhead" {...settingMark('phone.devices')}>
          {settingTitle('phone.devices')}
        </div>
        {justPaired && (
          <div className="phone-just-paired" role="status">
            <span className="phone-dot on" aria-hidden />
            Paired with {justPaired}. It&apos;s connected and follows this Mac from anywhere now.
          </div>
        )}
        {state.devices.length === 0 ? (
          <div className="phone-muted phone-empty">No phone paired yet.</div>
        ) : (
          state.devices.map((d) => {
            const online = state.connected.includes(d.id)
            return (
              <div className="settings-row" key={d.id}>
                <div className="settings-label">
                  <SettingIcon name="phone" />
                  <strong>
                    <span className={`phone-dot ${online ? 'on' : ''}`} aria-hidden />
                    {d.name}
                  </strong>
                  <span>
                    {online
                      ? 'Connected now'
                      : d.lastSeenAt
                        ? `Last seen ${relative(d.lastSeenAt, now)}`
                        : 'Never connected'}
                    {d.pushToken
                      ? ' · notifications on'
                      : ' · no notifications yet: open the app on the phone and allow them'}
                  </span>
                </div>
                <div className="phone-device-actions">
                  {d.pushToken && (
                    <button
                      className="phone-btn"
                      onClick={() => {
                        void window.cove.companionTestPush(d.id).then((ok) => {
                          setTested({ id: d.id, ok })
                          setTimeout(() => setTested(null), 4000)
                        })
                      }}
                    >
                      {tested?.id === d.id
                        ? tested.ok
                          ? 'Sent — check the phone'
                          : "Couldn't send"
                        : 'Test notification'}
                    </button>
                  )}
                  <button
                    className="phone-btn danger"
                    onClick={() => window.cove.companionRevoke(d.id)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* Relay */}
      <div className="phone-relay">
        <div className="phone-subhead">Connection</div>
        <div className="settings-row" {...settingMark('phone.connection')}>
          <div className="settings-label">
            <SettingIcon name={settingDef('phone.connection').icon} />
            <strong>
              <span
                className={`phone-dot ${state.relay.state === 'connected' ? 'on' : state.relay.state === 'reconnecting' ? 'warn' : ''}`}
                aria-hidden
              />
              {relayLabel}
            </strong>
            <span>
              {relayIdle
                ? 'Connects when you pair a phone.'
                : state.relay.state === 'connected'
                  ? 'This Mac is reachable by your phone.'
                  : state.relay.error || 'Trying to reach the relay…'}
              {state.keepAwake ? ' Staying awake while a phone is watching.' : ''}
            </span>
            <AbsentNote at="phone.connection" />
          </div>
          {!relayIdle && state.relay.state !== 'connected' && (
            <button className="phone-btn" onClick={() => window.cove.companionReconnect()}>
              Retry
            </button>
          )}
        </div>
        {/* What today has cost. The relay stops forwarding at its ceiling and the
            phone then reports the Mac as unreachable, which is a bad way to
            learn about a number nothing showed you. */}
        {state.relay.usage && <RelayUsageRow usage={state.relay.usage} />}
        <RemoteControlRow />
        {state.directOn !== null && (
          <div className="settings-row" {...settingMark('phone.wifi')}>
            <div className="settings-label">
              <SettingIcon name={settingDef('phone.wifi').icon} />
              <strong>{settingTitle('phone.wifi')}</strong>
              <span>
                Faster than through the relay, and just as encrypted. While on, this Mac accepts
                connections from its own network; only your paired phones get an answer. Off: always
                through the relay.
              </span>
            </div>
            <label className="phone-switch">
              <input
                type="checkbox"
                aria-label="Connect directly on the same Wi-Fi"
                checked={state.directOn}
                onChange={(e) => window.cove.companionSetDirect(e.target.checked)}
              />
              <span className="phone-switch-state">
                {state.directOn ? 'Direct when it can' : 'Relay only'}
              </span>
            </label>
          </div>
        )}
        <div className="settings-row" {...settingMark('phone.awake')}>
          <div className="settings-label">
            <SettingIcon name={settingDef('phone.awake').icon} />
            <strong>{settingTitle('phone.awake')}</strong>
            <span>
              A sleeping Mac cannot answer. Off: it stays awake only while a phone is connected or an
              agent works. Closing the lid still sleeps it (a macOS rule).
            </span>
          </div>
          <label className="phone-switch">
            <input
              type="checkbox"
              aria-label="Keep this Mac awake so your phone can reach it"
              checked={state.keepAwakeAlways}
              onChange={(e) => window.cove.companionSetKeepAwake(e.target.checked)}
            />
            {/* Not "On"/"Off": the text beside a checkbox reads as the box's
                label, so an unticked box next to the word "Off" says "the Off
                option is not selected" to anyone applying the usual rule — the
                exact opposite of the truth. A verb can only be read as what the
                Mac is doing. */}
            <span className="phone-switch-state">
              {state.keepAwakeAlways ? 'Staying awake' : 'Sleeps when idle'}
            </span>
          </label>
        </div>
        <div className="settings-row" {...settingMark('phone.relay')}>
          <div className="settings-label">
            <SettingIcon name={settingDef('phone.relay').icon} />
            <strong>{settingTitle('phone.relay')}</strong>
            <span>
              Where both devices meet. It only sees encrypted data. Running your own? Put its address
              here.
            </span>
          </div>
          <div className="phone-relay-edit">
            <input
              className="phone-input"
              value={relayDraft ?? state.relay.url}
              onChange={(e) => setRelayDraft(e.target.value)}
              spellCheck={false}
              placeholder={DEFAULT_RELAY}
            />
            {relayDraft !== null && relayDraft.trim() !== state.relay.url && (
              <button
                className="phone-btn primary"
                onClick={() => {
                  window.cove.companionSetRelay(relayDraft.trim() || DEFAULT_RELAY)
                  setRelayDraft(null)
                }}
              >
                Use
              </button>
            )}
          </div>
        </div>
        <div className="phone-muted phone-machine">
          {state.machineId
            ? `Machine id ${state.machineId.slice(0, 12)}…`
            : 'Gets its id when you first pair a phone.'}
        </div>
      </div>
    </section>
  )
}

/**
 * Let a paired phone use this Mac's screen, mouse and keyboard. Off until
 * switched on here, and only here: the phone cannot turn it on, and cannot
 * start a session without someone at the Mac clicking Allow.
 */
function RemoteControlRow(): React.JSX.Element | null {
  const [st, setSt] = useState<Awaited<ReturnType<typeof window.cove.remoteStatus>> | null>(null)
  useEffect(() => {
    void window.cove.remoteStatus().then(setSt)
    return window.cove.onRemoteChanged(setSt)
  }, [])
  if (!st || !st.supported) return null
  return (
    <>
      <div className="settings-row" {...settingMark('phone.control')}>
        <div className="settings-label">
          <SettingIcon name={settingDef('phone.control').icon} />
          <strong>{settingTitle('phone.control')}</strong>
          <span>
            {settingsWords(st.shells)}
            {st.enabled && st.note ? ` ${st.note}` : ''}
          </span>
          <AbsentNote at="phone.control" />
          {st.active && (
            <span>
              {st.paused ? 'Paused while a password manager or the lock screen is in front. ' : ''}
              <button
                className="phone-btn"
                onClick={() => void window.cove.remoteStop().then(setSt)}
              >
                End session
              </button>
            </span>
          )}
        </div>
        <label className="phone-switch">
          <input
            type="checkbox"
            aria-label="Let my phone control this Mac"
            checked={st.enabled}
            onChange={(e) => void window.cove.setRemoteControl(e.target.checked).then(setSt)}
          />
          <span className="phone-switch-state">
            {st.active ? 'In use' : st.enabled ? 'Allowed, asks each time' : 'Not allowed'}
          </span>
        </label>
      </div>
      {st.enabled && (
        <div className="settings-row" {...settingMark('phone.terminals')}>
          <div className="settings-label">
            <SettingIcon name={settingDef('phone.terminals').icon} />
            <strong>{settingTitle('phone.terminals')}</strong>
            <span>
              Off every time Superagent starts. Off is a list of apps, not a wall: commands can
              still be reached through a browser, files that run later or other apps. On: the phone
              can run commands as you.
            </span>
          </div>
          <label className="phone-switch">
            <input
              type="checkbox"
              aria-label="Allow terminals and scripting apps"
              checked={st.shells}
              onChange={(e) => void window.cove.setRemoteShells(e.target.checked).then(setSt)}
            />
            <span className="phone-switch-state">{st.shells ? 'Allowed' : 'Not allowed'}</span>
          </label>
        </div>
      )}
    </>
  )
}

function relative(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}
