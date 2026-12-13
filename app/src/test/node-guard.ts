// better-sqlite3 (and the other native modules these tests load) need Node >= 22. On an older Node the
// addon does not fail to load, it SEGFAULTS in napi_module_register_by_symbol: every vitest worker that
// imports it crashes and macOS writes a crash report for each (23 of them on 2026-12-13, which kept
// ReportCrashService at full CPU for minutes). Stop the whole run here, before any worker starts.
export default function setup(): void {
  const major = parseInt(process.versions.node.split('.')[0], 10)
  if (major < 22) {
    throw new Error(
      `These tests need Node 22 or newer (this is ${process.versions.node}): the native modules crash older Node and ` +
        `macOS logs a crash report for every worker. Use \`source ~/.nvm/nvm.sh\` or a Node 22+ tarball.`
    )
  }
}
