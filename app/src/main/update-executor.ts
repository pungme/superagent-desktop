import { net, session, type AuthInfo, type Session } from 'electron'
import { ElectronHttpExecutor, type LoginCallback } from 'electron-updater/out/electronHttpExecutor'

export const UPDATE_REOPEN_MESSAGE =
  'The update service stopped responding. Quit and reopen Superagent, then check for updates.'

export function isUpdateSessionError(error: unknown): boolean {
  return String((error as Error)?.message ?? error).includes('net::ERR_FAILED')
}

let partition = 0

/** A crashed Chromium network service leaves the updater's in-memory partition unusable.
 * Closing connections (even on that partition) does not repair it. Keep the executor
 * object so existing providers use it, but replace its session and retry once.
 * Downloads still go through electron-updater's redirects, cancellation and hashes.
 */
export class RecoveringUpdateExecutor extends ElectronHttpExecutor {
  private updaterSession: Session | undefined
  private readonly open = new Set<Electron.ClientRequest>()

  constructor(private readonly onLogin: (auth: AuthInfo, callback: LoginCallback) => void) {
    super()
  }

  /** End every request in flight with this error: a silent server ends nothing by itself
   * (the library's time limit hangs on a `socket` event Electron does not send). */
  abortAll(reason: Error): void {
    for (const request of this.open) {
      request.abort()
      // `abort` alone settles no promise: the library listens for `error`.
      request.emit('error', reason)
    }
    this.open.clear()
  }

  /** Forget what is left: a redirected request or an unread error answer never says `end`. */
  release(): void {
    this.open.clear()
  }

  private getSession(): Session {
    return (this.updaterSession ??= session.fromPartition(`superagent-updater-${++partition}`, {
      cache: false
    }))
  }

  private async recover<T>(operation: () => Promise<T>): Promise<T> {
    const used = this.getSession()
    try {
      return await operation()
    } catch (error) {
      if (!isUpdateSessionError(error)) throw error
      // Concurrent failures share the replacement instead of invalidating one another.
      if (this.updaterSession === used) this.updaterSession = undefined
      this.getSession()
      return operation()
    }
  }

  override createRequest(
    options: Parameters<ElectronHttpExecutor['createRequest']>[0],
    callback: Parameters<ElectronHttpExecutor['createRequest']>[1]
  ): Electron.ClientRequest {
    // Same Host handling and proxy-login forwarding as ElectronHttpExecutor.
    const headers = options.headers ? { ...options.headers } : undefined
    const host = headers?.Host
    if (host) delete headers.Host
    const request = net.request({
      ...options,
      ...(host ? { host } : {}),
      headers,
      session: this.getSession()
    })
    // Kept until its answer has ended: Electron sends `close` as soon as the request is written,
    // long before a server that says nothing is done with it.
    this.open.add(request)
    request.on('error', () => this.open.delete(request))
    // On a redirect the library mostly aborts this one and makes another. Not on `redirect` itself:
    // the differential download follows it on the same request, which must stay.
    request.on('abort', () => this.open.delete(request))
    request.on('response', (response) => response.on('end', () => this.open.delete(request)))
    request.on('response', callback)
    request.on('login', this.onLogin)
    return request
  }

  override request(...args: Parameters<ElectronHttpExecutor['request']>): Promise<string | null> {
    return this.recover(() => super.request(...args))
  }

  override download(...args: Parameters<ElectronHttpExecutor['download']>): Promise<string> {
    return this.recover(() => super.download(...args))
  }

  override downloadToBuffer(
    ...args: Parameters<ElectronHttpExecutor['downloadToBuffer']>
  ): Promise<Buffer> {
    return this.recover(() => super.downloadToBuffer(...args))
  }
}
