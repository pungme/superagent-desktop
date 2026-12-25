import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: {},
  nativeImage: {},
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./store', () => ({}))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))

import { reposWritten } from './copy-on-write'
import everyday from './fixtures/everyday-commands.json'

/**
 * Which repos a shell command gives a chat its own worktree of. A project of three repos (api, web,
 * docs) and a chat's copy that links to all three; every command starts in the copy's top folder, or
 * in api when the row says so. $ROOT is the project, $T a scratch folder outside it holding `into-web`,
 * a link into web. Nothing is run: the commands are only read.
 */
let base: string
let root: string
let set: string
let scratch: string

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'sa-gate-')))
  root = join(base, 'project')
  scratch = join(base, 'scratch')
  set = join(root, '.worktrees', 'wt-1')
  mkdirSync(set, { recursive: true })
  mkdirSync(scratch)
  for (const name of ['api', 'web', 'docs']) {
    mkdirSync(join(root, name, 'src'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: join(root, name) })
    writeFileSync(join(root, name, 'package.json'), '{}')
    symlinkSync(join(root, name), join(set, name))
  }
  symlinkSync(join(root, 'web'), join(scratch, 'into-web'))
  // Scripts of the project's own: one only looks, one writes and does not say so in its name.
  mkdirSync(join(root, 'api', 'scripts'))
  writeFileSync(
    join(root, 'api', 'scripts', 'look.sh'),
    '#!/bin/bash\nset -e\ngit log -3\nnpm test\n'
  )
  writeFileSync(join(root, 'api', 'scripts', 'quiet.sh'), '#!/bin/bash\ncd "$1"\nrm -rf dist\n')
  const scripts = {
    function: 'make_it() {\n  touch made.txt\n}\nmake_it\n',
    case: 'case "$1" in\n  a) echo 1 > made.txt ;;\nesac\n',
    array: 'all=(a b)\nfor f in "${all[@]}"; do rm "$f"; done\n',
    asks: '# rm -rf would be wrong here\nsay() {\n  echo "$1" >&2\n}\nsay "$(git log -1)" > /dev/null\n'
  }
  for (const [name, text] of Object.entries(scripts))
    writeFileSync(join(root, 'api', 'scripts', `${name}.sh`), `#!/bin/bash\n${text}`)
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

/** [command, the repos it writes to, where it starts] */
type Row = [string, string, string?]

const copiesNothing: Row[] = [
  // The audit's examples (bug B3).
  ['git -C api archive HEAD | tar x -C $T', ''],
  ['mkdir -p $T/a && git -C api archive HEAD | tar x -C $T/a', ''],
  ['git -C api archive HEAD | tar x -C $T && git -C web archive HEAD | tar x -C $T', ''],
  ['git log > $T/log.txt', '', 'api'],
  ["awk '$1 > 5' api/data.txt", ''],
  ['git -C api log | tee $T/o', ''],
  ['git tag -l', '', 'api'],
  ['git stash list', '', 'api'],
  // Git that only reads.
  ['git tag', '', 'api'],
  ['git tag --contains HEAD', '', 'api'],
  ["git -C api tag -l 'v2.*' --sort=-creatordate | head -3", ''],
  ['git stash show -p stash@{0}', '', 'api'],
  ['git worktree list --porcelain', '', 'api'],
  ['git branch -a --merged main', '', 'api'],
  ['git --no-pager -c color.ui=false log --oneline -5 -- package.json', '', 'api'],
  ['git log --format="%h > %s" -3', '', 'api'],
  ['git log --grep="git commit" -5', '', 'api'],
  ['git show HEAD:src/a.ts > $T/a.ts; diff $T/a.ts src/a.ts', '', 'api'],
  ['git fetch origin && git log HEAD..origin/main --oneline', '', 'api'],
  ['git config --get user.name; git remote -v; git reflog -3', '', 'api'],
  ['git archive -o $T/api.tar HEAD', '', 'api'],
  // Writes that stay in scratch.
  ['mkdir -p $T/out && cp api/package.json $T/out/', ''],
  ['S=$T/lab; mkdir -p $S && git -C api show HEAD:x > $S/x', ''],
  ['D=$(mktemp -d) && git -C api archive HEAD | tar x -C "$D"', ''],
  ["cat > $T/note.md <<'EOF'\nrm -rf api && git -C web commit\nEOF", ''],
  ['cd $T && git init -q && touch a && git add a && git commit -qm x', '', 'api'],
  ['rm -rf $T/old', '', 'api'],
  ['find $T -name "*.log" -delete', '', 'api'],
  ["find api/src -name '*.ts' -exec grep -l foo {} +", ''],
  ["sed -i '' 's/a/b/' $T/note.md", '', 'api'],
  ['curl -s https://example.com -o $T/page.html', '', 'api'],
  // Looking around.
  ['cd api && ls -la && cat package.json | head -5', ''],
  ["sed -n '1,40p' api/src/a.ts", ''],
  ['grep -rn "rm -rf" api web | wc -l', ''],
  ['for f in api web; do git -C $f status --short; done', ''],
  ['if [ -f api/package.json ]; then echo yes; else echo no; fi', ''],
  ['[[ a > b ]] && echo later', '', 'api'],
  ["ls api | xargs -I{} grep -c '' api/{}", ''],
  [
    'cat api/package.json | python3 -c \'import json,sys; print(json.load(sys.stdin)["name"])\'',
    ''
  ],
  ['node -p "require(\'./package.json\').version"', '', 'api'],
  ['npm test 2>&1 | tail -5', '', 'api'],
  ['npx tsc --noEmit -p . && npx vitest run src/a.test.ts', '', 'api'],
  ['echo done # rm -rf api', '', 'api']
]

