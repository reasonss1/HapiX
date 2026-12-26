"""Exercise local release cleanup using only disposable builds and fake Hub paths."""
import hashlib
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

import local_release


def digest(data):
    return hashlib.sha256(data).hexdigest()


class LocalReleaseTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.stage = self.root / 'build'
        self.release = self.stage / 'release'
        self.release.mkdir(parents=True)
        linux, windows, source = b'Linux build', b'Windows build', b'Source archive'
        self.archive = 'hapi-0.37.10-win32-x64.zip'
        self.source = 'hapi-local-source.tar.gz'
        self.names = ('hapi', self.source, self.archive)
        (self.release / 'hapi').write_bytes(linux)
        (self.release / self.source).write_bytes(source)
        with ZipFile(self.release / self.archive, 'w') as package:
            package.writestr('hapi.exe', windows)
        manifest = {
            'version': '0.37.10', 'tag': 'internal-v0.37.10', 'sourceCommit': 'a' * 40,
            'sha256': digest(linux), 'windowsExeSha256': digest(windows),
            'windowsArchiveSha256': digest((self.release / self.archive).read_bytes()),
            'sourceArchiveSha256': digest(source),
        }
        (self.release / 'manifest.json').write_text(json.dumps(manifest))
        self.installed = self.root / f'hapi-0.37.10-runners-{digest(linux)[:12]}'
        shutil.copytree(self.release, self.installed)
        self.copies = {
            self.stage / 'bun-linux-x64-baseline/hapi': linux,
            self.stage / 'bun-windows-x64/hapi.exe': windows,
            self.stage / self.source: source,
        }
        for path, data in self.copies.items():
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)

    def snapshot(self):
        return {p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}

    def assert_refused(self):
        before = self.snapshot()
        with self.assertRaises((ValueError, OSError)):
            local_release.cleanup(self.stage, self.installed)
        self.assertEqual(self.snapshot(), before, 'Failed validation must leave all files in place')

    def test_only_verified_duplicates_are_removed_and_cleanup_is_repeatable(self):
        for name in ('backup/hapi.db', 'backup/hapi', 'build.log', 'release/notes.txt',
                     'release/hapi-0.37.8-win32-x64.zip', 'bun-windows-x64/notes.txt'):
            path = self.stage / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b'Preserve me')
        expected = list(self.copies) + [self.release / name for name in self.names]
        kept = {p: data for p, data in self.snapshot().items() if p not in expected}
        self.assertCountEqual(local_release.cleanup(self.stage, self.installed), expected)
        self.assertEqual(self.snapshot(), kept)
        self.assertEqual(local_release.cleanup(self.stage, self.installed), [])
        self.assertEqual(self.snapshot(), kept)

    def test_build_without_optional_copies(self):
        for path in self.copies:
            path.unlink()
        self.assertCountEqual(local_release.cleanup(self.stage, self.installed),
                              [self.release / name for name in self.names])

    def test_tampering_any_copy_aborts_before_deletion(self):
        outputs = [folder / name for folder in (self.release, self.installed) for name in self.names]
        for path in [*self.copies, *outputs]:
            with self.subTest(path=path.relative_to(self.root)):
                original = path.read_bytes()
                path.write_bytes(original + b'changed')
                self.assert_refused()
                path.write_bytes(original)

    def test_missing_installed_source(self):
        (self.installed / self.source).unlink()
        self.assert_refused()

    def test_mismatched_release(self):
        path = self.release / 'manifest.json'
        manifest = json.loads(path.read_text())
        manifest.update(version='0.37.11', tag='internal-v0.37.11')
        path.write_text(json.dumps(manifest))
        self.assert_refused()

    def test_even_matching_manifests_must_describe_the_installed_directory(self):
        wrong_name = self.root / self.installed.name.replace('0.37.10', '0.37.11')
        self.installed = self.installed.rename(wrong_name)
        self.assert_refused()

    def test_windows_binary_must_be_recoverable_from_the_verified_zip(self):
        archive = self.installed / self.archive
        with ZipFile(archive, 'w') as package:
            package.writestr('hapi.exe', b'different build')
        shutil.copyfile(archive, self.release / self.archive)
        manifest = json.loads((self.installed / 'manifest.json').read_text())
        manifest['windowsArchiveSha256'] = digest(archive.read_bytes())
        for directory in (self.installed, self.release):
            (directory / 'manifest.json').write_text(json.dumps(manifest))
        self.assert_refused()

    def test_link_to_an_installed_file_is_never_a_build_copy(self):
        path = self.release / 'hapi'
        path.unlink()
        path.symlink_to(self.installed / 'hapi')
        self.assert_refused()
        self.assertTrue(path.is_symlink())

    def test_link_to_installed_directory_is_not_staging(self):
        self.release.rename(self.stage / 'saved-release')
        self.release.symlink_to(self.installed, target_is_directory=True)
        self.assert_refused()
        self.assertTrue(self.release.is_symlink())

    def test_failed_activation_skips_cleanup(self):
        (self.stage / 'activate.py').write_text('raise SystemExit(3)\n')
        before = self.snapshot()
        with patch.object(local_release, 'installed_release') as installed, \
                patch.object(local_release, 'cleanup') as cleanup:
            with self.assertRaises(subprocess.CalledProcessError):
                local_release.activate(self.stage)
        installed.assert_not_called()
        cleanup.assert_not_called()
        self.assertEqual(self.snapshot(), before)

    def test_successful_activation_rechecks_the_active_release(self):
        (self.stage / 'activate.py').write_text(
            'from pathlib import Path\nPath(__file__).with_name("activated").touch()\n'
        )

        def active():
            self.assertTrue((self.stage / 'activated').exists())
            return self.installed

        with patch.object(local_release, 'installed_release', side_effect=active):
            local_release.activate(self.stage)
        self.assertTrue((self.installed / 'hapi').exists())
        self.assertFalse((self.release / 'hapi').exists())
