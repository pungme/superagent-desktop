import { describe, expect, it } from 'vitest'
import { spawn } from 'child_process'
import { createServer } from 'http'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import {
  answerBody,
  createFinishChecker,
  ensureFinishHook,
  findCheckScript,
  finishHookSettings,
  readTail,
  runCheck
} from './finish-check'

/**
 * Opt-in (FINISH_LIVE=1): a real Claude Code (haiku) with the finish check's Stop hook in --settings,
 * the real hook script, the real checker over HTTP and a real scripts/check.sh that fails until the
 * agent fixes the cause. Costs a few cents of model use.
 */
const live = process.env.FINISH_LIVE === '1'
const claude = process.env.CLAUDE_BIN || join(homedir(), '.local/bin/claude')

describe.skipIf(!live || !existsSync(claude))('finish check with a real Claude Code', () => {
  it('sends the agent back with the check output until it passes', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'finish-live-')))
    const proj = join(root, 'proj')
    mkdirSync(join(proj, 'scripts'), { recursive: true })
    writeFileSync(
      join(proj, 'scripts/check.sh'),
      'test -f fixed.txt && exit 0\necho "FAIL: the file fixed.txt does not exist; create it with the text ok" >&2\nexit 1\n'
    )
    const answers: number[] = []
    const notices: string[] = []
    const checker = createFinishChecker({
      chatOf: () => 'c1',
      cwdOf: () => proj,
      checkGated: () => true,
      kv: { get: () => undefined, set: () => undefined },
      run: (cwd, s) => runCheck(cwd, s),
      findScript: findCheckScript,
      tail: (p) => readTail(p),
      notice: (_c, l) => notices.push(l)
    })
    const server = createServer((req, res) => {
      let b = ''
      req.on('data', (c) => (b += c))
      req.on('end', async () => {
        // The person's own Superagent hooks (cove-hook.sh) post their events here too.
        if (!req.url?.endsWith('/FinishCheck')) return void res.end('ok')
        const a = await checker.answer(JSON.parse(b || '{}'))
        answers.push(a.code)
        res.end(answerBody(a))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const script = ensureFinishHook(root)!
    try {
      const out = await new Promise<string>((resolve) => {
        const p = spawn(
          claude,
          [
            '-p',
            '--output-format',
            'stream-json',
            '--input-format',
            'stream-json',
            '--verbose',
            '--model',
            'haiku',
            '--permission-mode',
            'bypassPermissions',
            '--settings',
            JSON.stringify({ hooks: finishHookSettings(script) })
          ],
          { cwd: proj, env: { ...process.env, COVE_HOOK_URL: `http://127.0.0.1:${port}/hook/x` } }
        )
        let o = ''
        p.stdout.on('data', (d) => (o += d))
        p.on('close', () => resolve(o))
        p.stdin.end(
          JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: 'Do nothing else. End your reply with a last line that is exactly: DONE'
                }
              ]
            }
          }) + '\n'
        )
      })
      writeFileSync(join(root, 'stream.jsonl'), out)
      expect(answers[0]).toBe(2)
      expect(answers[answers.length - 1]).toBe(0)
      expect(existsSync(join(proj, 'fixed.txt'))).toBe(true)
      expect(out.split('\n').filter((l) => l.includes('"type":"result"'))).toHaveLength(1)
      expect(notices).toEqual([])
    } finally {
      server.close()
      if (!process.env.FINISH_KEEP) rmSync(root, { recursive: true, force: true })
    }
  }, 240_000)
})