const onlyWhereItWrites: Row[] = [
  ['git -C api log --oneline -3 && git -C web commit -am x', 'web'],
  ['git -C web commit -am x; git -C api status', 'web'],
  ['cat api/package.json > web/package.json', 'web'],
  ['cp api/src/a.ts web/src/', 'web'],
  ['cd api && git log -1 && cd ../web && touch x', 'web'],
  ['(cd web && npm install) && cat api/package.json', 'web'],
  ['diff api/a docs/a > web/diff.txt', 'web'],
  ['rsync -a api/src/ web/src/', 'web'],
  ['git -C api archive HEAD | tar x -C web/vendor', 'web'],
  ['mv api/a.ts web/a.ts', 'api web']
]

const stillWrites: Row[] = [
  // Plain.
  ['git commit -am wip', 'api', 'api'],
  ['npm install', 'api', 'api'],
  ['cd docs && echo hi > notes.txt', 'docs'],
  ['git tag v1', 'api', 'api'],
  ['git tag -d v1', 'api', 'api'],
  ['git branch new-one', 'api', 'api'],
  ['git stash', 'api', 'api'],
  ['git stash pop', 'api', 'api'],
  ['git worktree add $T/wt', 'api', 'api'],
  ['rm -rf api', 'api'],
  ['echo x > $ROOT/api/x', 'api'],
  ['\\rm api/a; "touch" api/b', 'api'],
  ['timeout 5 env A=1 rm api/a.ts', 'api'],
  ['if ! rm api/a.ts; then echo no; fi', 'api'],
  ['{ echo x; } > api/x', 'api'],
  ['exec 3>api/x', 'api'],
  // A write after a read, on one line.
  ['git -C api log -1; git -C api reset --hard HEAD~1', 'api'],
  ['git stash list && git stash drop', 'api', 'api'],
  ['git log > $T/log.txt && git checkout -b x', 'api', 'api'],
  // Inside another command.
  ['echo $(git -C api checkout -b x)', 'api'],
  ['echo "now `rm api/a.ts`"', 'api'],
  ['echo "$(cd web && git commit -am x)" > $T/o', 'web'],
  ['cat <(touch api/x)', 'api'],
  ['cat <<EOF > $T/o\n$(rm api/a.ts)\nEOF', 'api'],
  ["bash -c 'cd api && git commit -am x'", 'api'],
  ["sh -c 'rm -rf api/dist'", 'api'],
  ["bash <<'EOF'\nrm api/a.ts\nEOF", 'api'],
  ['eval "rm api/a.ts"', 'api'],
  ['git log | tee >(cat > api/x)', 'api'],
  ['git -C api show HEAD:gen.sh | sh', 'api'],
  ["find api -exec sh -c 'rm $1' _ {} \\;", 'api'],
  // Handed its files.
  ['find api -name "*.orig" | xargs rm', 'api'],
  ['ls api | xargs -I{} mv api/{} web/', 'api web'],
  ['git -C api ls-files | xargs sed -i "" "s/a/b/"', 'api'],
  ['find api -name "*.log" -delete', 'api'],
  ['find . -name "*.log" -delete', 'api', 'api'],
  ['find api -name "*.ts" -exec sed -i "" "s/a/b/" {} +', 'api'],
  ['find $T -type f -exec cp {} api/ \\;', 'api'],
  ['echo api web | xargs -n1 -I{} git -C {} commit -am x', 'api web'],
  ["ls api | xargs -I% sh -c 'echo > web/%'", 'api web'],
  // Editors.
  ["sed -i '' 's/a/b/' api/src/a.ts", 'api'],
  ["sed -Ei.bak 's/a/b/' api/src/a.ts", 'api'],
  ["sed -n 's/a/b/w api/out.txt' docs/a", 'api docs'],
  ['perl -pi -e "s/a/b/" api/src/a.ts', 'api'],
  ['awk \'{ print $1 > "api/out.txt" }\' $T/in', 'api'],
  ['awk \'BEGIN { system("rm api/a") }\'', 'api'],
  // Where to is in a name.
  ['OUT=api/out.txt; echo hi > $OUT', 'api'],
  ['D=api; echo hi > "$D/out.txt"', 'api'],
  ['false && S=$T; echo hi > "${S}api/x"', 'api'],
  ['S=$T; for r in a b; do echo x > $S/x; S=api; done', 'api'],
  ['F=$(cat which.txt); echo hi > "$F"', 'api', 'api'],
  ['for r in api web; do (cd $r && git commit -am x); done', 'api web'],
  ['for r in api web; do echo x > $r/x; done', 'api web'],
  ['touch api/{a,b}.ts', 'api'],
  ["sed -i '' 's/1/2/' */package.json", 'api docs web'],
  // Scripts and programs it cannot see into.
  ['./scripts/gen.sh', 'api', 'api'],
  ['bash scripts/gen.sh', 'api', 'api'],
  ['node gen.js', 'api', 'api'],
  ['python3 tools/gen.py --out api', 'api'],
  ["python3 -c \"open('api/x','w').write('1')\"", 'api'],
  ["python3 - <<'EOF'\nfrom pathlib import Path\nPath('api/x').touch()\nEOF", 'api'],
  ["node -e \"require('fs').writeFileSync('api/x','1')\"", 'api'],
  ['npm run generate', 'api', 'api'],
  ['npx prettier --write src', 'api', 'api'],
  ['npx eslint --fix src', 'api', 'api'],
  // Copying in.
  ['echo x | tee api/x', 'api'],
  ['echo x | tee $T/o api/x', 'api'],
  ['echo x | tee -a $T/o > api/x', 'api'],
  ['curl -s https://example.com -o api/page.html', 'api'],
  ['curl -sLO https://example.com/a.tgz', 'api', 'api'],
  ['tar xzf $T/a.tgz', 'api', 'api'],
  ['unzip $T/a.zip -d api', 'api'],
  ['git log --output=api/log.txt', 'api'],
  // Through a link, or somewhere other than it looks.
  ['echo x > $T/into-web/x', 'web'],
  ['rm -rf $T/into-web/src', 'web'],
  ['tar x -C $T/into-web < $T/a.tar', 'web'],
  ['ln -s $ROOT/docs $T/new && echo x > $T/new/x', 'docs'],
  ['echo x > $T/../project/docs/x', 'docs'],
  ['cd $T/nowhere; rm -rf src', 'api', 'api'],
  ['cd $T/into-web && touch x', 'web'],
  // Syntax it does not follow.
  ['f() { rm "$1"; }; f api/a.ts', 'api'],
  ['case x in x) rm api/a.ts;; esac', 'api'],
  ['echo "never closed; rm api/a.ts', 'api'],
  ["git -c alias.x='!rm a' x", 'api', 'api'],
  ['GIT_DIR=$ROOT/web/.git git commit -m x', 'web'],
  ['git --git-dir=$ROOT/web/.git --work-tree=web checkout .', 'web']
]

