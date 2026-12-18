import copy
import datetime
import unittest
from check_pcc import validate, KEY, TEAM, BUNDLE


class SigningTests(unittest.TestCase):
    def setUp(self):
        self.info = {'CFBundleIdentifier': BUNDLE}
        self.signed = {KEY: True, 'com.apple.application-identifier': TEAM + '.' + BUNDLE,
                       'com.apple.developer.team-identifier': TEAM}
        self.profile = {'Entitlements': copy.deepcopy(self.signed), 'Platform': ['OSX'],
                        'ExpirationDate': datetime.datetime.now() + datetime.timedelta(days=1),
                        'DeveloperCertificates': [b'leaf'], 'ProvisionedDevices': ['this-mac']}

    def check(self, mode='development', authority='Apple Development: Test', cert=b'leaf'):
        return validate(self.info, self.signed, self.profile, cert, authority, mode, 'this-mac')

    def test_development_profile_passes_only_for_registered_mac(self):
        self.assertIn('passed', self.check())
        self.profile['ProvisionedDevices'] = ['another-mac']
        with self.assertRaisesRegex(ValueError, 'this Mac'): self.check()

    def test_development_profile_cannot_be_used_for_developer_id(self):
        with self.assertRaisesRegex(ValueError, 'cannot ship'): self.check('developer-id')

    def test_distribution_requires_correct_certificate_type(self):
        self.profile.pop('ProvisionedDevices')
        self.profile['ProvisionsAllDevices'] = True
        with self.assertRaisesRegex(ValueError, 'Developer ID Application'): self.check('developer-id')
        self.assertIn('separate requirement', self.check('developer-id', 'Developer ID Application: Test'))

    def test_missing_pcc(self):
        for target in [self.signed, self.profile['Entitlements']]:
            target[KEY] = False
            with self.assertRaisesRegex(ValueError, 'entitlement missing'): self.check()
            target[KEY] = True

    def test_wrong_identity(self):
        self.profile['Entitlements']['com.apple.application-identifier'] = TEAM + '.other'
        with self.assertRaisesRegex(ValueError, 'identity mismatch'): self.check()

    def test_expired_profile(self):
        self.profile['ExpirationDate'] = datetime.datetime.min
        with self.assertRaisesRegex(ValueError, 'expired'): self.check()

    def test_wrong_platform(self):
        self.profile['Platform'] = ['iOS']
        with self.assertRaisesRegex(ValueError, 'macOS'): self.check()

    def test_wrong_certificate(self):
        with self.assertRaisesRegex(ValueError, 'certificate not authorized'): self.check(cert=b'other')

    def test_distribution_disallows_debugging(self):
        self.profile.pop('ProvisionedDevices')
        self.profile['ProvisionsAllDevices'] = True
        self.signed['com.apple.security.get-task-allow'] = True
        with self.assertRaisesRegex(ValueError, 'debugging'): self.check('developer-id', 'Developer ID Application: Test')


if __name__ == '__main__':
    unittest.main()
