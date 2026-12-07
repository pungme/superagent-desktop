/**
 * The words in a picture the person sent, read on this Mac with Apple's Vision (through JXA, so no
 * helper to build): Superagent's spawn check looks for an agent's number or title in a screenshot
 * of its card or pane (shared/route-match.ts). Local only, never sent anywhere; ~0.4 s a picture,
 * at most 3 pictures, cached by path and size.
 */
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'

const SCRIPT = `
ObjC.import('Vision');
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $({}));
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 1;
  req.usesLanguageCorrection = false;
  handler.performRequestsError($([req]), null);
  const out = [];
  const res = req.results;
  for (let i = 0; i < res.count; i++) {
    const c = res.objectAtIndex(i).topCandidates(1);
    if (c.count) out.push(c.objectAtIndex(0).string.js);
  }
  return out.join('\\n');
}
`

const cache = new Map<string, string>()

function readOne(path: string): Promise<string> {
  let key: string
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return Promise.resolve('')
    key = `${path}:${st.size}:${st.mtimeMs}`
  } catch {
    return Promise.resolve('')
  }
  const hit = cache.get(key)
  if (hit !== undefined) return Promise.resolve(hit)
  if (process.platform !== 'darwin') return Promise.resolve('')
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', SCRIPT, path],
      { timeout: 6000 },
      (err, out) => {
        const text = err ? '' : String(out ?? '').trim()
        if (cache.size > 200) cache.clear()
        cache.set(key, text)
        resolve(text)
      }
    )
  })
}

/** The text of each picture (empty for one that could not be read). */
export async function screenText(paths: readonly string[]): Promise<string[]> {
  return Promise.all(paths.slice(0, 3).map((p) => readOne(p)))
}
