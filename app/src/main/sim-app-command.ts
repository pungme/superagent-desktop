import { execFile } from 'child_process'

/** A bounded child, killed on handoff. No shell, paths, files or real-device commands. */
export function appCleanupCommand(file: string, args: string[], signal: AbortSignal, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('device claimed')); return }
    const child = execFile(file, args, {
      signal, killSignal: 'SIGKILL', timeout: 5_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'
    }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(input)
  })
}

export async function appCleanupSimctl(args: string[], signal: AbortSignal): Promise<string> {
  const output = await appCleanupCommand('/usr/bin/xcrun', ['simctl', ...args], signal)
  // listapps returns an OpenStep plist, not JSON (there is no --json option).
  return args[0] === 'listapps'
    ? appCleanupCommand('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], signal, output)
    : output
}