const readsOrTests: Row[] = [
  ['make', '', 'api'],
  ['bash scripts/asks.sh', '', 'api'],
  ['terraform fmt -check', '', 'api'],
  ['python3 -c "import json, subprocess; print(1)"', '', 'api'],
  ["echo 'select 1' | sqlite3 api/x.db", ''],
  ['sqlite3 api/a.db "vacuum into \'$T/b.db\'"', ''],
  ['split -b 1m api/a $T/part; csplit -f $T/p api/a /x/', ''],
  ['vim --version; perl -Ilib -ne "print" a', '', 'api'],
  ['uv run pytest -q; zip -r $T/a.zip .; arch', '', 'api'],
  ['frobnicate api/src', ''],
  ['docker ps -a; docker logs web --tail 20; aws s3 ls', ''],
  ["psql -c 'select 1'; brew list; shellcheck api/x.sh", ''],
  ['source ~/.nvm/nvm.sh && npm test', '', 'api'],
  ['. .venv/bin/activate && python3 -m pytest -q', '', 'api'],
  ['export NODE_OPTIONS=--max-old-space-size=4096; npm run build', '', 'api'],
  ['NODE_OPTIONS=--trace-warnings npx vitest run src/a.test.ts', '', 'api'],
  ['pnpm --filter web test', ''],
  ['npm run format:check && npx prettier --check src', '', 'api'],
  ['./gradlew test', '', 'api'],
  ['bash scripts/look.sh', '', 'api'],
  ['node scripts/check.js --json > $T/o.json', '', 'api'],
  ['python3 -c "import yaml; print(open(\'api/a.yml\').read())"', ''],
  ['eval "$(ssh-agent -s)"', '', 'api'],
  ['sqlite3 -readonly api/a.db "select count(*) from t"', ''],
  ['docker cp web:/app/log.txt $T/log.txt', '', 'api'],
  ['kubectl get pods -o yaml', '', 'api'],
  ['npx tsc -p tsconfig.json --outDir $T/out', '', 'api'],
  ['case $x in a) git log;; esac', '', 'api'],
  ['black --check src; gofmt -l .; npm pack --dry-run', '', 'api'],
  ['rsync -a api/dist/ host.example:/srv/', ''],
  ['git clone -q --depth 1 https://example.com/a.git $T/a', '', 'api']
]

