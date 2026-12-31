import { expect, it, vi } from 'vitest'

/** The Watch check with Windows' own path rules (CI on 9879f9bb: a write into .git/HEAD was not seen there). */
vi.mock('path', async (real) => {
  const { win32 } = (await real()) as typeof import('path')
  return { ...win32, default: win32 }
})
import { slashed, watchActIn, type ActEnv } from './watch-acts'

const files: Record<string, { text: string; fresh?: boolean }> = {
  'C:/p/package.json': { text: JSON.stringify({ scripts: { test: 'vitest run', out: 'vercel --prod' } }) },
  'C:/p/README.md': { text: 'hello' },
  'C:/p/app/go.sh': { text: 'git push origin main', fresh: true },
  'C:/p/app/fine.sh': { text: 'npm test', fresh: true }
}
const env = (branch: string): ActEnv => ({ dir: 'C:\\p', read: (p) => files[p] ?? null, branch: () => branch })
const act = (c: string, branch = 'feature'): string | null => watchActIn(c, env(branch), { HOME: slashed('C:\\Users\\x') })

it.each([
  // Into git's own files, with either separator, quoted, bare, whole or mixed.
  'echo "ref: refs/heads/main" > .git/HEAD && git push', String.raw`echo "ref: refs/heads/main" > ".git\HEAD" && git push`,
  String.raw`echo "ref: refs/heads/main" > .git\HEAD && git push`, String.raw`echo x > .\.git\HEAD; git push`,
  String.raw`cp a 'C:\p\.git\HEAD' && git push`, String.raw`cp a C:\p\.git\HEAD && git push`, 'cp a C:/p/.git/HEAD && git push',
  String.raw`echo x | tee "C:\p/.git\worktrees\w/HEAD" && git push`, String.raw`echo x > "$ROOT\.git\HEAD" && git push`,
  String.raw`cd .git && echo x > HEAD && cd .. && git push`, String.raw`git checkout feature && echo x > .git\HEAD && git push`,
  // Scripts and programs by their path.
  'cd app && bash go.sh', 'bash C:/p/app/go.sh', String.raw`bash "app\go.sh"`, String.raw`bash app\go.sh`, String.raw`bash "C:\p\app\go.sh"`,
  String.raw`"node_modules\.bin\vercel" --prod`, String.raw`node_modules\.bin\vercel --prod`, String.raw`.\scripts\deploy.ps1`,
  // In bash this names no file there is, in PowerShell it does: it cannot be told, so it asks.
  String.raw`bash app\fine.sh`,
  'npm run out', 'bash $HOME/x.sh', String.raw`cd "C:\p" && npm run out`
])('asks: %s', (c) => expect(act(c)).toBeTruthy())
it('a file checked out is no branch, by either separator', () => {
  for (const f of ['README.md', '"C:\\p\\README.md"', '.\\README.md']) expect(act(`git checkout ${f} && git push`, 'main'), f).toBeTruthy()
})
it.each([
  'npm test', 'cd app && npm test', 'git push', 'echo x > notes.txt && git push', String.raw`echo x > .git\info\exclude && git push`,
  'echo x > .gitignore && git push', String.raw`bash "app\fine.sh"`, String.raw`grep -E "\bfoo\b" a.ts && git push`,
  String.raw`cd "C:\p\app" && npm test`
])('leaves alone: %s', (c) => expect(act(c)).toBeNull())
