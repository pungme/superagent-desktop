import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { pdfZoom, pdfZoomReady } from './pdf-zoom'

const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'
function page(frame: { url?: string; answer?: unknown }): { wc: WebContents; ran: ReturnType<typeof vi.fn> } {
  const ran = vi.fn(async () => (frame.answer instanceof Error ? Promise.reject(frame.answer) : frame.answer))
  const main: Record<string, unknown> = { url: 'file:///a.pdf' }
  const viewer = { url: frame.url ?? VIEWER, executeJavaScript: ran }
  main.framesInSubtree = [main, viewer]
  return { wc: { isDestroyed: () => false, mainFrame: main } as unknown as WebContents, ran }
}

describe("a PDF's zoom", () => {
  it("calls the viewer's own zoom, and says whether it could", async () => {
    const { wc, ran } = page({ answer: true })
    expect(await pdfZoom(wc, 'in')).toBe(true)
    expect(String(ran.mock.calls[0])).toContain('p.zoomIn()')
    expect(await pdfZoom(page({ answer: false }).wc, 'in')).toBe(false)
    expect(await pdfZoom(page({ answer: new Error('gone') }).wc, 'in')).toBe(false)
  })
  it('runs in no other page', async () => {
    for (const url of ['https://site.example/index.html', `${VIEWER}.site.example`, 'file:///a.pdf']) {
      const { wc, ran } = page({ url, answer: true })
      expect(await pdfZoom(wc, 'in')).toBe(false)
      expect(ran).not.toHaveBeenCalled()
    }
  })
  it('gives up on a viewer that cannot be zoomed, and when the page has moved on', async () => {
    vi.useFakeTimers()
    const never = pdfZoomReady(page({ answer: false }).wc, () => true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await never).toBe(false)
    expect(await pdfZoomReady(page({ answer: true }).wc, () => false)).toBe(false)
    vi.useRealTimers()
  })
})
