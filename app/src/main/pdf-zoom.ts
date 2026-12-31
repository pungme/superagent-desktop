import type { WebContents, WebFrameMain } from 'electron'

/**
 * Zoom of an opened PDF. Chromium draws it in a page of its own (its built-in viewer), which the page zoom does not
 * reach, so the toolbar's buttons call the viewer's own zoom. Only fixed words go in, only into that viewer, and only
 * from the person's zoom buttons and keys. A viewer without these functions (a later Electron): not `ready`, and the
 * toolbar shows no zoom there.
 */
const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'
const DO = { in: 'p.zoomIn()', out: 'p.zoomOut()', reset: 'p.fitToWidth()', ready: '' } as const
const READY_TRIES = 25
const WORLD = 1002

function viewerOf(wc: WebContents): WebFrameMain | undefined {
  // Asked only of a page that is itself a PDF (isPdfPage), so this is its viewer, not one a site shows in a frame.
  return wc.mainFrame.framesInSubtree.find((f) => f.url === VIEWER)
}

export async function pdfZoom(wc: WebContents, action: keyof typeof DO): Promise<boolean> {
  if (wc.isDestroyed()) return false
  try {
    const done: unknown = await viewerOf(wc)?.executeJavaScript(
      `(() => { const p = document.querySelector('pdf-viewer')?.viewport
        if (!p || ![p.zoomIn, p.zoomOut, p.fitToWidth].every((f) => typeof f === 'function')) return false
        ${DO[action]}; return true })()`
    )
    return done === true
  } catch {
    return false
  }
}

/** Is the page a PDF? Asked in a world of our own, which no page's script can change. */
export async function isPdfPage(wc: WebContents): Promise<boolean> {
  try {
    return (await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: 'document.contentType' }])) === 'application/pdf'
  } catch {
    return false
  }
}

/** The viewer starts a moment after its page. False: it never came, or cannot be zoomed. */
export async function pdfZoomReady(wc: WebContents, still: () => boolean): Promise<boolean> {
  for (let i = 0; i < READY_TRIES && still(); i++) {
    if (await pdfZoom(wc, 'ready')) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}
