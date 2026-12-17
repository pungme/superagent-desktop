/**
 * The Dot (menu-bar icon and panel, hold-to-talk, its Settings group) and the
 * computer use it brings are in the beta channel only. A stable build
 * ("2.1.23") has none of it; a beta ("2.1.23-beta.1") has all of it. Tests
 * that are about the Dot set COVE_E2E_DOT=1, which counts as a beta.
 */
export function dotAvailableFor(version: string | null | undefined, e2eDot?: string): boolean {
  return e2eDot === '1' || /-beta\b/i.test(version ?? '')
}
