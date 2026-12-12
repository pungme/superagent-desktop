import { PLUS } from '../../shared/relay-usage'

/**
 * Starts a Stripe Checkout for this Mac and returns its URL (the caller opens it in
 * the browser). The verifier makes the session, so no Stripe key lives in the app.
 * Throws a message fit to show when Plus can't be started: never a silent no-op.
 */
export async function startPlusCheckout(
  machineId: string,
  fetchFn: typeof fetch = fetch,
  verifierUrl: string = PLUS.verifierUrl
): Promise<string> {
  if (!verifierUrl) throw new Error('Plus is not available yet.')
  const r = await fetchFn(`${verifierUrl.replace(/\/$/, '')}/stripe/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ machineId })
  })
  const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string }
  if (!r.ok || !j.url) throw new Error(j.error ?? `Couldn't start checkout (${r.status}).`)
  return j.url
}