const showsThatItWrites: Row[] = [
  // Must-fix 2 of the review of 2026-12-25: a mode that starts with a dash.
  ['chmod -x gen.sh', 'api', 'api'],
  ['chmod -w api/a.ts', 'api'],
  ['chmod -R -x api/src', 'api'],
  ['chmod -rw api/a.ts', 'api'],
  ['chmod -h -x api/a.ts', 'api'],
  ['ls api | xargs chmod -x', 'api'],
  ['chmod --reference=docs/a api/a.ts', 'api'],
  // A program it does not know, which says so itself.
  ['frobnicate --write api/src', 'api'],
  ['frobnicate generate', 'api', 'api'],
  ['frobnicate build --out web/dist', 'web'],
  ['npx openapi-typescript $T/x.yml -o api/types.ts', 'api'],
  ['npm run release:notes', 'api', 'api'],
  ['npm install spell-check', 'api', 'api'],
  ['npm --prefix api run gen', 'api'],
  ['black src', 'api', 'api'],
  ['patch -p1 < $T/x.diff', 'api', 'api'],
  ['pod install', 'api', 'api'],
  ['python3 -m pip install -r requirements.txt', 'api', 'api'],
  ['docker cp web:/app/log.txt api/log.txt', 'api'],
  ['aws s3 cp s3://b/x docs/x', 'docs'],
  ['sqlite3 api/a.db "delete from t"', 'api'],
  ['sqlite3 api/a.db "select 1; drop table t"', 'api'],
  ['bash api/scripts/quiet.sh web', 'api web'],
  ["trap 'rm -rf api/dist' EXIT", 'api'],
  ['NODE_OPTIONS=x rm api/a.ts', 'api'],
  ['arch -arm64 npm install', 'api', 'api'],
  ['export GIT_DIR=api/.git; git commit -am x', 'api'],
  ["alias g='git commit'; g -m x", 'api', 'api'],
  ['perl -e \'open(F,">api/x"); print F 1\'', 'api'],
  ['jq . api/a.json | sponge api/a.json', 'api'],
  ['zip -r api/a.zip src', 'api'],
  ['bundle exec rake db:migrate', 'api', 'api'],
  ['npx create-next-app web/new', 'web'],
  // A script it cannot follow to the end, but whose text plainly writes.
  ['bash scripts/function.sh', 'api', 'api'],
  ['./scripts/case.sh', 'api', 'api'],
  ['source scripts/array.sh', 'api', 'api'],
  ["echo 'create table t(a)' | sqlite3 api/x.db", 'api'],
  ['sqlite3 $T/a.db "vacuum into \'docs/x\'"', 'docs'],
  ['split -b 1m $T/a', 'api', 'api'],
  ['split $T/a web/part', 'web'],
  ['csplit $T/a /x/', 'api', 'api'],
  ["vim -es -c '%s/a/b/' -c wq api/a.ts", 'api'],
  ["perl -pe 's/a/b/' -i api/a.ts", 'api'],
  ['python3 -c "import subprocess as s; s.run([\'x\'])"', 'api', 'api'],
  // Git that writes in a second repo too.
  ['git -C api worktree add ../web/x', 'api web'],
  ['git -C api checkout-index -a --prefix=$ROOT/web/', 'api web'],
  ['git -C api format-patch -1 -o ../web/out', 'api web'],
  ['git -C api bundle create ../web/a.bundle HEAD', 'api web'],
  ['git -C api init ../web/sub', 'web'],
  // From the top folder, through whatever is there.
  ['for d in */; do rm $d/x; done', 'api docs web'],
  ['ls | xargs -I{} touch {}/x', 'api docs web']
]

