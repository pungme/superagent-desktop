export interface HttpChallenge {
  isProxy: boolean
  host: string
  port: number
  realm: string
  scheme: string
}
export interface HttpPrompt {
  origin: string
  proxy: boolean
  insecure: boolean
  key: string
}
/** Chromium suppresses cross-origin subresource prompts. Realm is intentionally never displayed. */
export function httpPrompt(url: string, top: string, auth: HttpChallenge): HttpPrompt | null {
  try {
    const request = new URL(url),
      page = new URL(top)
    if (!['http:', 'https:'].includes(request.protocol)) return null
    if (!auth.isProxy && request.origin !== page.origin) return null
    const host =
      auth.host.includes(':') && !auth.host.startsWith('[') ? `[${auth.host}]` : auth.host
    if (
      auth.isProxy &&
      (!host ||
        /[\s/@?#\\]/.test(host) ||
        !Number.isInteger(auth.port) ||
        auth.port < 1 ||
        auth.port > 65535)
    )
      return null
    const origin = auth.isProxy ? `${host}:${auth.port}` : request.origin
    return {
      origin,
      proxy: auth.isProxy,
      insecure: auth.isProxy || request.protocol !== 'https:',
      key: JSON.stringify([auth.isProxy, origin, auth.scheme.toLowerCase(), auth.realm])
    }
  } catch {
    return null
  }
}
