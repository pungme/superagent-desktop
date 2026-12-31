import { describe, expect, it } from 'vitest'
import { ON_SCREEN, screenBeforeShell, screenShellVerdict } from './screen-guard'
import { computerShellVerdict } from './computer-guard'

const stopped: [string, string, RegExp][] = [
  ['a built app opened', 'open build/Notes.app', /offscreen/],
  ['after a build', './scripts/build.sh 2>&1 | tail -1 && open build/Notes.app && sleep 2', /offscreen/],
  ['by -a, quoted, with a file', 'open -n -a "$PWD/out/My Notes.app" "$PWD/a.txt"', /offscreen/],
  ['from DerivedData', 'open ~/Library/Developer/Xcode/DerivedData/N-abc/Build/Products/Debug/N.app --args -demo', /offscreen/],
  ['through a variable', 'APP="$HOME/x/build/My Notes.app"; open "$APP"', /offscreen/],
  ['inside sh -c', `nohup sh -c 'sleep 1; open build/Notes.app' &`, /offscreen/],
  ['its program started bare', 'kill 12; sleep 1; build/Notes.app/Contents/MacOS/Notes > /tmp/a.log 2>&1 &', /offscreen/],
  ['bare, through a variable and timeout', 'B=$PWD/build/Notes.app/Contents/MacOS/Notes; timeout 30 "$B"', /offscreen/],
  ["Apple's Simulator", 'open -a Simulator', /sim_boot/],
  ["Apple's Simulator by path", 'open /Applications/Xcode.app/Contents/Developer/Applications/Simulator.app', /sim_boot/],
  ['macOS UI tests', `xcodebuild test -scheme Notes -destination 'platform=macOS,arch=arm64' -only-testing:NotesUITests/EditorTests`, /skip-testing/],
  ['one UI test skipped, the rest run', 'xcodebuild test -scheme NotesUITests -destination platform=macOS -skip-testing:NotesUITests/A', /skip-testing/],
  ['headed beside a text to match', 'npx playwright test --grep "a b" --headed', /headless/],
  ['activate after a text and a comment', `osascript -e 'display dialog "a -- b"' -e 'tell app "Notes" to activate -- now'`, /activate/],
  ["Apple's Simulator by id", 'open -b com.apple.iphonesimulator', /sim_boot/],
  ['a macOS UI test scheme', 'xcodebuild test-without-building -scheme NotesUITests -destination platform=macOS', /skip-testing/],
  ['playwright headed', 'cd app && npx playwright test a.spec.ts --headed', /headless/],
  ['playwright UI', 'pnpm exec playwright test --ui', /headless/],
  ['playwright debug', 'PWDEBUG=1 npx playwright test', /headless/],
  ['an npm script headed', 'npm run e2e -- --headed', /headless/],
  ['pytest headed', 'python3 -m pytest tests/ui --headed', /headless/],
  ['cypress open', 'npx cypress open', /headless/],
  ['our own suite with windows', 'COVE_E2E_QUIET=0 npx playwright test smoke', /headless/],
  ['AppleScript activate', `osascript -e 'tell application "Xcode" to activate'`, /activate/],
  ['AppleScript activate in a heredoc', `osascript <<'EOF'\ntell application "Xcode"\n  activate\nend tell\nEOF`, /activate/]
]

