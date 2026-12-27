"""Read-only Mac PCC helper signing preflight; does not establish Apple distribution eligibility."""
import argparse
import datetime
import plistlib
import subprocess
import tempfile
from pathlib import Path

KEY = 'com.apple.developer.private-cloud-compute'
TEAM = 'TNNFV3EQZN'
BUNDLE = 'dev.superagent.app.fm'


def validate(info, signed, profile, certificate, authority, mode, device=None):
    expected = TEAM + '.' + BUNDLE
    if info.get('CFBundleIdentifier') != BUNDLE:
        raise ValueError('Unexpected helper bundle identifier')
    ent = profile.get('Entitlements', {})
    for values in (signed, ent):
        if values.get(KEY) is not True:
            raise ValueError('PCC entitlement missing from signature or profile')
        if values.get('com.apple.application-identifier') != expected:
            raise ValueError('Helper signature/profile application identity mismatch')
        if values.get('com.apple.developer.team-identifier') != TEAM:
            raise ValueError('Helper signature/profile team mismatch')
    now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    if profile.get('ExpirationDate', datetime.datetime.min) <= now:
        raise ValueError('Provisioning profile expired')
    if 'OSX' not in profile.get('Platform', []):
        raise ValueError('Profile does not support macOS')
    if certificate not in profile.get('DeveloperCertificates', []):
        raise ValueError('Signing certificate not authorized by profile')
    if mode == 'developer-id':
        if profile.get('ProvisionedDevices') or profile.get('ProvisionsAllDevices') is not True:
            raise ValueError('Device-limited/development profile cannot ship as Developer ID')
        if not authority.startswith('Developer ID Application:'):
            raise ValueError('Helper is not signed with Developer ID Application')
        if signed.get('get-task-allow') or signed.get('com.apple.security.get-task-allow'):
            raise ValueError('Distribution helper permits debugging')
    else:
        if not authority.startswith(('Apple Development:', 'Mac Developer:')):
            raise ValueError('Expected development signing identity')
        if not device or device not in profile.get('ProvisionedDevices', []):
            raise ValueError('Development profile does not include this Mac')
    return 'Signing checks passed for ' + mode + '; Apple distribution eligibility is a separate requirement'


def output(args):
    return subprocess.run(args, check=True, capture_output=True).stdout


def inspect(app, mode, device=None):
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True, capture_output=True)
    contents = app / 'Contents'
    info = plistlib.loads((contents / 'Info.plist').read_bytes())
    signed = plistlib.loads(output(['codesign', '-d', '--entitlements', ':-', str(app)]))
    profile = plistlib.loads(output(['security', 'cms', '-D', '-i', str(contents / 'embedded.provisionprofile')]))
    details = subprocess.run(['codesign', '-dv', '--verbose=4', str(app)], check=True, capture_output=True).stderr.decode()
    authority = next((s.removeprefix('Authority=') for s in details.splitlines() if s.startswith('Authority=')), '')
    if 'runtime' not in details:
        raise ValueError('Helper lacks hardened runtime')
    with tempfile.TemporaryDirectory(prefix='pcc-cert-') as temp:
        prefix = str(Path(temp) / 'cert')
        output(['codesign', '-d', '--extract-certificates=' + prefix, str(app)])
        certificate = Path(prefix + '0').read_bytes()
    return validate(info, signed, profile, certificate, authority, mode, device)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--mode', choices=['development', 'developer-id'], default='developer-id')
    parser.add_argument('--device', help='Provisioning UDID; required in development mode')
    args = parser.parse_args()
    try:
        print(inspect(args.app, args.mode, args.device))
    except (ValueError, OSError, subprocess.CalledProcessError, plistlib.InvalidFileException) as error:
        parser.exit(1, 'PCC signing check failed: ' + str(error) + '\n')


if __name__ == '__main__':
    main()
