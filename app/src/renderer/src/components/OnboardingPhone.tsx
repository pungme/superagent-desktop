import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import type { CompanionState } from '../../../preload'
import { encodePayload, IPHONE_APP_URL, PAIR_CONFLICT } from './PhoneSettings'
import type { ConductorStepParts } from './OnboardingConductor'

/** Set once the phone has been offered, so setting up again goes straight past it. */
export const PHONE_STEP_KEY = 'cove.phoneOffered'

/**
 * Setting up's last step: Superagent on the phone. The app's download QR and link, then the
 * same pairing as Settings → Phone, in place, so the phone ends up connected rather than the
 * person being sent to Settings. Skip is one click and never blocks; Settings → Phone is
 * where it waits for anyone who skipped.
 */
export function usePhoneStep(onDone: () => void): ConductorStepParts {
  const [state, setState] = useState<CompanionState | null>(null)
  const [appQr, setAppQr] = useState('')
  const [pairQr, setPairQr] = useState<{ k: string; url: string } | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [startCount, setStartCount] = useState<number | null>(null)

  useEffect(() => {
    void window.cove.companionState().then((s) => {
      setState(s)
      setStartCount((n) => n ?? s.devices.length)
    })
    const off = window.cove.onCompanionState(setState)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    QRCode.toDataURL(IPHONE_APP_URL, { errorCorrectionLevel: 'M', margin: 1, width: 264 })
      .then(setAppQr)
      .catch(() => undefined)
    return () => {
      off()
      clearInterval(tick)
    }
  }, [])

  const pairing = state?.pairing
  const payload = pairing?.open ? pairing.payload : undefined
  useEffect(() => {
    if (!payload) return
    let alive = true
    QRCode.toDataURL(encodePayload(payload), { errorCorrectionLevel: 'M', margin: 1, width: 264 })
      .then((url) => alive && setPairQr({ k: payload.k, url }))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [payload])

  const paired =
    state && startCount !== null && state.devices.length > startCount
      ? state.devices[state.devices.length - 1]
      : null
  const request = pairing?.request ?? null
  const code = pairing?.code ?? ''
  const spaced = code ? `${code.slice(0, 3)} ${code.slice(3)}` : ''
  const secondsLeft =
    pairing?.open && pairing.expiresAt
      ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000))
      : 0
  const qrUrl = pairQr && payload && pairQr.k === payload.k ? pairQr.url : ''
  const open = !!pairing?.open && !paired

  const finish = (): void => {
    localStorage.setItem(PHONE_STEP_KEY, '1')
    // Leaving unpaired closes a pairing left open; the phone can pair later in Settings.
    if (open) window.cove.companionPairCancel()
    onDone()
  }
  const start = (): void => {
    setError('')
    window.cove.companionPairStart().catch((e: unknown) => {
      setError(e instanceof Error ? e.message : String(e))
    })
  }

  const body = (
    <div className="ob-text" data-testid="onboarding-phone" data-agent-off="">
      <p className="ob-kicker">Superagent on your phone</p>
      <h1>Follow your agents from your pocket</h1>
      <p className="ob-lede">
        The Superagent app for iPhone and iPad shows what your agents are doing and lets you answer
        them from anywhere. No account needed.
      </p>
      {paired ? (
        <div className="ob-phone-card" role="status" data-testid="onboarding-phone-paired">
          <div className="ob-phone-text">
            <strong>Paired with {paired.name}</strong>
            <span>It is connected and follows this computer from now on.</span>
          </div>
        </div>
      ) : open ? (
        <div className="ob-phone-card">
          {qrUrl ? (
            <img className="ob-phone-qr" src={qrUrl} alt="Pairing QR code" />
          ) : (
            <div className="ob-phone-qr" />
          )}
          <div className="ob-phone-text">
            {request ? (
              <>
                <strong>{request.device.name} wants to pair</strong>
                <span>Is this the code on your phone? If it is not, someone else is trying to pair.</span>
              </>
            ) : (
              <>
                <strong>Scan with the Superagent app</strong>
                <span>On your phone: Pair a Mac, then point the camera here.</span>
              </>
            )}
            <span className={`ob-phone-code ${request ? 'ask' : ''}`} aria-label="Pairing code">
              {spaced}
            </span>
            {!request && <span>Expires in {secondsLeft}s.</span>}
          </div>
        </div>
      ) : (
        <div className="ob-phone-card">
          {appQr ? (
            <img
              className="ob-phone-qr"
              src={appQr}
              alt="QR code to download Superagent for iPhone"
            />
          ) : (
            <div className="ob-phone-qr" />
          )}
          <div className="ob-phone-text">
            <strong>1. Get the app</strong>
            <span>Scan with your iPhone or iPad camera, or open the link there.</span>
            <a href={IPHONE_APP_URL} target="_blank" rel="noopener noreferrer">
              Superagent on TestFlight
            </a>
          </div>
        </div>
      )}
      {pairing?.conflict && !paired && (
        <p role="alert" className="cs-err">
          {PAIR_CONFLICT}
        </p>
      )}
      {error && (
        <p role="alert" className="cs-err">
          {error}
        </p>
      )}
      <p className="ob-note">
        {paired
          ? 'You can add more phones in Settings → Phone.'
          : 'Not now is fine: it waits in Settings → Phone.'}
      </p>
    </div>
  )

  return {
    body,
    primary: paired
      ? { label: 'Continue', onClick: finish, testId: 'onboarding-phone-continue' }
      : request
        ? {
            label: 'The codes match',
            // Return is for walking through setting up: approving a phone takes a click.
            clickOnly: true,
            onClick: () => window.cove.companionPairDecide(true),
            testId: 'onboarding-phone-accept'
          }
        : open
          ? {
              label: 'Waiting for your phone…',
              onClick: () => undefined,
              disabled: true,
              testId: 'onboarding-phone-waiting'
            }
          : { label: '2. I have it · Pair', onClick: start, testId: 'onboarding-phone-pair' },
    secondary: paired
      ? null
      : request
        ? { label: 'No, don’t pair', onClick: () => window.cove.companionPairDecide(false) }
        : open
          ? { label: 'Cancel pairing', onClick: () => window.cove.companionPairCancel() }
          : null,
    skip: finish
  }
}
