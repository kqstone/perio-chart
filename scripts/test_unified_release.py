import unittest
from unittest import mock

import unified_release as ur


class DecideBuildTest(unittest.TestCase):
    def test_force(self):
        self.assertTrue(ur.decide_build({"source_sha": "x"}, [], True)[0])

    def test_no_previous(self):
        self.assertTrue(ur.decide_build(None, [], False)[0])

    def test_sha_not_in_history(self):
        with mock.patch.object(ur, "is_ancestor", return_value=False):
            self.assertTrue(
                ur.decide_build({"source_sha": "x"}, [], False)[0])

    def test_changed(self):
        with mock.patch.object(ur, "is_ancestor", return_value=True), \
                mock.patch.object(ur, "changed_since", return_value=True):
            self.assertTrue(
                ur.decide_build({"source_sha": "x"}, [], False)[0])

    def test_unchanged_copies(self):
        with mock.patch.object(ur, "is_ancestor", return_value=True), \
                mock.patch.object(ur, "changed_since", return_value=False):
            self.assertFalse(
                ur.decide_build({"source_sha": "x"}, [], False)[0])


class SeedBuildNumberTest(unittest.TestCase):
    def test_seed_above_legacy_releases(self):
        releases = [
            {"tag_name": "mobile-v0.1.0-build.42"},
            {"tag_name": "mobile-v0.1.0-build.41"},
            {"tag_name": "client-v0.1.0-build.99"},
        ]
        self.assertEqual(
            ur.seed_build_number(releases, ("mobile-v",)), 43)
        self.assertEqual(
            ur.seed_build_number(releases, ("client-v", "desktop-v")), 100)
        self.assertEqual(ur.seed_build_number(releases, ()), 1)


class PreviousBundleTest(unittest.TestCase):
    def test_latest_non_draft_bundle(self):
        releases = [
            {"tag_name": "bundle-20261223.1", "draft": False,
             "created_at": "2026-12-23T00:00:00Z"},
            {"tag_name": "bundle-20261223.2", "draft": True,
             "created_at": "2026-12-23T01:00:00Z"},
            {"tag_name": "mobile-v0.1.0-build.42", "draft": False,
             "created_at": "2026-12-23T02:00:00Z"},
        ]
        self.assertEqual(
            ur.previous_bundle(releases)["tag_name"], "bundle-20261223.1")


if __name__ == "__main__":
    unittest.main()
