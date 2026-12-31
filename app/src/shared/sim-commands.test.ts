import { describe, expect, it } from 'vitest'
import { deviceCommand, shellCommands, simUseOf, simulatorsNamedByCommands, xcodeMayUse } from './sim-commands'

const DUO = '426F0C68-6FB3-4DB1-A42D-1D79A3CB7D8B'
const IPAD = 'D3ACAEA0-8250-470C-AE50-432B0C6E4EE2'
/** How Claude Code runs a command, as ps shows it. */
const claudeShell = (cmd: string): string =>
  `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-kxzuukzcsiwl.sh 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '${cmd.replace(/'/g, `'"'"'`).replace(/\n/g, '\\012')}' < /dev/null && pwd -P >| /tmp/claude-83b1-cwd`

describe('not a use of the simulator', () => {
  // The first is the exact line of 2026-12-22 12:08: the device was off and refused for 25 minutes.
  const lines = [
    `/Applications/SuperAgent.app/Contents/Resources/siminput --udid ${DUO}`,
    `/Users/me/My Projects/app/native/siminput --udid ${DUO}`,
    `/Applications/SuperAgent.app/Contents/Resources/simfb --udid ${DUO} --scale 0.5 --quality 0.6 --fps 30`,
    `/opt/homebrew/bin/baguette input --udid ${DUO}`,
    `launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/${DUO}/data/var/run/launchd_bootstrap.plist`,
    `/Users/me/Library/Developer/CoreSimulator/Devices/${DUO}/data/Containers/Bundle/Application/57A9/SuperAgent - Companion.app/SuperAgent - Companion`,
    `grep ${DUO}`,
    `ugrep -G --ignore-files -I xcodebuild.*${DUO}`,
    `pgrep -f xcodebuild.*${DUO}`,
    `tail -f /tmp/test-${DUO}.log`,
    `/Users/me/.local/bin/claude -p --append-system-prompt your simulator is ${DUO}`,
    `node /Users/me/bin/codex exec test on ${DUO} with xcodebuild`,
    `/Applications/Brave Browser.app/Contents/Frameworks/B.framework/Helpers/Brave Browser Helper --type=renderer ${DUO}`,
    `xcrun simctl shutdown ${DUO}`,
    `/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl bootstatus ${DUO}`,
    `simctl spawn ${DUO} log stream --level debug`,
    claudeShell(`ps -Ao pid,args | grep ${DUO}`),
    claudeShell(`until ! pgrep -f "xcodebuild.*${DUO}"; do sleep 5; done; echo free`),
    claudeShell(`while ps -Ao args | grep -v grep | grep -q '${DUO}'; do\n  sleep 10\ndone`),
    claudeShell(`until ! ps ax | grep -E "xcodebuild|simctl launch ${DUO}" ; do sleep 5; done`),
    claudeShell(
      `until xcrun simctl list devices | grep ${DUO} | grep -q Shutdown; do sleep 3; done`
    )
  ]
  it.each(lines)('%s', (l) => {
    expect(simUseOf(l, DUO)).toBeNull()
    expect(simulatorsNamedByCommands([l], [DUO]).size).toBe(0)
  })
})

describe('a real use of the simulator, on or off', () => {
  const lines = [
    `/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -project SuperAgent.xcodeproj -scheme SuperAgent -destination platform=iOS Simulator,id=${DUO} -resultBundlePath /tmp/ios.xcresult test-without-building`,
    `/Applications/Xcode 27.app/Contents/Developer/usr/bin/xcodebuild test -destination id=${DUO.toLowerCase()}`,
    `xcrun simctl launch --console ${DUO} com.example.app`,
    `/Applications/Xcode.app/Contents/Developer/usr/bin/simctl install ${DUO} /Users/me/Library/Developer/CoreSimulator/Devices/${DUO}/x/App.app`,
    `xcrun simctl boot ${DUO}`,
    `simctl io ${DUO} recordVideo /tmp/a.mov`,
    // between two steps nothing but the shell names it
    claudeShell(
      `xcrun simctl launch ${DUO} com.example.app && sleep 20 && xcrun simctl io ${DUO} screenshot a.png`
    ),
    claudeShell(
      `UDID=${DUO}; sleep 3\nxcodebuild test -destination "platform=iOS Simulator,id=$UDID" | tail -20`
    ),
    claudeShell(
      `xcrun simctl shutdown ${DUO}; xcrun simctl erase ${DUO}; xcrun simctl boot ${DUO}`
    ),
    claudeShell(`bash -c "xcrun simctl install ${DUO} a.app"`)
  ]
  it.each(lines)('%s', (l) => {
    expect(simUseOf(l, DUO)).toBe('use')
    expect([...simulatorsNamedByCommands([l], [DUO], new Set([DUO]))]).toEqual([DUO])
  })
})

