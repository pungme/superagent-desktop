import { describe, expect, it } from 'vitest'
import { describeApproval, describeShell, shortPath } from './approval-words'

const ROOT = '/Users/me/HOBBY/superagent/.worktrees/wt-abc/superagent-desktop'

describe('describeShell', () => {
  it('skips nvm setup and cd, and says what a python heredoc is', () => {
    const script = [
      'export NVM_DIR="$HOME/.nvm"',
      '[ -s "$NVM_DIR/nvm.sh" ] && \\. "$NVM_DIR/nvm.sh"',
      'nvm use 22 >/dev/null',
      `cd ${ROOT}/app`,
      "python3 - <<'EOF'",
      'import json, sys',
      'rm -rf / # not a command, only text in the script',
      'print(json.dumps({"ok": True}))',
      'EOF'
    ].join('\n')
    const r = describeShell(script, ROOT)
    expect(r.line).toBe('Wants to run a Python script')
    expect(r.command).toBe(script)
    expect(r.risk).toBeUndefined()
  })

  it('counts what follows a heredoc', () => {
    const r = describeShell(
      "source ~/.nvm/nvm.sh >/dev/null 2>&1; python3 - <<'E'\nimport json\nprint(json.dumps({'a': 1}))\nE\nnpm run typecheck"
    )
    expect(r.line).toBe('Wants to run a Python script and 1 more')
    expect(describeShell('make deploy').risk).toBe('publishes')
  })

  it('names the first real command of a source-nvm one-liner', () => {
    const r = describeShell('source ~/.nvm/nvm.sh && cd app && npm run typecheck 2>&1 | tail -20')
    expect(r.line).toBe('Wants to run: npm run typecheck 2>&1')
    expect(r.risk).toBeUndefined()
  })

  it('says git status plainly', () => {
    expect(describeShell('git status').line).toBe('Wants to run: git status')
    expect(describeShell(`cd ${ROOT} && git status --short`).line).toBe(
      'Wants to run: git status --short'
    )
  })

  it('leads with the commit, not the look before it, and counts the rest', () => {
    const r = describeShell(
      'git status --short && git add -A && git commit -m "Fix the header" && git push origin main'
    )
    expect(r.line).toBe('Wants to run: git add -A and 3 more')
    expect(r.risk).toBe('pushes')
  })

  it('marks force pushes, hard resets and sudo', () => {
    expect(describeShell('git push --force origin main').risk).toBe('force push')
    expect(describeShell('git push -f').risk).toBe('force push')
    expect(describeShell('git push origin +main').risk).toBe('force push')
    expect(describeShell('git fetch && git reset --hard origin/main').risk).toBe('hard reset')
    expect(describeShell('sudo npm i -g pnpm').risk).toBe('runs as administrator')
    expect(describeShell('sudo npm i -g pnpm').line).toBe('Wants to run: npm i -g pnpm')
  })

  it('says a removal in words and marks a recursive one', () => {
    const one = describeShell('rm -rf node_modules/.vite', ROOT)
    expect(one.line).toBe('Wants to remove node_modules/.vite and everything in it')
    expect(one.risk).toBe('deletes recursively')
    const three = describeShell(`rm ${ROOT}/app/a.png ${ROOT}/app/b.png ${ROOT}/app/c.png`, ROOT)
    expect(three.line).toBe('Wants to remove 3 files in app')
    expect(three.risk).toBeUndefined()
  })

  it('marks what ships or publishes', () => {
    expect(describeShell('cd app && npm run release').risk).toBe('publishes')
    expect(describeShell('npm publish --access public').risk).toBe('publishes')
    expect(describeShell('gh release create v1.2.3 dist/*.dmg').risk).toBe('publishes')
    expect(describeShell('gh pr merge 12 --squash').risk).toBe('publishes')
    expect(describeShell('vercel deploy --prod').risk).toBe('publishes')
  })

  it('marks writing outside the project, not into /tmp', () => {
    expect(describeShell('echo hi > ~/.zshrc', ROOT).risk).toBe('writes outside the project')
    expect(describeShell('cp build/app.zip /Applications/', ROOT).risk).toBe(
      'writes outside the project'
    )
    expect(describeShell('ls > /tmp/out.txt', ROOT).risk).toBeUndefined()
    expect(describeShell(`echo x > ${ROOT}/notes.txt`, ROOT).risk).toBeUndefined()
  })

  it('does not split inside quotes or treat a pipe tail as another command', () => {
    const r = describeShell('git log --format="%h; %s" | head -5')
    expect(r.line).toBe('Wants to run: git log --format="%h; %s"')
  })

  it('opens and fetches', () => {
    expect(describeShell('open https://example.com/a').line).toBe(
      'Wants to open https://example.com/a'
    )
    expect(describeShell('curl -s https://api.example.com/v1/x').line).toBe(
      'Wants to fetch https://api.example.com/v1/x'
    )
  })

  it('clips a long command to one short line', () => {
    const r = describeShell(
      'npx playwright test e2e/conductor.spec.ts e2e/conductor-asks.spec.ts --reporter=line --workers=1'
    )
    expect(r.line.length).toBeLessThanOrEqual('Wants to run: '.length + 64)
    expect(r.line.endsWith('…')).toBe(true)
  })
})

describe('describeApproval', () => {
  it('edits and writes show the path inside the project', () => {
    const r = describeApproval(`Edit ${ROOT}/app/src/Foo.tsx`, ROOT)
    expect(r.line).toBe('Wants to edit app/src/Foo.tsx')
    expect(r.risk).toBeUndefined()
    expect(describeApproval('Write /Users/me/.ssh/config', ROOT).risk).toBe(
      'writes outside the project'
    )
  })
  it('without a root, a worktree path still reads as repo-relative', () => {
    expect(describeApproval(`Edit ${ROOT}/app/src/Foo.tsx`).line).toBe(
      'Wants to edit superagent-desktop/app/src/Foo.tsx'
    )
  })
  it('a bare Bash preview is a script', () => {
    expect(describeApproval('git status').line).toBe('Wants to run: git status')
    expect(describeApproval('(shell command)').line).toBe('Wants to run a command')
  })
  it('browser and mail tools', () => {
    expect(
      describeApproval('mcp__cove-browser__browser_navigate: https://portal.example.com/x').line
    ).toBe('Wants to open https://portal.example.com/x')
    const mail = describeApproval('Send email from a@b.c to x@y.z\nSubject: Hi\n\nBody')
    expect(mail.line).toBe('Wants to send an email to x@y.z')
    expect(mail.risk).toBe('sends an email')
    expect(describeApproval('mcp__claude_ai_Attio__create-note: Call notes').line).toBe(
      'Wants to use create-note'
    )
  })
})

describe('shortPath', () => {
  it('shortens home paths', () => {
    expect(shortPath('/Users/me/a/b/c/d/e.txt')).toBe('~/…/c/d/e.txt')
  })
})
