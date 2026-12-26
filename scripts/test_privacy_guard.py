"""Exercise installed privacy hooks against disposable, local-only Git repositories."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCANNER = Path(__file__).with_name('privacy_guard.py')
EMAIL = 'person' + '@' + 'sample-company.org'
TOKEN = 'ghp' + '_' + 'Ab5jRl92XvtQ' * 3


class PrivacyGuardTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.repo = self.home / 'working copy'
        self.repo.mkdir()
        self.env = {k: v for k, v in os.environ.items() if k in (
            'PATH', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
        )}
        self.env.update(HOME=str(self.home), USERPROFILE=str(self.home),
                        XDG_CONFIG_HOME=str(self.home / 'config'), GIT_CONFIG_NOSYSTEM='1',
                        GIT_ALLOW_PROTOCOL='file', GIT_TERMINAL_PROMPT='0', PYTHONUTF8='1')
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Test')
        self.git('config', 'user.email', 'test@example.test')
        self.git('init', '-q', '--bare', str(self.home / 'remote.git'))
        self.git('remote', 'add', 'origin', str(self.home / 'remote.git'))
        (self.repo / 'scripts').mkdir()
        shutil.copyfile(SCANNER, self.repo / 'scripts' / SCANNER.name)
        shutil.copyfile(SCANNER.parent.parent / '.gitignore', self.repo / '.gitignore')
        self.git('add', '.gitignore')
        self.git('commit', '-qm', 'Initial state')
        self.guard('install')

    def execute(self, *args, cwd=None, reject=False):
        result = subprocess.run(args, cwd=cwd or self.repo, env=self.env, timeout=20,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        output = result.stdout.decode('utf-8', errors='replace')
        self.assertEqual(result.returncode != 0, reject, output)
        self.assertNotIn('Traceback (most recent call last)', output)
        return output

    def git(self, *args, **kwargs):
        return self.execute('git', *args, **kwargs)

    def guard(self, *args, **kwargs):
        return self.execute(sys.executable, '-B', 'scripts/privacy_guard.py', *args, **kwargs)

    def test_installation_is_repeatable_and_respects_existing_hooks(self):
        self.guard('install')
        hooks = self.repo / '.git' / 'hooks'
        for name in ('pre-commit', 'pre-merge-commit', 'commit-msg', 'pre-push'):
            self.assertTrue(os.access(hooks / name, os.X_OK), name)
        custom = b'#!/bin/sh\nexit 42\n'
        (hooks / 'pre-push').write_bytes(custom)
        self.guard('install', reject=True)
        self.assertEqual((hooks / 'pre-push').read_bytes(), custom)

    def test_index_is_checked_independently_of_worktree(self):
        note = self.repo / 'draft text.txt'
        note.write_text('contact test@example.com', encoding='utf-8')
        self.git('add', note.name)
        note.write_text(TOKEN, encoding='utf-8')
        self.git('commit', '-qm', 'Clean index')
        self.git('add', note.name)
        note.write_text('clean', encoding='utf-8')
        self.assertNotIn(TOKEN, self.guard('staged', reject=True))
        self.assertNotIn(TOKEN, self.git('commit', '-qm', 'Unsafe index', reject=True))
        self.assertEqual(self.git('rev-list', '--count', 'HEAD').strip(), '2')

    def test_force_added_private_paths_are_blocked(self):
        for path in ('hapi.db', 'data.sqlite3-wal', '.hapi/settings.json',
                     '.env.local', 'config.bak', 'backup/hapi.json'):
            with self.subTest(path=path):
                file = self.repo / path
                file.parent.mkdir(exist_ok=True)
                file.write_bytes(b'{}')
                self.git('check-ignore', '-q', path)
                self.git('add', '-f', path)
                self.git('commit', '-qm', 'Force added', reject=True)
                self.git('reset', '-q', 'HEAD', '--', path)

    def test_disguised_database_and_private_content_are_blocked(self):
        note = self.repo / 'notes.txt'
        note.write_bytes(b'SQLite format 3\0' + bytes(128))
        self.git('add', note.name)
        self.git('commit', '-qm', 'Database', reject=True)
        for value in (EMAIL, '139' + '0000' + '0000', TOKEN, 'sk' + '-' + 'bN5619PjKs3x' * 4):
            with self.subTest(kind=value[:2]):
                note.write_text('联系人 ' + value, encoding='utf-8')
                self.git('add', note.name)
                self.assertNotIn(value, self.git('commit', '-qm', 'Private data', reject=True))

    def test_placeholder_and_configuration_references_are_not_credentials(self):
        path = self.repo / 'install.cjs'
        path.write_text("const token = settings.cliApiToken || accessToken\n"
                        "const apiKey = process.env.HAPI_CLI_API_TOKEN\n"
                        "const owner = 'user@users.noreply.github.com'\n", encoding='utf-8')
        self.git('add', path.name)
        self.git('commit', '-qm', 'Installer')
        self.git('push', 'origin', 'main')

    def test_private_config_values_archives_and_identity(self):
        note = self.repo / 'notes.txt'
        for data in [b'PK\x03\x04' + bytes(64),
                     ('{"apiKey": "' + 'actual' + '-value12345"}').encode(),
                     ('-----BEGIN ' + 'OPENSSH PRIVATE KEY-----').encode(),
                     ('110101' + '19900101' + '123X').encode(),
                     EMAIL.encode('utf-16')]:
            note.write_bytes(data)
            self.git('add', note.name)
            self.git('commit', '-qm', 'Private document', reject=True)
        self.git('reset', '-q', 'HEAD', '--', note.name)
        output = self.git('-c', 'user.email=' + EMAIL, 'commit', '--allow-empty', '-qm', 'Identity', reject=True)
        self.assertNotIn(EMAIL, output)

    def test_commit_message_is_checked(self):
        output = self.git('commit', '--allow-empty', '-qm', 'Notes', '-m', EMAIL, reject=True)
        self.assertNotIn(EMAIL, output)

    def test_linked_worktree_uses_common_private_patterns_without_tracked_scripts(self):
        other = self.home / 'linked'
        self.git('worktree', 'add', '-q', '-b', 'topic', str(other))
        private = 'Private project label'
        patterns = self.repo / '.git' / 'hapix-private-patterns'
        patterns.write_text(private + '\n', encoding='utf-8')
        (other / 'notes').write_text(private, encoding='utf-8')
        self.git('add', 'notes', cwd=other)
        output = self.git('commit', '-qm', 'Linked', cwd=other, reject=True)
        self.assertNotIn(private, output)
        patterns.unlink()
        self.git('commit', '-qm', 'Linked', cwd=other)

    def test_first_push_checks_every_commit_even_if_later_deleted(self):
        (self.repo / 'notes').write_text(TOKEN, encoding='utf-8')
        self.git('add', 'notes')
        self.git('-c', 'core.hooksPath=unused', 'commit', '-qm', 'Imported history')
        self.git('rm', '-q', 'notes')
        self.git('commit', '-qm', 'Remove notes')
        output = self.git('push', 'origin', 'main', reject=True)
        self.assertNotIn(TOKEN, output)
        self.assertFalse(self.git('ls-remote', 'origin').strip())

    def test_new_branch_push_and_another_change_in_the_same_push(self):
        self.git('push', 'origin', 'main')
        before = self.git('ls-remote', 'origin')
        self.git('branch', 'clean')
        self.git('switch', '-qc', 'other')
        (self.repo / 'cache.db').write_bytes(b'data')
        self.git('add', '-f', 'cache.db')
        self.git('-c', 'core.hooksPath=unused', 'commit', '-qm', 'Imported')
        self.git('push', 'origin', 'clean', 'other', reject=True)
        self.assertEqual(self.git('ls-remote', 'origin'), before)

    def test_clean_push_then_unsafe_tag_and_incremental_push(self):
        self.git('push', 'origin', 'main')
        before = self.git('ls-remote', 'origin')
        self.assertIn('refs/heads/main', before)
        self.git('tag', '-a', 'review', '-m', EMAIL)
        self.assertNotIn(EMAIL, self.git('push', 'origin', 'refs/tags/review', reject=True))
        self.git('-c', 'core.hooksPath=unused', 'commit', '--allow-empty', '-qm', EMAIL)
        self.assertNotIn(EMAIL, self.git('push', 'origin', 'main', reject=True))
        self.assertEqual(self.git('ls-remote', 'origin'), before)


if __name__ == '__main__':
    unittest.main()
