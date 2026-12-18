#!/usr/bin/env python3
"""Put a Private Cloud Compute helper on THIS Mac, for Superagent to use (main/apple-model.ts).

Apple grants PCC to App Store / TestFlight / ad hoc apps; the Developer ID build Superagent ships
carries no PCC (its profile has none, checked 2026-12-18). A Mac registered on the team can still run
it: this builds native/fm.swift with PCC, wraps it in SuperagentFM.app with the team's DEVELOPMENT
profile (which lists the Mac), signs it with the Apple Development certificate in the profile, and
installs it where the app looks:

    ~/Library/Application Support/SuperAgent/pcc/SuperagentFM.app

The app uses it only when its signature checks out (team, identifier, PCC entitlement), else the
bundled helper. Nothing here touches the account: the profile is downloaded by the person / Xcode.

    python3 native/install-pcc-helper.py <development .provisionprofile> [--dest DIR]
"""
import argparse
import datetime
import hashlib
import pathlib
import plistlib
import shutil
import subprocess
import sys

TEAM = 'TNNFV3EQZN'
BUNDLE = 'dev.superagent.app.fm'
PCC = 'com.apple.developer.private-cloud-compute'


def fail(msg: str) -> None:
    print(f'install-pcc-helper: {msg}', file=sys.stderr)
    sys.exit(1)


def this_mac_udid() -> str:
    out = subprocess.check_output(['system_profiler', 'SPHardwareDataType'], text=True)
    for line in out.splitlines():
        if 'Provisioning UDID' in line:
            return line.split(':', 1)[1].strip()
    fail('could not read this Mac\'s provisioning UDID')
    return ''


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('profile')
    ap.add_argument('--dest', default=str(pathlib.Path.home() / 'Library/Application Support/SuperAgent/pcc'))
    a = ap.parse_args()
    here = pathlib.Path(__file__).resolve().parent
    profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', a.profile]))
    ent = profile.get('Entitlements', {})
    if ent.get(PCC) is not True:
        fail('the profile has no Private Cloud Compute entitlement')
    if ent.get('com.apple.application-identifier') != f'{TEAM}.{BUNDLE}':
        fail(f'the profile is not for {TEAM}.{BUNDLE}')
    if profile['ExpirationDate'] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):
        fail('the profile has expired')
    udid = this_mac_udid()
    if udid not in profile.get('ProvisionedDevices', []):
        fail('this Mac is not registered in the profile: add it on developer.apple.com and download the profile again')
    certs = [hashlib.sha1(c).hexdigest().upper() for c in profile.get('DeveloperCertificates', [])]
    have = subprocess.check_output(['security', 'find-identity', '-v', '-p', 'codesigning'], text=True)
    identity = next((c for c in certs if c in have), None)
    if not identity:
        fail('none of the profile\'s certificates is in this Mac\'s keychain')

    work = pathlib.Path(subprocess.check_output(['mktemp', '-d'], text=True).strip())
    app = work / 'SuperagentFM.app'
    (app / 'Contents/MacOS').mkdir(parents=True)
    (app / 'Contents/Info.plist').write_bytes(plistlib.dumps({
        'CFBundleIdentifier': BUNDLE, 'CFBundleExecutable': 'fm', 'CFBundleName': 'Superagent FM',
        'CFBundlePackageType': 'APPL', 'CFBundleVersion': '1', 'CFBundleShortVersionString': '1.0',
        'LSMinimumSystemVersion': '26.0', 'LSUIElement': True,
    }))
    shutil.copy2(a.profile, app / 'Contents/embedded.provisionprofile')
    keep = {k: ent[k] for k in (PCC, 'com.apple.application-identifier', 'com.apple.developer.team-identifier') if k in ent}
    ent_file = work / 'fm.entitlements'
    ent_file.write_bytes(plistlib.dumps(keep))
    subprocess.run(['xcrun', 'swiftc', '-O', '-swift-version', '5', '-target', 'arm64-apple-macos26.0', '-D', 'HAS_PCC',
                    '-o', str(app / 'Contents/MacOS/fm'), str(here / 'fm.swift')], check=True)
    subprocess.run(['codesign', '--force', '--sign', identity, '--options', 'runtime',
                    '--entitlements', str(ent_file), str(app)], check=True)
    subprocess.run(['codesign', '--verify', '--strict', str(app)], check=True)

    dest = pathlib.Path(a.dest)
    dest.mkdir(parents=True, exist_ok=True)
    target = dest / 'SuperagentFM.app'
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(app, target, symlinks=True)
    shutil.rmtree(work)
    status = subprocess.run([str(target / 'Contents/MacOS/fm'), 'status'], capture_output=True, text=True, timeout=30)
    print(f'Installed {target}')
    print(status.stdout.strip())


if __name__ == '__main__':
    main()
