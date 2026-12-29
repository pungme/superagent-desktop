import { dialog, type BrowserWindow, type WebContents } from 'electron'

const PICTURES = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'svg', 'bmp', 'avif']

/** The file types an `accept` names, or none when it names something we cannot tell. */
export function acceptedTypes(accept: string): string[] {
  const out: string[] = []
  for (const a of accept
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)) {
    if (/^\.[a-z0-9]{1,12}$/.test(a)) out.push(a.slice(1))
    else if (a === 'image/*') out.push(...PICTURES)
    else return []
  }
  return [...new Set(out)]
}

/**
 * A page of an app asks for a file: the Mac's own window, on the app's window, and the page gets
 * only what the person picks there. `on` says which window, or null when the app is not on screen;
 * then nothing is shown.
 */
export function pickForPage(wc: WebContents, on: () => BrowserWindow | null): void {
  let busy = false
  wc.debugger.on(
    'message',
    (_e, method, params: { mode?: string; backendNodeId?: number }, sessionId) => {
      if (method !== 'Page.fileChooserOpened' || !params.backendNodeId || busy) return
      const window = on()
      if (!window) return
      busy = true
      const { backendNodeId, mode } = params
      const send = (m: string, p: object): Promise<{ node?: { attributes?: string[] } }> =>
        wc.debugger.sendCommand(m, p, sessionId || undefined)
      void (async () => {
        const { node } = await send('DOM.describeNode', { backendNodeId })
        const flat: string[] = node?.attributes ?? []
        const at = flat.findIndex((k, i) => i % 2 === 0 && k === 'accept')
        const extensions = acceptedTypes(at < 0 ? '' : flat[at + 1])
        const { filePaths } = await dialog.showOpenDialog(window, {
          properties: mode === 'selectMultiple' ? ['openFile', 'multiSelections'] : ['openFile'],
          ...(extensions.length ? { filters: [{ name: 'Files', extensions }] } : {})
        })
        if (filePaths.length && !wc.isDestroyed())
          await send('DOM.setFileInputFiles', { files: filePaths, backendNodeId })
      })()
        .catch(() => undefined)
        .finally(() => (busy = false))
    }
  )
}
