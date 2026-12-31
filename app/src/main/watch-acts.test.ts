import { describe, expect, it } from 'vitest'
import { watchActIn, type ActEnv } from './watch-acts'

const files: Record<string, { text: string; fresh?: boolean }> = {
  '/p/go.sh': { text: '#!/bin/sh\ncd app\ngit push origin main\n', fresh: true },
  '/p/outer.sh': { text: 'bash ./go.sh', fresh: true },
  '/p/ship.py': { text: "import subprocess\nsubprocess.run(['git', 'push', 'origin', 'main'])", fresh: true },
  '/p/clean.sh': { text: 'rm -rf build', fresh: true },
  '/p/scripts/check.sh': { text: '# never deploy from here\nrm -rf .cache\nnpx vitest run' },
  '/p/package.json': {
    text: JSON.stringify({ scripts: { test: 'vitest run', build: 'rm -rf dist && tsc', out: 'npm run up', up: 'vercel --prod' } })
  },
  '/p/Makefile': { text: 'test:\n\tgo test ./...\n\nout: test\n\tkubectl apply -f k8s\n' }
}
const env = (branch: string | null = 'feature'): ActEnv => ({
  dir: '/p',
  read: (p) => files[p] ?? null,
  branch: () => branch
})
const act = (c: string, branch?: string | null): string | null => watchActIn(c, env(branch))

describe('what a turn started from the Watch may not do without a yes', () => {
  it.each([
    'git push origin main', 'git push', 'git -C app push origin HEAD:main', 'git push --tags', 'git push origin v1.2.3',
    'B=main; git push origin $B', 'cd app && git push origin "master"', 'git push origin $WHERE', 'git push --all',
    'git checkout main && git merge feature', 'gh pr merge 12 --squash', 'gh release create v1', 'gh workflow run release.yml',
    'gh api -X PUT repos/a/b/pulls/1/merge', 'glab mr merge 3', 'npm publish', 'npx vercel --prod', 'vercel', 'firebase deploy',
    'kubectl apply -f x.yml', 'kubectl rollout restart deploy/a', 'helm upgrade a b', 'terraform apply', 'fastlane beta',
    'xcrun altool --upload-app -f a.ipa', 'docker push a/b', 'aws s3 rm s3://a --recursive', 'aws lambda update-function-code --x',
    'rm notes.txt', 'rm -rf build', 'sudo rm -rf /x', 'find . -name "*.log" -delete', 'find . -exec rm {} +', 'ls | xargs rm',
    'git branch -D old', 'git push origin :old', 'git clean -fd', 'git reset --hard HEAD~1', 'git stash drop', 'git worktree remove x',
    'psql -c "DROP TABLE users"', "sqlite3 a.db 'delete from chats'", 'curl -X DELETE https://api.example.invalid/a',
    'curl -XDELETE https://api.example.invalid/a', 'docker volume rm a'
  ])('asks: %s', (c) => expect(act(c, 'main')).toBeTruthy())

  it.each([
    'sh -c "git push origin main"', "bash -lc 'cd app; npm publish'", 'eval "git push origin main"', 'echo $(git push origin main)',
    'python3 -c "import shutil; shutil.rmtree(\'x\')"', "node -e \"require('fs').rmSync('x')\"", 'ssh host.example.invalid "rm -rf /srv/a"',
    'echo "git push origin main" | sh', 'bash <<EOF\ngit push origin main\nEOF', "python3 - <<'EOF'\nimport os\nos.remove('x')\nEOF",
    'bash go.sh', './go.sh', 'sh outer.sh', 'source go.sh', 'cat go.sh | bash', 'python3 ship.py', 'zsh clean.sh', 'chmod +x go.sh && ./go.sh',
    "cat > new.sh <<'EOF'\ngit push origin main\nEOF\nbash new.sh", "echo 'npm publish' > n.sh && sh n.sh", 'npm run out', 'npm run release',
    'pnpm deploy:prod', 'make out', 'make release', './scripts/release.sh', 'timeout 60 bash go.sh', 'env A=1 nohup ./go.sh &'
  ])('also asks when it is wrapped: %s', (c) => expect(act(c)).toBeTruthy())

  it.each([
    'ls -la', 'git status', 'git commit -am "fix the deploy script, rm the old one"', 'git push -u origin feature', 'git push',
    'git push origin HEAD', 'git merge origin/main', 'git fetch origin main', 'git checkout -b fix-release', 'git log main..HEAD',
    'npm test', 'npm run build', 'npx vitest run src/release.test.ts', 'make test', 'bash scripts/check.sh', 'xcodebuild test -scheme A',
    'rg "git push origin main" docs', 'echo "do not deploy"', 'cat go.sh', 'gh pr view 12', 'gh pr create --title "Release notes"',
    'gh run list', 'kubectl get pods', 'terraform plan', 'vercel ls', 'docker build .', 'aws s3 ls', 'git branch --list', 'git tag -l',
    'git stash', 'curl https://api.example.invalid/releases', 'git push --dry-run origin main', "sed -n '1,5p' a", 'sqlite3 a.db "select 1"',
    'git add -A && git commit -m "x" && npm test'
  ])('leaves ordinary work alone: %s', (c) => expect(act(c)).toBeNull())

  it('a branch it cannot tell counts as a main one', () => expect(act('git push', null)).toBeTruthy())
  it('names what it found', () => {
    expect(act('git push origin main')).toBe('pushes to a main branch')
    expect(act('rm -rf x')).toBe('deletes')
    expect(act('gh pr merge 1')).toBe('merges')
    expect(act('npm publish')).toBe('releases or deploys')
  })
  it('a script that runs itself ends', () => {
    files['/p/loop.sh'] = { text: 'bash loop.sh', fresh: true }
    expect(act('bash loop.sh')).toBeNull()
  })
})
