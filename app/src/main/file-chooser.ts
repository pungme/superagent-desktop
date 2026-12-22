/**
 * The file window a page asks for, caught before macOS shows it.
 *
 * A press on "Upload" often ends in a native open panel that no browser tool can
 * use: it sat over the page until a person closed it. While an agent is pressing
 * things on a page, the page's request is held here instead (CDP
 * `Page.setInterceptFileChooserDialog`), and browser_upload_file answers it.
 *
 * Only for a few seconds after the agent's own press: the person using the same
 * page gets their normal file window back.
 *
 * A frame from another site runs in its own process with its own CDP session, so
 * those are attached for the same few seconds. Nothing is run in them.
 */

export interface ChooserLink {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>
  on(listener: (method: string, params: Record<string, unknown>, sessionId?: string) => void): void
}

export interface PendingChooser {
  sessionId?: string
  /** Holds the input: many pages create one, press it and keep no reference. */
  objectId: string
  multiple: boolean
  /** Host of the frame it is in when that is another site than the page's, else ''. */
  foreign: string
}

/** How long after an agent's press a file window is taken to be its doing: as
 *  long as Chromium lets a page open one after a press. */
export const ARMED_MS = 5000
/** A page that will not answer must not hold up the press itself. */
const ARM_TIMEOUT_MS = 1500

/** Human checks and Google's sign-in look for remote control: left alone. */
const LEAVE_ALONE =
  /^https:\/\/([\w-]+\.)*(challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|accounts\.google\.com)\/|^https:\/\/www\.google\.com\/recaptcha\//

interface FrameTree {
  frame: { id: string; url: string; securityOrigin?: string }
  childFrames?: FrameTree[]
}

const find = (t: FrameTree, id: string): FrameTree['frame'] | undefined => {
  if (t.frame.id === id) return t.frame
  for (const c of t.childFrames ?? []) {
    const hit = find(c, id)
    if (hit) return hit
  }
  return undefined
}

/** What a frame is called when it is not the page's own site; '' when it is. */
export function foreignHost(
  top: { url: string; securityOrigin?: string },
  frame: { url: string; securityOrigin?: string } | undefined
): string {
  if (!frame) return 'unknown'
  const own = top.securityOrigin
  if (own && own !== '://' && own !== 'null' && frame.securityOrigin === own) return ''
  for (const u of [frame.securityOrigin, frame.url]) {
    try {
      const host = new URL(u ?? '').host
      if (host) return host
    } catch {
      // an opaque origin has no address of its own
    }
  }
  return 'unknown'
}

export class ChooserWatch {
  pending: PendingChooser | null = null
  private armed = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private children = new Set<string>()
  private setups = new Set<Promise<unknown>>()
  private opening: Promise<void> = Promise.resolve()

  constructor(
    private link: ChooserLink,
    /** A file window was asked for and held back. */
    private onOpen: (p: PendingChooser) => void
  ) {
    link.on((method, params, sessionId) => {
      if (method === 'Page.fileChooserOpened') this.opening = this.opened(params, sessionId)
      else if (method === 'Target.attachedToTarget') this.attached(params)
      else if (method === 'Target.detachedFromTarget') {
        const gone = String(params.sessionId ?? '')
        this.children.delete(gone)
        if (this.pending?.sessionId === gone) this.pending = null
      }
    })
  }

  private track(p: Promise<unknown>): void {
    const quiet = p.catch(() => {}).finally(() => this.setups.delete(quiet))
    this.setups.add(quiet)
  }

  private attached(params: Record<string, unknown>): void {
    if (!this.armed) return
    const info = params.targetInfo as { type?: string; url?: string } | undefined
    const id = String(params.sessionId ?? '')
    if (!id || info?.type !== 'iframe' || LEAVE_ALONE.test(info.url ?? '')) return
    this.children.add(id)
    this.track(this.catchIn(id))
  }

  private async catchIn(sessionId?: string): Promise<void> {
    await this.link.send('Page.enable', {}, sessionId)
    await this.link.send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId)
    // Frames inside it, in turn.
    await this.link.send(
      'Target.setAutoAttach',
      {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: 'iframe' }]
      },
      sessionId
    )
  }

  private async opened(params: Record<string, unknown>, sessionId?: string): Promise<void> {
    // Without an input there is nothing to hand files to (the page scripts turn
    // showOpenFilePicker into one, see page-scripts.ts).
    if (typeof params.backendNodeId !== 'number') return
    try {
      const { object } = (await this.link.send(
        'DOM.resolveNode',
        { backendNodeId: params.backendNodeId },
        sessionId
      )) as { object: { objectId?: string } }
      if (!object.objectId) return
      const top = ((await this.link.send('Page.getFrameTree')) as { frameTree: FrameTree })
        .frameTree
      const tree = sessionId
        ? ((await this.link.send('Page.getFrameTree', {}, sessionId)) as { frameTree: FrameTree })
            .frameTree
        : top
      this.pending = {
        sessionId,
        objectId: object.objectId,
        multiple: params.mode === 'selectMultiple',
        foreign: foreignHost(top.frame, find(tree, String(params.frameId)))
      }
      this.onOpen(this.pending)
    } catch {
      // The page moved on under it.
    }
  }

  /** Hold back file windows from now until a few seconds after the last call. */
  async arm(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.disarm(), ARMED_MS)
    this.timer.unref?.()
    if (!this.armed) {
      this.armed = true
      this.track(this.catchIn())
    }
    const all = (async () => {
      while (this.setups.size) await Promise.all([...this.setups])
    })()
    let t: ReturnType<typeof setTimeout> | undefined
    await Promise.race([all, new Promise((r) => (t = setTimeout(r, ARM_TIMEOUT_MS)))])
    clearTimeout(t)
  }

  /** The request being looked up right now, if any, is in `pending` after this. */
  settled(): Promise<void> {
    return this.opening
  }

  async disarm(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (!this.armed) return
    this.armed = false
    const off = (id?: string): Promise<unknown> =>
      this.link
        .send('Page.setInterceptFileChooserDialog', { enabled: false }, id)
        .catch(() => undefined)
    await Promise.all([off(), ...[...this.children].map(off)])
    // Letting go of a frame loses the input held in it: keep them until it is answered.
    if (this.pending?.sessionId || this.armed) return
    this.children.clear()
    await this.link
      .send('Target.setAutoAttach', {
        autoAttach: false,
        waitForDebuggerOnStart: false,
        flatten: true
      })
      .catch(() => undefined)
  }

  /** Hand the files to the input that asked. */
  async give(p: PendingChooser, files: string[]): Promise<void> {
    await this.link.send('DOM.setFileInputFiles', { files, objectId: p.objectId }, p.sessionId)
    if (this.pending === p) this.pending = null
  }
}
