# HapiX internal releases

A Git tag identifies the source revision. Local Hub deployments can serve their own Runner builds without uploading a GitHub release. For those deployments, use **Settings → Devices** on your Hub.

When a prerelease has been published, Linux x64 devices can download a compiled binary from an **internal prerelease** in [reasonss1/HapiX](https://github.com/reasonss1/HapiX/releases). They do not need Git, Bun, npm, or a source checkout. The binary includes the CLI, Runner, Hub, and web assets. The Hub can also distribute a separately packaged Windows x64 build.

Choose the same release tag on every device. Download `hapi-linux-x64.tar.gz`, or use the release's `download-internal.sh` helper. Check `release-manifest.json` for the full source commit and `checksums.txt` for SHA-256 hashes; the CLI version alone may match an upstream version.

Substitute the selected release tag for `TAG`:

```sh
curl --http1.1 -fsSL https://github.com/reasonss1/HapiX/releases/download/TAG/download-internal.sh | sh -s -- TAG
```

The helper downloads the archive, verifies its SHA-256 hash and manifest, and checks the extracted executable. It saves the result under `$HAPI_HOME/internal-releases/TAG` (default `~/.hapi/internal-releases/TAG`). It does not replace the installation or restart any process.

Ask the device's agent to activate the verified binary using its existing installation and supervision method. Preserve the old executable, Hub URL, credentials, HAPI home, and workspace arguments. Confirm that changing or restarting the Runner will not terminate existing sessions through the supervisor's process-group policy. When a safe handoff is unavailable, finish staging and report what prevents activation. The Hub host also needs its Hub/web process switched to the new binary; other devices only need their CLI/Runner switched.

After activation, verify that the device is online, advertises `agent-tool-updates`, and can inspect agent versions. Existing sessions keep their running code; they are not upgraded in place.

## Automatic Runner updates

The Hub announces its version when a managed Runner connects or reconnects. An offline device catches up on its next connection. The device checks for a newer numeric release, downloads the matching build from its paired Hub and verifies the size, SHA-256 digest and executable version. It waits for its sessions to finish and checks again immediately before switching. If the new Runner fails to register, the installer attempts to restore the previous version. Failed updates wait at least ten minutes before retrying the same release.

This applies to Windows x64 installations with the visible HapiX supervisor and Linux x64 installations with the enrollment-managed systemd user service and Node.js. Standalone binaries, npm installations, custom services and the Hub itself keep their existing upgrade procedure.

Older devices need one manual upgrade to receive future releases. On Linux, run the installation command from **Settings → Devices** again in the enrolled project directory. On Windows, run the following in PowerShell with the account that installed the Runner.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\HAPI-Runner\runner.ps1" -Action Upgrade
```

Check **Settings → Devices** for the current version and automatic update indicator. To opt out, set `HAPI_RUNNER_AUTO_UPDATE=0` in the supervisor environment or create an empty file named `disable-runner-auto-update` in the Runner's HAPI home. On Windows the directory is `%LOCALAPPDATA%\HAPI-Runner\data`. Restart the Runner after changing the setting.

## Build a new internal release

Every release must have a strictly newer numeric HapiX version, including installer hotfixes and releases that change only the Hub or Runner. Increment the patch version for fixes.

From the repository root, use the existing version helper, refresh the lockfile, then validate against the versions running on the deployment targets. For example, to release `0.37.10` when the latest deployed version is `0.37.9`:

```sh
bun -e 'import { updateReleaseVersions } from "./cli/scripts/release-version.ts"; updateReleaseVersions(process.cwd(), "0.37.10")'
bun install --lockfile-only
bun scripts/check-internal-release-version.mjs internal-v0.37.10 0.37.9
```

Commit the code and version changes together. Create an immutable `internal-v<version>` tag on the tested commit. With GitHub Actions enabled, pushing this tag to `reasonss1/HapiX` triggers a public prerelease. CI requires the tag, CLI version and shared version to agree, and the version to be newer than earlier internal tags. It builds and smoke-tests the Linux x64 executable, packages it with the commit and hashes, and publishes a prerelease in HapiX. For manual Hub or Runner deployments, run the same version check before building and package the exact Git commit that passed it.

Activate the build on the Hub and each target Runner using the release manifest for that commit. Compare the reported version and executable hash after each activation. If an already published release needs a fix, increment the version again and create a new tag.

## Local Hub activation and cleanup

For the local HapiX Linux Hub, use a fresh private build directory directly under
`~/work` for each version. Pass it as `--outdir "$stage"` to the CLI builds.
Keep the checkout separate and the staging directories writable.
The host-specific `$stage/activate.py` must install
independent copies in `~/.hapi/releases/hapi-<version>-runners-<first 12 chars of Linux SHA-256>`,
verify the live Hub and both Runner downloads, and exit nonzero after any failure
or rollback. Keep activation and cleanup outside the build command.

Run the following from the repository root **only for an authorized deployment**.
This command runs the stage's trusted activation script once, then cleans up.

```sh
bun run release:local "$stage"
```

The wrapper uses Python 3.11+, the user service `hapi-hub.service`, and
`http://127.0.0.1:3006/health`. It checks the running executable, version and
identical staged and installed `manifest.json` records. The manifest must contain
`version`, `tag`, `sourceCommit`, `sha256`, `sourceArchiveSha256`,
`windowsArchiveSha256` and `windowsExeSha256`. The wrapper checks the hashes of
all installed artifacts and the single `hapi.exe` inside the Windows ZIP before
removing matching files from this build only.

- `release/hapi`, `release/hapi-<version>-win32-x64.zip`, `release/hapi-local-source.tar.gz`
- Optional copies at `bun-linux-x64-baseline/hapi`, `bun-windows-x64/hapi.exe` and `hapi-local-source.tar.gz`

Keep the staging manifest, logs, scripts, backup and all other files. Subsequent
checks must read binaries from the installed release. No other build directory,
runtime cache or installed release is pruned. Symlinks and mismatches stop cleanup.
An activation failure leaves the staging files available for diagnosis. A cleanup
failure leaves the activated Hub in place. Resolve the cause and retry while that
same version is active, without restarting the Hub.

```sh
bun run release:local --cleanup-only "$stage"
```

Test the wrapper without touching services or real builds with
`python3 -B -m unittest discover -s scripts -p test_local_release.py`.

## Serve a matching Windows Runner

From the same tagged checkout and generated web assets as the Linux Hub, prepare the Windows tunwg, ripgrep and difftastic files and run `bun run --cwd cli build:exe:allinone --target bun-windows-x64`. ZIP the resulting `cli/dist-exe/bun-windows-x64/hapi.exe` as the single entry `hapi.exe` at the archive root. Store the archive as `hapi-<version>-win32-x64.zip` beside the compiled Linux x64 Hub before activation. Keep both files immutable for the lifetime of the process and record their SHA-256 hashes in the release manifest.

After startup, verify `/health` reports `customWindowsX64Runner` and `customLinuxX64Runner`. Use an authenticated request to check the version and digest from `/api/runner-builds/windows-x64` against the release manifest. Download from `/api/runner-builds/windows-x64/<sha256>` and verify the archive. The Linux endpoint continues serving the Hub executable.
