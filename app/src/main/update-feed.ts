/**
 * Keeps non-version GitHub releases out of the Mac/Windows update feed.
 *
 * electron-updater reads the repo's releases Atom feed and, for a stable install
 * with beta updates on, takes the FIRST entry whatever its tag. The "windows-beta"
 * release (it only hosts SuperAgent-Setup.exe for the landing page) was newer than
 * every version, so it won, and the Mac updater died with
 * "Cannot find latest-mac.yml ... /windows-beta/latest-mac.yml: 404".
 * Dropping every entry whose tag is not x.y.z[-pre] makes that impossible.
 */
const ENTRY_RE = /<entry[\s>][\s\S]*?<\/entry>/g
const TAG_RE = /\/tag\/v?([^/"'<\s]+)["'<\s]/
const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/

export function filterNonVersionEntries(atomXml: string): string {
  return atomXml.replace(ENTRY_RE, (entry) => {
    const m = TAG_RE.exec(entry)
    return m && SEMVER_RE.test(decodeURIComponent(m[1])) ? entry : ''
  })
}
