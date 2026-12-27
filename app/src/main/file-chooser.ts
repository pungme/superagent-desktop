/**
 * The file window a page asks for, caught before macOS shows it.
 *
 * A press on "Upload" often ends in a native open panel that no browser tool can
 * use: it sat over the page until a person closed it. While an agent is pressing
 * things on a page, the page's request is held here instead (CDP
 * `Page.setInterceptFileChooserDialog`), and browser_upload_file answers it.
 *
 * Only for a few seconds after the agent's own press, and never for a person's:
 * any press or key the agent did not send itself (`saw`) ends the holding at once,
 * nothing is held within PERSON_MS of one, and a request that was caught all the
 * same is handed back by asking for the window again.
 *
 * In the built-in pane those presses come from the app (keyboard-owner.ts). In the
 * person's own browser nothing outside the page can tell, so while file windows are
 * held a listener sits in a script world of its own that pages cannot see.
 *
 * A frame from another site runs in its own process with its own CDP session, so
 * those are attached for the same few seconds.
 */

import type { InputKind } from './keyboard-owner'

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
/** A file window this soon after the person's press is theirs: as long as a page may open one. */
export const PERSON_MS = 5000
/** The agent's own press is heard of within this of being answered, or never. */
const OWN_MS = 300
const WORLD = 'superagent-input'
const HEARD = '__superagentHeard'
const LISTEN_JS = `if (!globalThis.__on) { globalThis.__on = true;
  for (const k of ['pointerdown', 'pointerup', 'keydown', 'keyup'])
    addEventListener(k, (e) => { if (e.isTrusted) ${HEARD}(k) }, true) }`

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
  /** Frames from other sites, frame id to session: the parent page does not say where they are from. */
  private frames = new Map<string, string>()
  private scripts = new Map<string, string>()
  private expected: { kind: InputKind }[] = []
  /** When a person last pressed something in this page. */
  personAt = -Infinity
  private setups = new Set<Promise<unknown>>()
  private opening: Promise<void> = Promise.resolve()

  constructor(
    private link: ChooserLink,
    /** A file window was asked for and held back. */
    private onOpen: (p: PendingChooser) => void,
    /** Listen for presses in the page itself: nothing else tells of them. */
    private listen = false
  ) {
    link.on((method, params, sessionId) => {
      if (method === 'Runtime.bindingCalled' && params.name === HEARD)
        this.saw(params.payload as InputKind)
      else if (method === 'Page.fileChooserOpened') this.opening = this.opened(params, sessionId)
      else if (method === 'Target.attachedToTarget') this.attached(params)
      else if (method === 'Target.detachedFromTarget') {
        const gone = String(params.sessionId ?? '')
        this.children.delete(gone)
        this.scripts.delete(gone)
        for (const [id, f] of this.frames) if (f === gone) this.frames.delete(id)
        if (this.pending?.sessionId === gone) this.pending = null
      }
    })
  }

  /** A press or key reached the page. Not one the agent has just sent: the person's. */
  saw(kind: InputKind): void {
    const own = this.expected.findIndex((e) => e.kind === kind)
    if (own >= 0) this.expected.splice(own, 1)
    else {
      this.personAt = Date.now()
      void this.disarm()
    }
  }

  /** The agent is about to send these; call what comes back once they are answered. */
  expect(kinds: InputKind[]): () => void {
    const mine = kinds.map((kind) => ({ kind }))
    this.expected.push(...mine)
    return () => {
      const t = setTimeout(() => {
        this.expected = this.expected.filter((e) => !mine.includes(e))
      }, OWN_MS)
      t.unref?.()
    }
  }

  /** A file window asked for now could be the person's doing. */
  get personActing(): boolean {
    return Date.now() - this.personAt < PERSON_MS
  }

  private track(p: Promise<unknown>): void {
    const quiet = p.catch(() => {}).finally(() => this.setups.delete(quiet))
    this.setups.add(quiet)
  }

  private attached(params: Record<string, unknown>): void {
    if (!this.armed) return
    const info = params.targetInfo as { type?: string; url?: string; targetId?: string } | undefined
    const id = String(params.sessionId ?? '')
    if (id && info?.targetId) this.frames.set(info.targetId, id)
    if (!id || info?.type !== 'iframe' || LEAVE_ALONE.test(info.url ?? '')) return
    this.children.add(id)
    this.track(this.catchIn(id))
  }

  private async catchIn(sessionId?: string): Promise<void> {
    await this.link.send('Page.enable', {}, sessionId)
    // Listening before holding: a press in between is heard.
    if (this.listen && !this.scripts.has(sessionId ?? '')) {
      if (sessionId) await this.link.send('Runtime.enable', {}, sessionId)
      await this.link.send(
        'Runtime.addBinding',
        { name: HEARD, executionContextName: WORLD },
        sessionId
      )
      const { identifier } = (await this.link.send(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: LISTEN_JS, worldName: WORLD, runImmediately: true },
        sessionId
      )) as { identifier: string }
      this.scripts.set(sessionId ?? '', identifier)
    }
    // A press ended it meanwhile.
    if (!this.armed) return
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
      if (this.personActing) return await this.handBack(object.objectId, sessionId)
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

  /** The person's own request, caught before the holding was off: ask for their window again. */
  private async handBack(objectId: string, sessionId?: string): Promise<void> {
    await this.disarm()
    await this.link.send(
      'Runtime.callFunctionOn',
      { objectId, functionDeclaration: 'function () { this.click() }', userGesture: true },
      sessionId
    )
  }

  /**
   * Hold back file windows from now until a few seconds after the last call. Not while one could
   * be the person's: false then.
   */
  async arm(): Promise<boolean> {
    if (this.personActing) return false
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
    return this.armed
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
    if (this.armed) return
    for (const [id, identifier] of this.scripts)
      void this.link
        .send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, id || undefined)
        .catch(() => undefined)
    this.scripts.clear()
    // Letting go of a frame loses the input held in it: keep them until it is answered.
    if (this.pending?.sessionId || this.armed) return
    this.children.clear()
    this.frames.clear()
    await this.link
      .send('Target.setAutoAttach', {
        autoAttach: false,
        waitForDebuggerOnStart: false,
        flatten: true
      })
      .catch(() => undefined)
  }

  /**
   * Whose document is at a point of the page: '' for the page's own site, else the host of the
   * frame there. Asked of the browser, not of the page.
   */
  async siteAt(x: number, y: number): Promise<string> {
    const { frameTree: tree } = (await this.link.send('Page.getFrameTree')) as {
      frameTree: FrameTree
    }
    const { cssVisualViewport: v } = (await this.link.send('Page.getLayoutMetrics')) as {
      cssVisualViewport: { pageX: number; pageY: number }
    }
    const hit = (await this.link.send('DOM.getNodeForLocation', {
      x: Math.round(x + v.pageX),
      y: Math.round(y + v.pageY)
    })) as { backendNodeId: number; frameId: string }
    const { node } = (await this.link.send('DOM.describeNode', {
      backendNodeId: hit.backendNodeId
    })) as { node: { nodeName: string; frameId?: string } }
    const holds = /^(I?FRAME|OBJECT|EMBED|FENCEDFRAME)$/i.test(node.nodeName) && node.frameId
    const id = holds || hit.frameId
    const here = find(tree, id)
    if (here) return foreignHost(tree.frame, here)
    const other = this.frames.get(id)
    if (!other) return 'unknown'
    // Asked again: a frame may have moved on since it was attached.
    const theirs = (await this.link.send('Page.getFrameTree', {}, other)) as {
      frameTree: FrameTree
    }
    return foreignHost(tree.frame, theirs.frameTree.frame)
  }

  /** Hand the files to the input that asked. */
  async give(p: PendingChooser, files: string[]): Promise<void> {
    await this.link.send('DOM.setFileInputFiles', { files, objectId: p.objectId }, p.sessionId)
    if (this.pending === p) this.pending = null
  }
}