describe('counts while the device is on, never when it is off', () => {
  const lines = [
    `/bin/zsh /tmp/iosrun.sh iphone ${DUO} ParityUITests/testHoldMenuMovesAndStars`,
    `java -classpath maestro.jar maestro.cli.AppKt --device ${DUO} test flow.yaml`,
    claudeShell(
      `until [ -f /tmp/built ]; do sleep 2; done; xcrun simctl launch ${DUO} com.example.app`
    )
  ]
  it.each(lines)('%s', (l) => {
    expect([...simulatorsNamedByCommands([l], [DUO])]).toEqual([DUO])
    expect(simulatorsNamedByCommands([l], [DUO], new Set([DUO])).size).toBe(0)
  })
})

it('only the device a command names', () => {
  const l = `/usr/bin/xcodebuild test -destination id=${IPAD}`
  expect([...simulatorsNamedByCommands([l], [DUO, IPAD])]).toEqual([IPAD])
})

it('splits a script the way a shell does', () => {
  expect(shellCommands(`A=x; echo "a|b $A" 'c;d' | cat # no\nls $(pwd)`)).toEqual([
    ['A=x'],
    ['echo', 'a|b x', 'c;d'],
    ['cat'],
    ['ls'],
    ['pwd']
  ])
})

describe('an Xcode job counts for the device it names, and for every device when it names none', () => {
  const X = '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild'
  it.each([
    `${X} -project a.xcodeproj -destination id=${DUO} ARCHS=arm64 test -only-testing:aUITests/B`,
    `${X} test-without-building -xctestrun a.xctestrun -destination platform=iOS Simulator,id=${DUO} -quiet`
  ])('named: %s', (l) => {
    expect(xcodeMayUse(l, DUO)).toBe(true)
    expect(xcodeMayUse(l, IPAD)).toBe(false)
  })
  it.each([
    `${X} -scheme a test`,
    `xcodebuild`,
    `${X} test -destination platform=iOS Simulator,name=iPad Pro 11-inch (M5) -scheme a`,
    `${X} test -destination id=${DUO} -destination platform=iOS Simulator,name=iPhone 17`,
    `/somewhere/aUITests-Runner.app/aUITests-Runner`
  ])('unknown: %s', (l) => expect(xcodeMayUse(l, IPAD)).toBe(true))
  it('a build for no device, and a runner on another one, leave it free', () => {
    expect(xcodeMayUse(`${X} build -destination generic/platform=iOS Simulator -scheme a`, IPAD)).toBe(false)
    // As `ps` showed it on this Mac during a UI test: the folder ends in -Runner.app, only the bundle id in .xctrunner.
    const runner = `/Users/a/Library/Developer/CoreSimulator/Devices/${DUO}/data/Containers/Bundle/Application/F2362A6E-A512-4F0C-A04B-08BF5D6D10C4/ChattyAIUITests-Runner.app/ChattyAIUITests-Runner`
    expect(xcodeMayUse(runner, IPAD)).toBe(false)
    expect(xcodeMayUse(runner, DUO)).toBe(true)
    expect(xcodeMayUse('/usr/bin/vim notes.txt', IPAD)).toBe(false)
  })
})

