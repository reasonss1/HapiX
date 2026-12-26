"""Activate one local Hub build, then remove its verified staging copies."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import urllib.request
import zipfile


def installed_release() -> Path:
    pid = subprocess.check_output(
        ['systemctl', '--user', 'show', 'hapi-hub.service', '-p', 'MainPID', '--value'],
        text=True,
    ).strip()
    exe = Path('/proc', pid, 'exe').readlink()
    releases = Path.home() / '.hapi/releases'
    if exe.name != 'hapi' or exe.parent.parent != releases:
        raise ValueError('Hub is not running from the versioned release directory')
    with urllib.request.urlopen('http://127.0.0.1:3006/health', timeout=5) as response:
        health = json.load(response)
    manifest = json.loads((exe.parent / 'manifest.json').read_bytes())
    if health.get('status') != 'ok' or health.get('appVersion') != manifest['version']:
        raise ValueError('Hub health or version mismatch')
    return exe.parent


def regular(path: Path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or path.resolve() != path:
        raise ValueError(f'Expected a regular file without symlinks: {path}')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def digest(path: Path) -> str:
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def cleanup(stage: Path, installed: Path) -> list[Path]:
    """Preflight the whole set before unlinking anything. Never walk or remove directories."""
    built = stage / 'release'
    for path in (stage, built, installed):
        if path.resolve() != path or not path.is_dir():
            raise ValueError(f'Expected a real directory: {path}')
    if installed.is_relative_to(stage) or stage.is_relative_to(installed):
        raise ValueError('Staging and installed directories overlap')
    for path in (built, installed):
        regular(path / 'manifest.json')
    manifest = json.loads((installed / 'manifest.json').read_bytes())
    if manifest != json.loads((built / 'manifest.json').read_bytes()):
        raise ValueError('Staged and installed manifests differ')
    version = manifest['version']
    if (not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version)
            or manifest['tag'] != f'internal-v{version}'
            or not re.fullmatch(r'[0-9a-f]{40}', manifest['sourceCommit'])
            or installed.name != f"hapi-{version}-runners-{manifest['sha256'][:12]}"):
        raise ValueError('Release identity mismatch')

    windows = f'hapi-{version}-win32-x64.zip'
    source = 'hapi-local-source.tar.gz'
    checks = {'hapi': manifest['sha256'], windows: manifest['windowsArchiveSha256'],
              source: manifest['sourceArchiveSha256']}
    for name, expected in checks.items():
        path = installed / name
        regular(path)
        if digest(path) != expected:
            raise ValueError(f'Installed file mismatch: {path}')
    # The unpacked Windows binary is disposable only if recoverable from the real ZIP.
    with zipfile.ZipFile(installed / windows) as archive:
        if archive.namelist() != ['hapi.exe']:
            raise ValueError('Unexpected Windows archive contents')
        with archive.open('hapi.exe') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != manifest['windowsExeSha256']:
                raise ValueError('Windows executable mismatch')

    copies = {built / name: sha for name, sha in checks.items()}
    copies.update({
        stage / 'bun-linux-x64-baseline/hapi': checks['hapi'],
        stage / 'bun-windows-x64/hapi.exe': manifest['windowsExeSha256'],
        stage / source: checks[source],
    })
    verified = {}
    for path, expected in copies.items():
        if path.resolve() != path:
            raise ValueError(f'Symlink in staging path: {path}')
        if not path.exists():  # Optional output or already cleaned on a previous run.
            continue
        verified[path] = regular(path)
        if digest(path) != expected:
            raise ValueError(f'Staged file mismatch: {path}')
    for path, identity in verified.items():
        if not os.access(path.parent, os.W_OK | os.X_OK):
            raise ValueError(f'Staging directory is not writable: {path.parent}')
        if regular(path) != identity:
            raise ValueError(f'Staged file changed during verification: {path}')
    for path in verified:
        path.unlink()
    return list(verified)


def activate(stage: Path) -> list[Path]:
    # The existing host-specific activator owns its rollout lock, smoke tests and rollback.
    # A cleanup error after it returns must never roll back a healthy Hub.
    regular(stage / 'activate.py')
    subprocess.run([sys.executable, str(stage / 'activate.py')], check=True)
    print('Activation succeeded. Verifying staging copies before cleanup.', flush=True)
    return cleanup(stage, installed_release())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path, help='Dedicated build directory directly under ~/work')
    parser.add_argument('--cleanup-only', action='store_true', help='Retry cleanup without activating')
    args = parser.parse_args()
    stage = args.stage.expanduser().absolute()
    if (stage.parent != Path.home() / 'work' or stage.resolve() != stage
            or (stage / '.git').exists() or (stage / 'release').is_symlink()):
        parser.error('Use a dedicated non-symlink staging directory under ~/work')
    before = shutil.disk_usage(stage).free
    try:
        removed = cleanup(stage, installed_release()) if args.cleanup_only else activate(stage)
    except subprocess.CalledProcessError as error:
        if not args.cleanup_only and str(stage / 'activate.py') in error.cmd:
            parser.exit(1, 'Activation failed. Skipped cleanup. See the activation log.\n')
        parser.exit(2, f'Cannot verify the running Hub. Retry with --cleanup-only. {error}\n')
    except (ValueError, OSError, KeyError, TypeError, zipfile.BadZipFile) as error:
        parser.exit(2, f'Release verification or cleanup stopped: {error}\n')
    delta = (shutil.disk_usage(stage).free - before) / (1024 * 1024)
    print(f'Cleaned {len(removed)} verified staging copies. Free space change: {delta:+.1f} MiB.')
    for path in removed:
        print(path.relative_to(stage))


if __name__ == '__main__':
    main()