const runs: [string, string][] = [
  ['a folder called simulator', 'open docs/simulator; open ./Simulator'],
  ['an app on a disk image', 'open "/Volumes/My Notes/Notes.app"'],
  ['a UI test scheme without its UI tests', 'xcodebuild test -scheme NotesUITests -destination platform=macOS -skip-testing:NotesUITests'],
  ['--headed as a text to match', 'npx playwright test --grep "--headed"; pytest -k --headed'],
  ['activate only in a comment or a text', `osascript -e 'display notification "ready to activate"' -e '-- tell it to activate' -e '(* to activate *)'`],
  ['a file', 'open report.pdf'],
  ['a file in an app', 'open -a Preview ~/Desktop/a.jpg'],
  ['a folder', 'open ~/Desktop/shots'],
  ['a page', 'open https://example.com'],
  ['shown in Finder', 'open -R build/Notes.app'],
  ['a project', 'open -a Xcode Notes.xcodeproj'],
  ['an installed app', 'open -a Mail'],
  ['an installed app by path', 'open /Applications/Notes.app'],
  ['behind', 'open -g -n build/Notes.app'],
  ['behind, with variables', 'D=/x; open -g -n --env SHOT="$D/a.png" build/Notes.app'],
  ['a snapshot run by variable', 'NOTES_SNAPSHOT=$PWD/a.png build/Notes.app/Contents/MacOS/Notes'],
  ['a snapshot run by env', 'env NOTES_SNAPSHOT=a.png timeout 60 build/Notes.app/Contents/MacOS/Notes'],
  ['a snapshot run by exported variable', 'export NOTES_SNAPSHOT=a.png; build/Notes.app/Contents/MacOS/Notes'],
  ['a snapshot run by option', 'build/Notes.app/Contents/MacOS/Notes --snapshot a.png'],
  ['headless Chrome', '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=a.png http://localhost'],
  ['Electron as node', 'ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron a.js'],
  ['looking at an app', 'nm build/Notes.app/Contents/MacOS/Notes; pkill -f build/Notes.app/Contents/MacOS/Notes; codesign -dv build/Notes.app'],
  ['a Mac build', `xcodebuild -scheme Notes -destination 'platform=macOS' build`],
  ['building UI tests', `xcodebuild build-for-testing -scheme NotesUITests -destination 'platform=macOS'`],
  ['macOS unit tests', `xcodebuild test -scheme Notes -destination 'platform=macOS' -only-testing:NotesTests`],
  ['macOS tests without the UI ones', `xcodebuild test -scheme Notes -destination 'platform=macOS' -skip-testing:NotesUITests`],
  ['iOS UI tests by id', 'xcodebuild test -scheme NotesUITests -destination "id=AAAAAAAA-0000-0000-0000-000000000000" -only-testing:NotesUITests/A'],
  ['iOS UI tests by platform', `xcodebuild test -scheme Notes -destination 'platform=iOS Simulator,name=iPhone 17' -only-testing:NotesUITests`],
  ['simctl', 'xcrun simctl launch X com.example.notes'],
  ['swift test', 'swift test --filter NotesTests'],
  ['playwright headless', 'npx playwright test a.spec.ts --reporter=line'],
  ['playwright UI on a port', 'npx playwright test --ui --ui-port=8080'],
  ['the words in a search', 'rg -n -- --headed e2e; grep -rn "open -a Simulator" docs'],
  ['the words in a commit', 'git commit -m "stop open build/Notes.app and --headed"'],
  ['the words in a heredoc', `cat > a.md <<'EOF'\nopen build/Notes.app\nEOF`],
  ['a vitest debug flag', 'npx vitest run --debug'],
  ['AppleScript behind', `osascript -e 'tell application "Mail" to get name of account 1'`],
  ['a command it cannot follow', 'f() { open build/Notes.app; }; case x in x) f;; esac']
]

describe('commands that take the screen are answered with the headless way', () => {
  it.each(stopped)('%s', (_n, cmd, way) => {
    const why = screenShellVerdict(cmd)
    expect(why).toMatch(/^Not run by Superagent/)
    expect(why).toMatch(way)
    expect(why).toContain('ask the person first')
  })
  it.each(runs)('runs: %s', (_n, cmd) => expect(screenShellVerdict(cmd)).toBeNull())
})

describe("the person's own request wins", () => {
  it('for the one command it stands in front of', () => {
    expect(screenShellVerdict(`${ON_SCREEN}=1 open build/Notes.app`)).toBeNull()
    expect(screenShellVerdict(`make && ${ON_SCREEN}=1 npx playwright test --headed`)).toBeNull()
    expect(screenShellVerdict(`${ON_SCREEN}=1 open build/Notes.app; open build/Other.app`)).toMatch(/^Not run/)
    expect(screenShellVerdict(`echo ${ON_SCREEN}=1; open build/Notes.app`)).toMatch(/^Not run/)
  })
  it('never opens a second way to the keyboard', () => {
    const keys = `${ON_SCREEN}=1 osascript -e 'tell application "System Events" to keystroke "a"'`
    expect(computerShellVerdict(keys)).toMatch(/^Blocked by Superagent/)
  })
})

it('reads shell tools only', () => {
  expect(screenBeforeShell('Edit', { command: 'open -a Simulator' })).toBeNull()
  expect(screenBeforeShell('Bash', {})).toBeNull()
  expect(screenBeforeShell('Bash', { command: 'open -a Simulator' })).toMatch(/^Not run/)
  expect(screenBeforeShell('run_command', { command: 'open -a Simulator' })).toMatch(/^Not run/)
})

// It runs in the app's main process: odd input must not hold it up (10 s and 3.7 s before).
it.each([
  ['slashes', `ls ${'/'.repeat(59_000)}x`],
  ['slashes at the end, after a break', `ls a${'/'.repeat(29_000)}b${'/'.repeat(29_000)}`],
  ['slashes in the program', `${'/'.repeat(59_000)}x a`],
  ['empty lines in AppleScript', `osascript <<'EOF'\n${'\n'.repeat(58_000)}x\nEOF`],
  ['spaces in AppleScript', `osascript -e 'x${' '.repeat(58_000)}y'`],
  ['open texts in AppleScript', `osascript -e '${'"\\'.repeat(29_000)}'`],
  ['open comments in AppleScript', `osascript -e '${'(*'.repeat(29_000)}'`]
])('is quick on %s', (_n, cmd) => {
  const t = performance.now()
  expect(screenShellVerdict(cmd)).toBeNull()
  expect(performance.now() - t).toBeLessThan(500)
})
