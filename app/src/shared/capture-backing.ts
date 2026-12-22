/**
 * An opaque backing behind the Mac window's see-through sidebar, for test runs only.
 *
 * On a Mac the sidebar is transparent over the window's vibrancy (main/index.ts windowChrome), and
 * its selected row (`--active`), the dock and badges are translucent fills drawn on top. The screen
 * composites them over the vibrancy, but a capture of the page (Playwright's screenshot, every e2e
 * and real-data spec) cannot see the vibrancy: the sidebar comes out as alpha 0 and a selected row as
 * white at 12% alpha. A viewer that ignores alpha (the image input agents and the Conductor read, many
 * thumbnailers) then shows a black sidebar with solid white bars and a yellow blob for "2 need you"
 * (2026-12-22, dark mode; light the same in principle). So a test run paints the sidebar's own tone
 * underneath, the same tones the Windows / Linux frame uses, and captures match what the screen shows.
 * The person's real window keeps its vibrancy.
 */
export const CAPTURE_BACKING_CSS = `
html, body { background: #17181c !important; }
:root[data-theme='light'], :root[data-theme='light'] body { background: #f3f3f5 !important; }
`

/** A run that only tests or captures the app: a seeded or copied user-data folder, or an e2e switch. */
export function isTestRun(env: Record<string, string | undefined>): boolean {
  if (env.COVE_USER_DATA || env.COVE_PERF_DATA) return true
  return Object.keys(env).some((k) => k.startsWith('COVE_E2E_') && !!env[k])
}

/** Whether the window gets the backing: only on a Mac (elsewhere the frame is already solid) in a test run. */
export function wantsCaptureBacking(
  platform: string,
  env: Record<string, string | undefined>
): boolean {
  return platform === 'darwin' && isTestRun(env)
}
