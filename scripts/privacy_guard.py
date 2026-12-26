#!/usr/bin/env python3
"""Offline HapiX Git privacy checks. Use only Git objects, never working files."""
import collections
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HOOKS = {
    'pre-commit': 'staged',
    'pre-merge-commit': 'staged',
    'commit-msg': 'message',
    'pre-push': 'push',
}
MARKER = '# Managed by HapiX privacy guard'
SCANNER = 'hapix-privacy.py'
MAX_BYTES = 16 * 1024 * 1024
OID = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})')
PRIVATE_PATH = re.compile(
    r'(?:^|/)(?:\.hapi|\.hermes|\.codex|\.ssh|\.aws|\.gnupg|\.kube|backups?|db[-_]backups?)(?:/|$)'
    r'|(?:^|/)(?:\.env(?:\..*)?|\.envrc|\.netrc|\.pypirc|\.git-credentials|\.npmrc|'
    r'id_(?:rsa|dsa|ecdsa|ed25519)|settings\.json|(?:config|settings)\.local\..+|'
    r'config\.toml|(?:config\.private|private\.config)\..+|local\.properties|google-services\.json|'
    r'(?:auth|credentials?|secrets?|tokens?)(?:\.[^/]*)?\.(?:json|ya?ml|toml|ini))$'
    r'|\.(?:sqlite[23]?|db3?|rdb|dump|bak\d*|backup|bkp|old|orig)(?:[._-].*)?$'
    r'|(?:^|/)(?:backup|dump)[-_.][^/]*\.(?:json|jsonl|sql|csv|txt)$'
    r'|\.(?:key|pem|p12|pfx|kdbx|jks|keystore|log|sql\.gz|swp)$|~$',
    re.I,
)
ARCHIVE = re.compile(r'\.(?:zip|7z|rar|tar|tgz|tbz2?|gz|bz2|xz|zst|sqlitedb)$', re.I)
EMAIL = re.compile(r'(?<![\w.+-])[a-z0-9_.%+-]{1,64}@([a-z0-9.-]+\.[a-z]{2,63})\b', re.I | re.ASCII)
EXAMPLE_DOMAIN = re.compile(
    r'(?:^|\.)(?:example\.(?:com|net|org)|test|example|invalid|localhost|'
    r'users\.noreply\.github\.com|noreply\.github\.com)$', re.I
)
RULES = [
    ('private key', re.compile(r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----')),
    ('access token', re.compile(
        r'(?<![\w-])(?:gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|sk-[\w-]{16,}|'
        r'(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{32,}|xox[baprs]-[\w-]{12,}|'
        r'glpat-[\w-]{16,}|eyJ[\w-]{8,}\.[\w-]{6,}\.[\w-]{8,})', re.ASCII)),
    ('embedded credentials', re.compile(r'(?i)\b(?:https?|socks5|postgres(?:ql)?|mysql|redis|mongodb)://[^\s/@:]+:[^\s/@]+@')),
    ('authorization header', re.compile(r'(?i)\b(?:bearer|basic)\s+[a-z\d.+/=_-]{16,}')),
    ('phone number', re.compile(
        r'(?<![\w.])(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?![\w.])'
        r'|(?<!\w)\+[1-9]\d{0,2}[ -]?(?:\(\d{2,4}\)|\d{2,4})[ -]?\d{3,4}[ -]?\d{4}\b', re.ASCII)),
    ('identity number', re.compile(r'(?<!\w)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])\d{3}[\dXx](?!\w)', re.ASCII)),
    ('personal home directory', re.compile(r'(?:[a-z]:[\\/]+Users[\\/]+|/(?:home|Users)/)(?!(?:runner|user|test|example|ubuntu|bun|me)[/\\\s])[^/\\\s"\x27$<>]+[/\\]', re.I)),
    ('database dump', re.compile(r'^(?:-- (?:PostgreSQL database dump|MySQL dump)|SQLite format 3\x00)', re.I)),
]
ASSIGNMENT = re.compile(
    r'''(?ix)(?<![a-z0-9])(?:[a-z0-9_]+[_-])?(?:api[_-]?key|(?:cli[_-]?api|auth|access|refresh|bot|github)?[_-]?token|'''
    r'''password|passwd|client[_-]?secret|secret(?:[_-]?key)?|relay[_-]?auth[_-]?key|_authToken)'''
    r'''["']?\s*[:=]\s*(["']?)([a-z0-9_+./=!@#%:-]{8,})\1(?=$|[\s,;&}\]])'''
)
PLACEHOLDER = re.compile(
    r'(?i)^(?:example|dummy|fake|test|fixture|mock|placeholder|redacted|your)[_-]|'
    r'^(?:process\.env\.|import\.meta\.env\.|undefined$|REDACTED$|saved-token$)'
)


class Refused(Exception):
    pass


def git(*args, data=None):
    return subprocess.run(['git', '--no-replace-objects', *args], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout


def common_dir():
    return Path(os.fsdecode(git('rev-parse', '--git-common-dir').rstrip(b'\n'))).resolve()


def private_terms():
    path = common_dir() / 'hapix-private-patterns'
    if not path.exists():
        return ()
    return tuple(line.strip().casefold() for line in path.read_text('utf-8').splitlines()
                 if line.strip() and not line.lstrip().startswith('#'))


def reason(text, terms):
    folded = text.casefold()
    if any(term in folded for term in terms):
        return 'private local identifier'
    for kind, regex in RULES:
        if regex.search(text):
            return kind
    for match in EMAIL.finditer(text):
        if not EXAMPLE_DOMAIN.search(match.group(1)):
            return 'personal email address'
    for match in ASSIGNMENT.finditer(text):
        value = match.group(2)
        if PLACEHOLDER.search(value) and len(value) < 24:
            continue
        if not match.group(1) and re.fullmatch(r'(?:settings|process|config|options|env|import)(?:\.\w+)+', value):
            continue
        if match.group(1) or '=' in match.group(0) or not value.isidentifier() or any(c.isdigit() for c in value):
            return 'possible credential'
    return None


def scan_lines(text, terms, source, previous=''):
    # Skip unchanged lines in existing sources, including inherited examples.
    unchanged = collections.Counter(previous.splitlines())
    for number, line in enumerate(text.splitlines(), 1):
        if unchanged[line]:
            unchanged[line] -= 1
            continue
        kind = reason(line, terms)
        if kind:
            raise Refused(f'{source}:{number} ({kind})')


def decode(data):
    if data.startswith((b'\xff\xfe\0\0', b'\0\0\xfe\xff')):
        return data.decode('utf-32')
    if data.startswith((b'\xff\xfe', b'\xfe\xff')):
        return data.decode('utf-16')
    return data.decode('utf-8-sig', errors='replace')


def check_path(name, terms):
    # Never echo a filename containing sensitive text or terminal controls.
    if not name.isprintable() or reason(name, terms):
        raise Refused('private or unsafe filename (path hidden)')
    if PRIVATE_PATH.search(name) and name != 'cli/.npmrc':
        raise Refused(f'{name} (database, personal configuration or backup)')
    if ARCHIVE.search(name):
        raise Refused(f'{name} (archive, submit the reviewed source files instead)')


def read_blob(oid):
    if int(git('cat-file', '-s', oid)) > MAX_BYTES:
        raise Refused('file exceeds the 16 MiB local scan limit')
    return git('cat-file', 'blob', oid)


def changes(terms, *command):
    records = iter(git(*command, '--no-ext-diff', '--raw', '--no-abbrev', '--no-renames',
                       '-r', '-z', '--diff-filter=ACMT', '--').split(b'\0'))
    for header in records:
        if not header:
            break
        _, mode, old, new, _ = header.decode('ascii').split()
        name = os.fsdecode(next(records))
        check_path(name, terms)
        if mode == '160000':  # A gitlink contains just the submodule commit ID.
            continue
        data = read_blob(new)
        if data.startswith((b'SQLite format 3\0', b'PGDMP', b'\x37\x7f\x06\x82', b'\x37\x7f\x06\x83')):
            raise Refused(f'{name} (database content)')
        if data.startswith((b'PK\x03\x04', b'\x1f\x8b', b'7z\xbc\xaf\x27\x1c', b'Rar!', b'\xfd7zXZ\0')) or data[257:262] == b'ustar':
            raise Refused(f'{name} (archive content)')
        previous = ''
        if old.strip('0') and not header.startswith(b':160000'):
            previous = decode(read_blob(old))
        scan_lines(decode(data), terms, name, previous)


def identities(terms):
    for var in ('GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'):
        scan_lines(git('var', var).decode('utf-8', 'replace'), terms, var)


def push(terms, remote):
    tips, exclusions = set(), set()
    for line in sys.stdin.buffer:
        _, oid, destination, old = line.decode('utf-8', 'replace').split()
        if not OID.fullmatch(oid) or not OID.fullmatch(old):
            raise Refused('invalid push metadata')
        if not oid.strip('0'):  # deleting a ref transfers no new objects
            continue
        scan_lines(destination, terms, 'remote ref')
        if old.strip('0'):
            exclusions.add(git('rev-parse', '--verify', old + '^{commit}').strip().decode())
        elif remote and not remote.startswith('-') and '/' not in remote:
            # New branch or tag: exclude the known history of this destination only.
            exclusions.update(git('for-each-ref', '--format=%(objectname)',
                                  'refs/remotes/' + remote + '/').decode().splitlines())
        while git('cat-file', '-t', oid).strip() == b'tag':
            tag = git('cat-file', 'tag', oid)
            scan_lines(decode(tag), terms, 'tag ' + oid[:10])
            oid = tag.splitlines()[0].split()[1].decode()
        if git('cat-file', '-t', oid).strip() != b'commit':
            raise Refused('only commits and tags pointing to commits can be pushed')
        tips.add(oid)
    if not tips:
        return
    revisions = list(tips) + ['^' + oid for oid in exclusions]
    history = git('rev-list', '--stdin', data=('\n'.join(revisions) + '\n').encode())
    for oid in history.decode().splitlines():
        raw = git('cat-file', 'commit', oid)
        headers, _, message = raw.partition(b'\n\n')
        parent = None
        for line in headers.splitlines():
            if line.startswith(b'parent ') and parent is None:
                parent = line[7:].decode()
            if line.startswith((b'author ', b'committer ')):
                scan_lines(decode(line), terms, 'commit identity ' + oid[:10])
        scan_lines(decode(message), terms, 'commit message ' + oid[:10])
        try:
            args = [parent, oid] if parent else ['--root', oid]
            changes(terms, 'diff-tree', '--no-commit-id', *args)
        except Refused as error:
            raise Refused(oid[:10] + ' ' + str(error)) from None


def install():
    if subprocess.run(['git', 'config', '--get', 'core.hooksPath'], stdout=subprocess.DEVNULL).returncode != 1:
        raise Refused('custom core.hooksPath configured, integrate the checks with your existing hooks')
    hooks = common_dir() / 'hooks'
    hooks.mkdir(exist_ok=True)
    if hooks.is_symlink():
        raise Refused('cannot replace a linked hooks directory')
    # Copy a trusted snapshot, so switching branches cannot turn protection off.
    files = {SCANNER: (MARKER + '\n').encode() + Path(__file__).read_bytes()}
    for name, action in HOOKS.items():
        files[name] = f'''#!/bin/sh
{MARKER}
for python in python3 python py; do
    if "$python" -I -c 'import sys; sys.exit(sys.version_info < (3, 9))' >/dev/null 2>&1; then
        exec "$python" -I -B "$(dirname "$0")/{SCANNER}" {action} "$@"
    fi
done
echo "HapiX privacy check requires Python 3" >&2
exit 1
'''.encode()
    for name in files:
        path = hooks / name
        if path.is_symlink() or (path.exists() and MARKER.encode() not in path.read_bytes().splitlines()[:2]):
            raise Refused(f'existing {name} left intact, integrate manually')
    for name, data in files.items():
        with tempfile.NamedTemporaryFile(dir=hooks, delete=False) as tmp:
            tmp.write(data)
        os.chmod(tmp.name, 0o755)
        os.replace(tmp.name, hooks / name)
    print('HapiX privacy hooks installed.')


def main():
    action, *args = sys.argv[1:]
    if action == 'install':
        install()
        return
    terms = private_terms()
    if action == 'staged':
        identities(terms)
        changes(terms, 'diff', '--cached')
    elif action == 'message':
        scan_lines(decode(Path(args[0]).read_bytes()), terms, 'commit message')
    elif action == 'push':
        push(terms, args[0] if args else '')
    else:
        raise Refused('unknown check')


if __name__ == '__main__':
    try:
        main()
    except Refused as error:
        sys.exit(f'HapiX privacy check blocked this operation: {error}. Remove private data and retry.')
    except (OSError, subprocess.CalledProcessError, ValueError, IndexError, StopIteration):
        sys.exit('HapiX privacy check could not complete. Check Git history, hook installation and file encoding.')