describe('what a command does to a device that must restart first', () => {
  const does = (l: string): string | null => deviceCommand(l, DUO, true)
  it.each([
    `xcrun simctl install ${DUO} A.app`, 'xcrun simctl install "$UDID" A.app', `U=${DUO}; xcrun simctl install $U A.app`,
    'xcrun --sdk iphonesimulator simctl install "$UDID" A.app', 'timeout 600 xcodebuild test -scheme A',
    'nice -n 5 xcodebuild test -scheme A', 'env CI=1 xcodebuild test -scheme A', 'bash -lc "xcodebuild test -scheme A"',
    'set -o pipefail; xcodebuild test -scheme A | xcbeautify', `xcodebuild test -destination "platform=iOS Simulator,id=${DUO}"`,
    'bundle exec fastlane test', 'maestro test flow.yaml', `./ios-run.sh ${DUO}`, `node run.js --device=${DUO}`,
    'bash <<EOF\nxcodebuild test -scheme A\nEOF', `cat <<'EOF' | bash\nxcodebuild test -scheme A\nEOF`,
    'timeout -s KILL 600 xcodebuild test -scheme A', 'gtimeout --signal KILL 10m xcodebuild test -scheme A',
    'env -u X xcodebuild test -scheme A', 'sudo -u me xcodebuild test -scheme A', 'arch -arm64 xcodebuild test -scheme A',
    'caffeinate -i xcodebuild test -scheme A', 'xcrun -sdk iphonesimulator simctl install "$UDID" A.app',
    'xcodebuild -scheme test test', `cat <<EOF | sudo bash\nxcrun simctl install ${DUO} A.app\nEOF`,
    `cat <<EOF | env CI=1 bash\nxcrun simctl install ${DUO} A.app\nEOF`, `cat <<EOF | sudo -u me /bin/bash\nxcrun simctl install ${DUO} A.app\nEOF`,
    `xcrun simctl install ${DUO} ${DUO}.app`, 'OUT="$(xcodebuild test -scheme A)"', `echo A.app | xargs xcrun simctl install ${DUO}`,
    `find . -name '*.app' -exec xcrun simctl install ${DUO} {} ;`, `UDID=${DUO} ./ios-run.sh`
  ])('drives: %s', (l) => expect(does(l)).toBe('drives'))
  it.each(['./ios-run.sh', 'bash scripts/ios-run.sh', 'npx expo run:ios', 'flutter run', 'make test-ios', 'npm run ios', 'yarn detox test',
    `shasum ${DUO}.zip`, `python3 parse.py ${DUO}.log`, `node shot.js --out=shots/${DUO}/a.png`])('unclear: %s', (l) =>
    expect(does(l)).toBe('unclear')
  )
  it.each([
    `xcodebuild build -scheme A -destination id=${DUO}`, 'xcodebuild build-for-testing -scheme A',
    `xcrun simctl io ${DUO} screenshot a.png`, `xcrun simctl listapps ${DUO}`, `gh pr view 1 --json ${DUO}`,
    `gh pr comment 1 --body "run xcodebuild test on ${DUO}"`, `git commit -m "simctl install ${DUO}"`, `grep -rn ${DUO} docs`,
    `cat > notes.md <<'EOF'\nxcrun simctl install ${DUO} A.app\nEOF`, 'make lint', 'npx vitest run a.test.js',
    'npx vitest run src/shared/sim-line.test.ts', 'node node_modules/vitest/vitest.mjs run src/main/sim-guard.test.ts',
    'xcodebuild -scheme test build', 'python3 tools/x.py', 'cat ios-run.sh', `xcodebuild test -destination id=${IPAD}`, `xcrun simctl shutdown ${DUO} && xcrun simctl boot ${DUO}`
  ])('neither: %s', (l) => expect(does(l)).toBeNull())
})

it('ends on every wrapper, with or without options of its own', () => {
  for (const w of ['nice', 'arch', 'time', 'nohup', 'caffeinate', 'timeout', 'env', 'sudo', 'xcrun', 'exec'])
    for (const o of ['', '-x', '5', '-x 5 -y']) expect(deviceCommand(`${w} ${o}`, DUO, true)).toBeNull()
  expect(deviceCommand('echo "$(', DUO, true)).toBeNull()
})