/** Must-fix 1: in the chat's folder `api` is a link, and a copy that keeps it is the shared checkout. */
const keepsLinks: Row[] = [
  ['cp -R api $T/try', 'api'],
  ['cp -a api $T/try', 'api'],
  ['cp -pR api $T/try', 'api'],
  ['cp -RP api $T/try', 'api'],
  ['cp -Rf . $T/try', 'api docs web'],
  ['cp -RH . $T/try', 'api docs web'],
  ['cp -R a* $T/try', 'api'],
  ['cp -R $ROOT/.worktrees $T/try', 'api docs web'],
  ['cd $T && cp -R $ROOT/.worktrees/wt-1/web try', 'web'],
  ['cp -R $T $T/../more', 'web'],
  ['ditto . $T/try', 'api docs web'],
  ['rsync -a ./ $T/try/', 'api docs web'],
  ['rsync -a api $T/try/', 'api'],
  ['tar cf $T/a.tar api', 'api'],
  ['tar cf - . | tar xf - -C $T', 'api docs web'],
  ['tar -C $ROOT/.worktrees/wt-1 -czf $T/a.tgz docs', 'docs']
]
/** These copy the files (measured on macOS). */
const copiesFiles: Row[] = [
  ['cp -RL api $T/try', ''],
  ['cp -R api/ $T/try', ''],
  ['cp -RH api $T/try', ''],
  ['ditto api $T/try', ''],
  ['rsync -a --exclude node_modules api/ $T/try', ''],
  ['rsync -aL ./ $T/try', ''],
  ['tar chf $T/a.tar api', ''],
  ['cp -R src $T/try', '', 'api'],
  // The link itself goes, not what it points at.
  ['rm $T/into-web', '', 'api'],
  ['rm -rf $T/into-web', '', 'api'],
  ['mv $T/into-web $T/other', '', 'api']
]

/** The command as an agent would write it: with the real paths in it. */
const real = (s: string): string => s.replaceAll('$ROOT', root).replace(/\$T(?![A-Za-z])/g, scratch)

describe.each([
  ['copies nothing', copiesNothing],
  ['copies only the repo it writes to', onlyWhereItWrites],
  ['still counts as a write', stillWrites],
  ['reads or tests, by a program it may not know', readsOrTests],
  ['shows that it writes', showsThatItWrites],
  ['copies links to the shared checkouts', keepsLinks],
  ['copies files, or only takes a link away', copiesFiles]
])('a command that %s', (_name, rows) => {
  it.each(rows)('%s → %s', (command, repos, from) => {
    const cwd = from ? join(set, from) : set
    expect(reposWritten(set, real(command), cwd).join(' ')).toBe(repos)
    // A shell that stepped through the link says it is in the project's own folder.
    if (from) expect(reposWritten(set, real(command), join(root, from)).join(' ')).toBe(repos)
  })
})

// The 191 everyday commands of the review of 2026-12-25.
it('gives no worktree for everyday commands, but for the one that generates', () => {
  const made = (everyday as [string, string][])
    .filter(([command, from]) => reposWritten(set, real(command), join(set, from)).length)
    .map(([command]) => command)
  expect(everyday).toHaveLength(191)
  expect(made).toEqual(['npm --prefix api run gen'])
})
