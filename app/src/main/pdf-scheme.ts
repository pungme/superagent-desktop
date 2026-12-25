import { protocol } from 'electron'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { APP_SCHEME } from '../shared/user-apps'

/**
 * `cove-pdf://<token>/<file name>.pdf`: how the PDF modal shows a file. Chromium's PDF
 * viewer names the document after the last part of its address, and a blob's address is a
 * random id, so the viewer's toolbar read "5d515631-…". Here the address ends in the real
 * name. The window never gets a path: it asks main for an address (`pdfViewUrl`), main keeps
 * token → file and serves only those, so the page cannot read any other file through it.
 */
export const PDF_SCHEME = 'cove-pdf'

const files = new Map<string, string>()
const KEEP = 24

/**
 * Before the app is ready. Electron takes this list once, so every scheme of ours is in it: the
 * PDF viewer's and the one apps made here are served from (answered only inside an app's own
 * session, main/user-app-view.ts).
 */
export function registerPdfScheme(): void {
  const privileges = { standard: true, secure: true, supportFetchAPI: true }
  protocol.registerSchemesAsPrivileged([
    { scheme: PDF_SCHEME, privileges },
    // An app's page has no origin (sandboxed), so it asks for its own modules and data as a stranger.
    { scheme: APP_SCHEME, privileges: { ...privileges, corsEnabled: true } }
  ])
}

/** An address for this file that the viewer can load (its name last). */
export function pdfViewUrl(abs: string): string {
  const token = randomUUID()
  files.set(token, abs)
  while (files.size > KEEP) files.delete(files.keys().next().value as string)
  return `${PDF_SCHEME}://${token}/${encodeURIComponent(basename(abs))}`
}

/** After the app is ready. */
export function handlePdfScheme(): void {
  protocol.handle(PDF_SCHEME, (req) => {
    const abs = files.get(new URL(req.url).hostname)
    if (!abs) return new Response('Not found', { status: 404 })
    try {
      return new Response(new Uint8Array(readFileSync(abs)), {
        headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline' }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
