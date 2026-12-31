#requires -Version 5.1
<#
  Run from the workspace to enroll. Re-running Install adds that directory.
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\HAPI-Runner\runner.ps1" -Action Diagnose
  Other actions: Start, Stop, Upgrade, Uninstall, Resume -ThreadId <native UUID>.
  Login startup is off by default. EnableAutoStart and DisableAutoStart manage it.
#>
[CmdletBinding()]
param(
    [ValidateSet('Install','Start','Stop','Upgrade','Diagnose','Resume','Uninstall','Supervise','EnableAutoStart','DisableAutoStart')]
    [string]$Action = 'Install',
    [string]$HubUrl,
    [string]$ThreadId,
    [switch]$ApproveCurrentFolder,
    [long]$EnrollmentExpiresAt,
    [string]$Language = $PSUICulture
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-HubOrigin([string]$Value) {
    if ($Value -notmatch '^https://([a-z0-9.-]+|\[[0-9a-f:]+\])(:[0-9]{1,5})?/?$' -and
        $Value -notmatch '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?/?$') {
        throw 'Use an HTTPS Hub origin, or HTTP on loopback only.'
    }
    return ([uri]$Value).GetLeftPart([UriPartial]::Authority)
}

function Test-RequestTimeout($Exception) {
    for ($cause = $Exception; $cause; $cause = $cause.InnerException) {
        if ($cause -is [TimeoutException] -or $cause -is [OperationCanceledException] -or
            $cause.Status -eq 'Timeout' -or [int]$cause.Response.StatusCode -in 408,504) { return $true }
    }
    return $false
}

function Stop-Enrollment([int]$Status) {
    # The timestamp only explains a rejection. Only the Hub decides validity.
    if ($Status -eq 401 -and $EnrollmentExpiresAt -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $EnrollmentExpiresAt) {
        if ($Language -like 'zh*') { throw '配对超时（HTTP 401）。命令中的接入码已超过 10 分钟有效期。请在「设备 → Windows」重新点击「复制安装命令」，立即执行新命令。无需重装 Codex。' }
        throw 'Pairing timed out (HTTP 401). The 10-minute code has expired. Copy a new Windows command from Devices and run it now. Keep any installed Codex CLI.'
    }
    if ($Language -like 'zh*') {
        switch ($Status) {
            400 { throw '接入码格式不正确。请在「设备 → Windows」重新复制完整的安装命令。' }
            401 { throw '接入码无效（HTTP 401），可能已过期或用过。请在「设备 → Windows」重新点击「复制安装命令」，10 分钟内执行新命令。已安装的 Codex 可继续使用。' }
            0 { throw '配对时未收到中台响应。请检查网络、代理和 HTTPS 证书，再从设备页复制新命令。' }
            200 { throw '中台未返回有效的配对凭据。请检查中台地址和版本。' }
            default { throw "中台配对请求失败（HTTP $Status）。请检查中台服务，再从设备页复制新命令。" }
        }
    }
    switch ($Status) {
        400 { throw 'Invalid pairing code format. Copy the entire Windows command from Devices again.' }
        401 { throw 'The Hub rejected the pairing code (HTTP 401). It may have expired or been used. Copy a new Windows command from Devices and run it within 10 minutes. You can keep the installed Codex CLI.' }
        0 { throw 'No Hub response during pairing. Check connectivity, proxy and TLS, then copy a new command from Devices.' }
        200 { throw 'The Hub returned no valid pairing credentials. Check the Hub address and version.' }
        default { throw "Hub pairing failed (HTTP $Status). Check the Hub service, then copy a new command from Devices." }
    }
}

function Invoke-Hub([string]$Route, $Body, [string]$Jwt) {
    $request = @{
        Uri = "$origin$Route"; MaximumRedirection = 0; TimeoutSec = 10
        UseBasicParsing = $true; Verbose = $false; Debug = $false
    }
    if ($Body) {
        $request.Method = 'Post'
        $request.ContentType = 'application/json'
        $request.Body = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Compress))
    }
    if ($Jwt) { $request.Headers = @{ Authorization = "Bearer $Jwt" } }
    try { Invoke-RestMethod @request }
    catch {
        # Never surface a response body, request headers or the original exception.
        $status = $_.Exception.Response.StatusCode
        if (Test-RequestTimeout $_.Exception) {
            $step = switch ($Route) {
                '/health' { '检查中台连接' }
                '/api/runner-enrollment/redeem' { '验证接入码' }
                '/api/auth' { '登录中台' }
                '/api/runner-builds/windows-x64' { '获取 Runner 安装包信息' }
                '/api/machines' { '确认设备上线' }
                default { '访问中台' }
            }
            if ($Language -like 'zh*') { throw "$step 超时（请求限时 10 秒）。请检查中台连接和代理设置，安装时请重新复制命令。" }
            throw "Hub request timed out ($Route, 10-second limit). Check connectivity and proxy settings. Copy a new command for setup."
        }
        if ($Route -eq '/api/runner-enrollment/redeem') { Stop-Enrollment ([int]$status) }
        if ($Language -like 'zh*') {
            if (!$status) { throw "无法连接中台（$Route）。请检查网络、代理和 HTTPS 证书。" }
            throw "中台请求失败（$Route，HTTP $([int]$status)）。请检查中台服务与访问权限。"
        }
        throw "Hub request failed ($Route $status). Check TLS, connectivity and credentials."
    }
}

function Get-Login([string]$Token) {
    if ([string]::IsNullOrWhiteSpace($Token)) { throw 'Missing Hub access token.' }
    $jwt = (Invoke-Hub '/api/auth' @{ accessToken = $Token }).token
    if (!$jwt) { throw 'Hub authentication failed.' }
    return $jwt
}

function Get-PlainToken([string]$Protected) {
    $secure = ConvertTo-SecureString -String $Protected
    return [pscredential]::new('runner', $secure).GetNetworkCredential().Password
}

function Get-InstallToken {
    if ($pairingCode) {
        if ($pairingCode -cnotmatch '^[A-Za-z0-9_-]{32}$') { Stop-Enrollment 400 }
        if ($Language -like 'zh*') { Write-Host '正在验证一次性接入码（请求限时 10 秒）…' }
        else { Write-Host 'Verifying the pairing code (10-second timeout)...' }
        $access = (Invoke-Hub '/api/runner-enrollment/redeem' @{ code = $pairingCode }).accessToken
        if ($access -isnot [string] -or [string]::IsNullOrWhiteSpace($access)) { Stop-Enrollment 200 }
        return $access
    }
    $secure = Read-Host 'Hub access token (hidden)' -AsSecureString
    return [pscredential]::new('runner', $secure).GetNetworkCredential().Password
}

function Invoke-InstallerDownload([hashtable]$Request, [string]$Label, [long]$Total = 0, [string]$Curl) {
    # Keep the transfer in this process. Don't pass headers on a command line or
    # enable Windows PowerShell's expensive per-chunk progress rendering.
    $worker = [powershell]::Create()
    try {
        $null = $worker.AddScript({
            param($options, $client)
            $ErrorActionPreference = 'Stop'
            $ProgressPreference = 'SilentlyContinue'
            if ($client) {
                # Resume only public Codex downloads. Disable curl config and redirects.
                $status = & $client -q --proto '=https' --silent --fail --connect-timeout 15 `
                    --max-time $options.TimeoutSec --continue-at '-' --output $options.OutFile --write-out '%{http_code}' -- $options.Uri
                if ($LASTEXITCODE -eq 28) { throw [TimeoutException]::new() }
                if ($LASTEXITCODE -ne 0 -or $status -notin '200','206') {
                    if ($LASTEXITCODE -eq 33 -or $status -eq '416') { [IO.File]::Delete($options.OutFile) }
                    throw 'Codex transfer failed.'
                }
            } else {
                Invoke-WebRequest @options
            }
        }).AddArgument($Request).AddArgument($Curl)
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $lastBytes = 0
        $lastChange = 0
        $nextReport = 5
        $pending = $worker.BeginInvoke()
        while (!$pending.AsyncWaitHandle.WaitOne(1000)) {
            $elapsed = [int]$clock.Elapsed.TotalSeconds
            $file = [IO.FileInfo]::new($Request.OutFile)
            $bytes = if ($file.Exists) { $file.Length } else { 0 }
            if ($bytes -ne $lastBytes) { $lastChange = $elapsed; $lastBytes = $bytes }
            if ($elapsed -ge $Request.TimeoutSec -or ($elapsed - $lastChange) -ge 90) {
                $worker.Stop()
                throw [TimeoutException]::new()
            }
            if ($elapsed -ge $nextReport) {
                $amount = '{0:N1} MiB' -f ($bytes / 1MB)
                if ($Total -gt 0) { $amount += ' / {0:N1} MiB' -f ($Total / 1MB) }
                if ($Language -like 'zh*') { Write-Host "$Label 已下载 $amount，已等待 $elapsed 秒。" }
                else { Write-Host "$Label downloaded $amount in $elapsed seconds." }
                $nextReport += 10
            }
        }
        try { $null = $worker.EndInvoke($pending) }
        catch { throw $_.Exception.GetBaseException() }
    } finally { $worker.Dispose() }
}

function Get-CustomArchive([version]$HubVersion, [string]$Jwt, [string]$Destination) {
    $path = '/api/runner-builds/windows-x64'
    $manifest = Invoke-Hub $path $null $Jwt
    if ($manifest.version -cne $HubVersion.ToString() -or $manifest.sha256 -cnotmatch '^[0-9a-f]{64}$' -or
        "$($manifest.bytes)" -notmatch '^[1-9][0-9]{0,9}$' -or [long]$manifest.bytes -gt 1GB) {
        throw 'Invalid Windows Runner manifest from Hub.'
    }
    $request = @{
        Uri = "$origin$path/$($manifest.sha256)"; Headers = @{ Authorization = "Bearer $Jwt" }
        OutFile = $Destination; UseBasicParsing = $true; MaximumRedirection = 0
        TimeoutSec = 1800; Verbose = $false; Debug = $false
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    try { Invoke-InstallerDownload $request 'Runner' $manifest.bytes }
    catch {
        if (Test-RequestTimeout $_.Exception) {
            $elapsed = [int]$clock.Elapsed.TotalSeconds
            if ($Language -like 'zh*') { throw "Runner 下载超时（已等待 $elapsed 秒）。请检查中台连接，已安装的 Codex 可继续使用。" }
            throw "Runner download timed out after $elapsed seconds. Check the Hub connection. Keep the installed Codex CLI."
        }
        if ($Language -like 'zh*') { throw '无法从中台下载 Windows Runner。请检查中台连接与访问权限。' }
        throw 'Windows Runner download failed. Check Hub connectivity and credentials.'
    }
    if ((Get-Item -LiteralPath $Destination).Length -ne [long]$manifest.bytes -or
        (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -ne $manifest.sha256) {
        throw 'Hub Runner archive failed size or SHA-256 verification.'
    }
}

function Assert-WindowsRunnerPlatform {
    $architecture = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
    $build = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').CurrentBuildNumber
    if ($architecture -ne 'AMD64' -and !($architecture -eq 'ARM64' -and [int]$build -ge 22000)) {
        if ($Language -like 'zh*') { throw '中台定制版需要 Windows x64 或支持 x64 模拟的 Windows 11 ARM64。' }
        throw 'The custom HapiX Runner requires Windows x64 or Windows 11 on ARM64 with x64 emulation.'
    }
}

function Install-Binary([version]$HubVersion, [string]$Jwt) {
    $stage = Join-Path $root ([guid]::NewGuid().ToString())
    $null = [IO.Directory]::CreateDirectory($stage)
    try {
        $zip = Join-Path $stage 'hapi.zip'
        $tag = "v$HubVersion"
        if ($Language -like 'zh*') { Write-Host "正在从中台下载 Windows x64 Runner $tag，连续 90 秒无进度将停止…" }
        else { Write-Host "Downloading the Hub's Windows x64 Runner $tag (90-second stall timeout)..." }
        if ($updateTarget) {
            # Let the user stop or uninstall the Runner during a slow download.
            $snapshot = [IO.File]::ReadAllText($configPath)
            $script:management.Dispose()
            $script:management = $null
        }
        Get-CustomArchive $HubVersion $Jwt $zip
        if ($updateTarget) {
            $script:management = Open-Exclusive (Join-Path $root 'management.lock')
            if (!$script:management -or [IO.File]::Exists($stopFile) -or
                [IO.File]::ReadAllText($configPath) -cne $snapshot -or
                [string](Get-RunnerState).pid -cne $updateOwner) {
                throw 'Runner changed during download.'
            }
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($zip)
        $candidate = Join-Path $stage 'hapi.exe'
        try {
            $entry = $archive.GetEntry('hapi.exe')
            if (!$entry -or $archive.Entries.Count -ne 1 -or $entry.Length -gt 1GB) {
                throw 'Invalid Windows Runner archive.'
            }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $candidate)
        } finally { $archive.Dispose() }
        $version = $tag.Substring(1)
        $reported = & $candidate --version 2>&1
        if ($LASTEXITCODE -ne 0 -or "$reported" -notmatch ('\b' + [regex]::Escape($version) + '$')) {
            throw 'The verified HapiX executable could not run or reported a different version.'
        }
        $dir = Join-Path $root $tag
        $null = [IO.Directory]::CreateDirectory($dir)
        $target = Join-Path $dir 'hapi.exe'
        if ([IO.File]::Exists($target)) {
            if ((Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $candidate).Hash) {
                throw 'Existing HapiX executable differs from the verified build.'
            }
        } else { [IO.File]::Move($candidate, $target) }
        return $version
    } finally { Remove-Item -LiteralPath $stage -Recurse -Force }
}

function Get-PrivateCodexArchive([string]$Archive) {
    $url = 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz'
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    # Bound the total retry time across both download methods.
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $timedOut = $false
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $remaining = 480 - [int]$clock.Elapsed.TotalSeconds
        if ($remaining -le 0) { break }
        try {
            $resume = if ($attempt -gt 1 -and [IO.File]::Exists($curl)) { $curl } else { $null }
            $request = @{
                Uri = $url; OutFile = $Archive; MaximumRedirection = 0; UseBasicParsing = $true
                TimeoutSec = [Math]::Min(300, $remaining)
            }
            Invoke-InstallerDownload $request 'Codex' -Curl $resume
        } catch {
            $timedOut = Test-RequestTimeout $_.Exception
            $status = [int]$_.Exception.Response.StatusCode
            if ($status -ge 400 -and $status -lt 500 -and $status -notin 408,429) { break }
            if ($attempt -eq 3 -or $clock.Elapsed.TotalSeconds -ge 480) { break }
            if ($timedOut -and $Language -like 'zh*') { Write-Host "Codex 下载超时，正在重试（$($attempt + 1)/3）…" }
            elseif ($timedOut) { Write-Host "Codex download timed out. Retrying ($($attempt + 1)/3)..." }
            elseif ($Language -like 'zh*') { Write-Host "Codex 下载中断，正在重试（$($attempt + 1)/3）…" }
            else { Write-Host "Codex download interrupted. Retrying ($($attempt + 1)/3)..." }
            Start-Sleep -Seconds $attempt
            continue
        }
        if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne 'a268036769577a16341c3adfa83671ad659d18e955f8293ef803ef8ada7774ed') {
            if ($Language -like 'zh*') { throw 'Codex 安装包 SHA-256 校验失败，已停止安装。' }
            throw 'Codex package checksum mismatch.'
        }
        return
    }
    if ($timedOut -or $clock.Elapsed.TotalSeconds -ge 480) {
        $elapsed = [int]$clock.Elapsed.TotalSeconds
        if ($Language -like 'zh*') { throw "Codex 下载超时（已等待 $elapsed 秒）。请检查 registry.npmjs.org 的网络和代理设置，再从设备页复制新的安装命令。" }
        throw "Codex download timed out after $elapsed seconds. Check access to registry.npmjs.org and copy a new command from Devices."
    }
    if ($Language -like 'zh*') { throw '已连接中台，但无法从 registry.npmjs.org 下载 Codex。请检查网络和代理设置，再从设备页复制新的安装命令。' }
    throw 'Codex download from registry.npmjs.org failed. Check your connection and proxy, then copy a fresh command from Devices.'
}

function Assert-CodexDestinationFree([string]$Destination) {
    if ([IO.Directory]::Exists($Destination) -or [IO.File]::Exists($Destination)) {
        if ($Language -like 'zh*') { throw "Codex 安装路径「$Destination」已存在，未覆盖。请检查该路径下的安装文件。" }
        throw "Codex installation path already exists. Check $Destination. Nothing was overwritten."
    }
}

function Move-PrivateCodex([string]$Stage, [string]$Destination) {
    # Windows may still have an open handle on the extracted files. Keep the rename atomic.
    for ($attempt = 0; ; $attempt++) {
        try {
            [IO.Directory]::Move($Stage, $Destination)
            return
        } catch {
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [IO.IOException] -and $cause -isnot [UnauthorizedAccessException]) { throw }
            Assert-CodexDestinationFree $Destination
            if ($attempt -ge 5) {
                if ($Language -like 'zh*') { throw "Codex 已下载并校验，但无法移入「$Destination」。请检查文件占用和目录写入权限后重试。" }
                throw "Could not move the verified Codex files into $Destination. Check for locked files and directory permissions."
            }
            Start-Sleep -Milliseconds (250 -shl $attempt)
        }
    }
}

function Install-PrivateCodex {
    $destination = Join-Path $root 'codex-0.180.0'
    $relative = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
    $exe = Join-Path $destination $relative
    if (![IO.File]::Exists($exe)) {
        Assert-CodexDestinationFree $destination
        $stage = Join-Path $root ([guid]::NewGuid().ToString())
        $archive = "$stage.tgz"
        $null = [IO.Directory]::CreateDirectory($stage)
        try {
            if ($Language -like 'zh*') { Write-Host '正在从 registry.npmjs.org 下载 Codex CLI 0.180.0…' }
            else { Write-Host 'Installing Codex CLI 0.180.0 for this Runner...' }
            Get-PrivateCodexArchive $archive
            & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf $archive -C $stage
            if ($LASTEXITCODE -ne 0 -or ![IO.File]::Exists((Join-Path $stage $relative))) {
                if ($Language -like 'zh*') { throw 'Codex 安装包解压失败，请检查可用磁盘空间和目录写入权限。' }
                throw 'Could not extract the Windows x64 Codex package.'
            }
            Move-PrivateCodex $stage $destination
        } finally {
            Remove-Item -LiteralPath $archive,$stage -Force -Recurse -ErrorAction SilentlyContinue
        }
    }
    return [pscustomobject]@{ Source = $exe }
}

function Test-Codex([switch]$InstallIfNeeded) {
    # Windows PowerShell maps redirected native stderr to error records.
    $ErrorActionPreference = 'Continue'
    $command = Get-Command codex.exe,codex.cmd -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($InstallIfNeeded) {
        $usable = $false
        if ($command) {
            try {
                $reported = & $command.Source --version 2>$null
                $usable = $LASTEXITCODE -eq 0 -and "$reported" -match 'codex-cli (\d+\.\d+\.\d+)' -and [version]$Matches[1] -ge [version]'0.154.0'
            } catch { $usable = $false }
        }
        if (!$usable) {
            $ErrorActionPreference = 'Stop'
            $command = Install-PrivateCodex
            $ErrorActionPreference = 'Continue'
        }
    }
    if (!$command) { throw 'Install the native Codex CLI and reopen PowerShell.' }
    $version = & $command.Source --version 2>$null
    if ($LASTEXITCODE -ne 0 -or "$version" -notmatch 'codex-cli (\d+\.\d+\.\d+)' -or
        [version]$Matches[1] -lt [version]'0.154.0') { throw 'Update Codex CLI to 0.154.0 or newer.' }
    if ($Language -like 'zh*') { Write-Host "已检测到 Codex $($Matches[1])，使用现有安装。" }
    else { Write-Host "Codex $($Matches[1]) detected. Home: $env:CODEX_HOME" }
    # Local sign-in is independent of Hub pairing and managed model sources.
    # Suppress all CLI output, which may include part of an API key.
    $signedIn = $false
    try {
        & $command.Source login status *> $null
        $signedIn = $LASTEXITCODE -eq 0
    } catch { $signedIn = $false }
    if ($signedIn -and $Language -like 'zh*') { Write-Host '已确认 Codex CLI 登录状态。' }
    elseif ($signedIn) { Write-Host 'Codex CLI login confirmed.' }
    elseif ($Language -like 'zh*') { Write-Warning '未确认 Codex 本地登录，可继续安装。使用前请同步中台模型源或执行 codex login。' }
    else {
        Write-Warning 'Local Codex login unconfirmed. Runner enrollment does not require it. To use Codex, configure a provider, sync a Hub model source or run codex login.'
    }
    return [IO.Path]::GetDirectoryName($command.Source)
}

function Show-CodexSourceStatus([string]$Jwt) {
    # An unavailable owner-only status endpoint must not roll back a working Runner.
    try {
        $machineId = (Get-RunnerState).startedWithMachineId
        if (!$machineId) { return }
        $state = Invoke-Hub '/api/codex-sources' $null $Jwt
        if (!$state.active) {
            if ($state.sources) {
                Write-Warning 'A Codex source is saved but inactive. No API key was sent.'
            } else {
                Write-Warning 'No active Hub Codex source. No API key was sent.'
            }
            Write-Host 'To use a Hub key, open Settings > Codex model sources, choose Sync to devices and wait for Synced. Then start a NEW Codex session. No reinstall needed.'
            return
        }
        $device = $state.devices | Where-Object { $_.id -ceq $machineId } | Select-Object -First 1
        if ($device.online -and $device.supportsSync -and $device.status -eq 'synced') {
            Write-Host 'Hub Codex source synced to this device. Start a new HapiX Codex session to use it.'
        } elseif ($device.status -eq 'failed') {
            Write-Warning 'Codex source sync failed. Retry from Codex model sources in the Hub.'
        } else {
            Write-Host 'Hub Codex source sync pending. Run Diagnose again to check.'
        }
    } catch { Write-Host 'Hub Codex source status unavailable for this account.' }
}

function Set-RunnerEnvironment($Config) {
    $env:HAPI_HOME = Join-Path $root 'data'
    $env:HAPI_API_URL = Get-HubOrigin $Config.hub
    $env:HAPI_DISABLE_VERSION_HANDOFF = '1'
    $env:HAPI_RUNNER_SUPERVISED = '1'
    $env:HAPI_EXTRA_HEADERS_JSON = $null
    $env:CODEX_HOME = $Config.codexHome
    $env:PATH = $Config.codexBin + [IO.Path]::PathSeparator + $env:PATH
}

function Get-RunnerPath($Config) {
    if ($Config.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Runner version.' }
    return Join-Path $root "v$($Config.version)\hapi.exe"
}

function Get-RunnerState {
    $file = Join-Path $root 'data\runner.state.json'
    if ([IO.File]::Exists($file)) { return [IO.File]::ReadAllText($file) | ConvertFrom-Json }
}

function Test-ConnectionToRunner([string]$Jwt, $Config) {
    $state = Get-RunnerState
    if (!$state.startedWithMachineId -or !$state.pid) { return $false }
    $online = (Invoke-Hub '/api/machines' $null $Jwt).machines
    foreach ($machine in $online) {
        if ($machine.id -eq $state.startedWithMachineId -and $machine.active -and
            $machine.runnerState.status -eq 'running' -and $machine.runnerState.pid -eq $state.pid -and
            $machine.metadata.happyCliVersion -eq $Config.version) {
            foreach ($workspace in $Config.roots) {
                if ($machine.metadata.workspaceRoots -notcontains $workspace) { return $false }
            }
            return $true
        }
    }
    return $false
}

function Stop-ProjectFolder([string]$Path, [string]$Chinese, [string]$English) {
    if ($Language -notlike 'zh*') { throw $English }
    $message = if ($Path) { "HapiX 无法共享「$Path」。$Chinese" } else { $Chinese }
    if ($Action -eq 'Install' -and (!$Path -or $Path -eq $PWD.ProviderPath)) {
        $message += " 请先切换到要共享的项目文件夹，再运行安装命令。例如 cd 'C:\Projects\MyApp'（请替换为实际项目路径）。"
    }
    throw $message
}

function Assert-ProjectRoots([string[]]$Paths) {
    if (!$Paths -or !$Paths.Count) {
        Stop-ProjectFolder '' '请至少选择一个项目文件夹。' 'At least one project directory is required.'
    }
    foreach ($path in $Paths) {
        if (!$path -or ![IO.Path]::IsPathRooted($path) -or $path.StartsWith('\\')) {
            Stop-ProjectFolder $path '请使用本机项目文件夹的绝对路径。' 'Use an absolute local project directory.'
        }
        $dir = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if ($dir -isnot [IO.DirectoryInfo] -or !$dir.Parent) {
            Stop-ProjectFolder $path '请选择具体的项目文件夹，不能共享整个磁盘。' 'Select a project directory, not a drive root.'
        }
        $prefix = $dir.FullName.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        foreach ($sensitive in @($env:USERPROFILE, $env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData,
                                $env:APPDATA, $env:LOCALAPPDATA, $env:CODEX_HOME, $root)) {
            if (!$sensitive) { continue }
            $protected = [IO.Path]::GetFullPath($sensitive).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
            if ($protected.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
                ($sensitive -ne $env:USERPROFILE -and $prefix.StartsWith($protected, [StringComparison]::OrdinalIgnoreCase))) {
                Stop-ProjectFolder $path '为保护个人数据，不能共享整个用户主目录、系统目录或应用数据目录。' 'Choose a dedicated project folder outside system and application data. Do not share your whole user profile.'
            }
        }
        for ($item = $dir; $item; $item = $item.Parent) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                Stop-ProjectFolder $path '请使用实际项目路径，路径中不能包含目录联接或符号链接。' 'Use the actual project directory. Junctions and symbolic links are not accepted as workspace roots.'
            }
        }
    }
}

function Confirm-Enrollment([string[]]$Paths) {
    if ($Language -like 'zh*') { Write-Host "中台 $origin 可用当前 Windows 账户浏览以下文件夹并启动会话" }
    else { Write-Host "Hub: $origin"; Write-Host 'The Hub can browse these folders and start sessions under your Windows account:' }
    foreach ($path in $Paths) { Write-Host "  $path" }
    if ($Language -like 'zh*') {
        Write-Host '仅将选中的历史记录复制到中台。Runner 在可见窗口运行，默认不开机自启。单位设备请先取得 IT 授权。'
    } else {
        Write-Host 'Selected history is copied to the Hub. The Runner opens a visible window. Sign-in startup is off by default.'
        Write-Host 'On a managed computer, proceed only with IT approval.'
    }
    if ($ApproveCurrentFolder -and $pairingCode -cmatch '^[A-Za-z0-9_-]{32}$' -and
        $Paths.Count -eq 1 -and $Paths[0] -eq $PWD.ProviderPath) { return }
    $prompt = if ($Language -like 'zh*') { '输入 YES 批准共享上述文件夹并配对此设备' } else { 'Type YES to approve these folders and pair this device' }
    if ((Read-Host $prompt) -ne 'YES') {
        if ($Language -like 'zh*') { throw '已取消配对，接入码尚未使用。' }
        throw 'Pairing cancelled. No code redeemed.'
    }
}

function Open-Exclusive([string]$Path) {
    try { return [IO.File]::Open($Path, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { return $null }
}

function Start-Supervisor($Config) {
    if ([IO.File]::Exists($stopFile)) { return }
    $lease = Open-Exclusive $supervisorLock
    if (!$lease) { return }
    try {
        Set-RunnerEnvironment $Config
        Assert-ProjectRoots $Config.roots
        Write-Host "HapiX Runner for $origin. Keep this window open. Use the Stop action to stop the Runner."
        $env:CLI_API_TOKEN = Get-PlainToken $Config.credential
        $exe = Get-RunnerPath $Config
        $flags = foreach ($path in $Config.roots) { '--workspace-root'; $path }
        $delay = 2
        while (![IO.File]::Exists($stopFile)) {
            $started = [datetime]::UtcNow
            try {
                # The CLI owns its Runner lock and handles network reconnection.
                & $exe runner start-sync @flags *> $null
                $outcome = "exit $LASTEXITCODE"
            } catch {
                [IO.File]::WriteAllText((Join-Path $root 'last-exit.txt'), "$([datetime]::UtcNow.ToString('o')) launch failed")
                throw 'Windows could not start HapiX. Check application policy with your administrator.'
            }
            if ([IO.File]::Exists($stopFile)) { break }
            [IO.File]::WriteAllText((Join-Path $root 'last-exit.txt'), "$([datetime]::UtcNow.ToString('o')) $outcome")
            if (([datetime]::UtcNow - $started).TotalSeconds -gt 60) { $delay = 2 }
            for ($tick = 0; $tick -lt $delay -and ![IO.File]::Exists($stopFile); $tick++) {
                Start-Sleep -Seconds 1
            }
            $delay = [Math]::Min(60, $delay * 2)
        }
    } finally { $lease.Dispose() }
}

function Stop-ManagedRunner($Config) {
    [IO.File]::WriteAllText($stopFile, '')
    $env:HAPI_HOME = Join-Path $root 'data'
    $exe = Get-RunnerPath $Config
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        if ((Get-RunnerState) -and [IO.File]::Exists($exe)) { & $exe runner stop *> $null }
        $lease = Open-Exclusive $supervisorLock
        if ($lease) {
            $lease.Dispose()
            $state = Get-RunnerState
            if (!$state.pid -or !(Get-Process -Id $state.pid -ErrorAction SilentlyContinue)) { return }
        }
        Start-Sleep -Seconds 1
    }
    throw 'Runner did not stop. Inspect the running sessions and retry.'
}

function Start-ManagedRunner($Config, [string]$Jwt) {
    [IO.File]::Delete($stopFile)
    try {
        $process = Start-Process -FilePath $powerShell -ArgumentList $launchArguments -WorkingDirectory $root -PassThru -ErrorAction Stop
    } catch {
        [IO.File]::WriteAllText($stopFile, '')
        throw 'Windows could not start the visible Runner supervisor. Ask IT to review the launch policy before retrying.'
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    for ($attempt = 0; $attempt -lt 30 -and $clock.Elapsed.TotalSeconds -lt 30; $attempt++) {
        if ($attempt % 5 -eq 0) {
            if ($Language -like 'zh*') { Write-Host "正在等待 Runner 上线（已等待 $([int]$clock.Elapsed.TotalSeconds) 秒）…" }
            else { Write-Host "Waiting for the Runner to come online ($([int]$clock.Elapsed.TotalSeconds)s)..." }
        }
        Start-Sleep -Seconds 1
        if (Test-ConnectionToRunner $Jwt $Config) {
            if ($Language -like 'zh*') { Write-Host "HapiX $($Config.version) 已上线。可在中台「设备」页查看，请保持 Runner 窗口开启。" }
            else { Write-Host "HapiX $($Config.version) online at $origin." }
            if ($Config.custom) { Show-CodexSourceStatus $Jwt }
            return
        }
        if ($process.HasExited) {
            [IO.File]::WriteAllText($stopFile, '')
            throw 'The Runner supervisor exited before registration. Check the project folders and ask IT to review the launch policy.'
        }
    }
    if ($Language -like 'zh*') { throw "等待设备上线超时（已等待 $([int]$clock.Elapsed.TotalSeconds) 秒）。请检查中台连接和防火墙设置。已安装的 Codex 可继续使用。" }
    throw "Runner registration timed out after $([int]$clock.Elapsed.TotalSeconds)s. Check the Hub connection and firewall."
}

function Set-LoginShortcut([bool]$Enabled) {
    $folder = [Environment]::GetFolderPath('Startup')
    if (!$folder -and !$Enabled) { return }
    if (!$folder) { throw 'The user Startup folder is unavailable.' }
    $link = Join-Path $folder 'HAPI Runner (managed).lnk'
    if (!$Enabled -and ![IO.File]::Exists($link)) { return }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    # Accept a prior managed shortcut only when its target, manager and action match.
    $managedSuffix = ' -File "' + $manager + '" -Action Supervise'
    if ([IO.File]::Exists($link) -and
        ($shortcut.TargetPath -ne $powerShell -or $shortcut.WorkingDirectory -ne $root -or
         !$shortcut.Arguments.EndsWith($managedSuffix, [StringComparison]::OrdinalIgnoreCase))) {
        throw 'An unrelated Startup shortcut already uses the HAPI Runner name.'
    }
    if (!$Enabled) { [IO.File]::Delete($link); return }
    $shortcut.TargetPath = $powerShell
    $shortcut.Arguments = $launchArguments
    $shortcut.WorkingDirectory = $root
    $shortcut.WindowStyle = 1
    $shortcut.Save()
}

function Save-Atomic([string]$Path, [string]$Text) {
    $tmp = "$Path.$([guid]::NewGuid()).tmp"
    try {
        # Windows PowerShell 5.1 needs a UTF-8 BOM for Chinese script text. Keep JSON BOM-free.
        $encoding = [Text.UTF8Encoding]::new($Path.EndsWith('.ps1', [StringComparison]::OrdinalIgnoreCase))
        [IO.File]::WriteAllText($tmp, $Text, $encoding)
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tmp, $Path, [NullString]::Value) }
        else { [IO.File]::Move($tmp, $Path) }
    } finally { [IO.File]::Delete($tmp) }
}

function Get-HubVersion($Health = (Invoke-Hub '/health')) {
    $version = $Health.appVersion
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Hub returned an invalid application version.' }
    return [version]$version
}

# A push supplies only a version. Trust the locally paired HTTPS origin and
# the current installation, and reserve an idle switch after the download.
function Assert-AutoUpgrade($Previous, [version]$Version, [bool]$Custom) {
    $state = Get-RunnerState
    if (!$Previous.custom -or !$Previous.visibleSupervisor -or !$Custom -or
        $Version.ToString() -cne $updateTarget -or $Version -le [version]$Previous.version -or
        !$state.pid -or "$($state.pid)" -cne $updateOwner -or
        $state.startedWithCliVersion -ne $Previous.version -or
        (Get-HubOrigin $state.startedWithApiUrl) -ne $origin -or
        [IO.File]::Exists($stopFile) -or [IO.File]::Exists((Join-Path $root 'data/disable-runner-auto-update'))) {
        throw 'Automatic update no longer applies to this Runner.'
    }
}

function Reserve-AutoUpgrade($Previous, [string]$Jwt) {
    $health = Invoke-Hub '/health'
    Assert-AutoUpgrade $Previous (Get-HubVersion $health) $health.capabilities.customWindowsX64Runner
    $state = Get-RunnerState
    $port = [int]$state.httpPort
    if ("$($state.pid)" -cne $updateOwner -or $port -lt 1 -or $port -gt 65535 -or
        !(Test-ConnectionToRunner $Jwt $Previous)) {
        throw 'Runner registration changed during download.'
    }
    $response = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/prepare-update" `
        -Body (@{ ticket = $updateTicket } | ConvertTo-Json -Compress) -ContentType 'application/json' `
        -MaximumRedirection 0 -TimeoutSec 5 -UseBasicParsing
    if ($response.ready -ne $true) { throw 'Runner is busy. Update deferred.' }
}

function Install-Runner($Previous) {
    if (!$Previous -and [IO.File]::Exists($manager)) {
        throw 'An existing runner.ps1 has no enrollment record. Check the installation directory before retrying.'
    }
    if ($Language -like 'zh*') { Write-Host '正在检查中台连接（请求限时 10 秒）…' }
    else { Write-Host 'Checking the Hub connection (10-second timeout)...' }
    $health = Invoke-Hub '/health'
    $version = Get-HubVersion $health
    $custom = $health.capabilities.customWindowsX64Runner -eq $true
    if ($updateTarget) { Assert-AutoUpgrade $Previous $version $custom }
    if (!$custom) {
        if ($Language -like 'zh*') { throw '中台未提供 Windows x64 定制版，已停止安装。请联系中台管理员。' }
        throw 'This Hub does not provide a custom Windows x64 Runner. Contact the Hub administrator.'
    }
    Assert-WindowsRunnerPlatform
    if ($Previous) { $env:CODEX_HOME = $Previous.codexHome }
    elseif (!$env:CODEX_HOME) { $env:CODEX_HOME = Join-Path $env:USERPROFILE '.codex' }
    $env:CODEX_HOME = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:CODEX_HOME)
    $roots = @()
    if ($Previous) { $roots = @($Previous.roots) }
    if ($Action -eq 'Install') {
        if ($PWD.Provider.Name -ne 'FileSystem') {
            Stop-ProjectFolder '' '请在本机项目文件夹中打开 PowerShell。' 'Open PowerShell in a project folder.'
        }
        if ($roots -notcontains $PWD.ProviderPath) { $roots += $PWD.ProviderPath }
    }
    Assert-ProjectRoots $roots
    if ($Action -eq 'Install') { Confirm-Enrollment $roots }
    # Redeem after consent, before a slow Codex download can outlast the code.
    if ($Action -eq 'Upgrade') { $token = Get-PlainToken $Previous.credential }
    else { $token = Get-InstallToken }
    $jwt = Get-Login $token
    if ($Previous) {
        $oldToken = Get-PlainToken $Previous.credential
        if (($oldToken -split ':', 2)[1] -cne ($token -split ':', 2)[1]) {
            throw 'This Runner belongs to another namespace. Uninstall it before changing accounts.'
        }
    }
    $credential = ConvertFrom-SecureString (ConvertTo-SecureString $token -AsPlainText -Force)
    $token = $oldToken = $null
    if ($Action -eq 'Install' -and $pairingCode) {
        if ($Language -like 'zh*') { Write-Host '接入码已验证，后续下载不受倒计时影响。正在检查 Codex…' }
        else { Write-Host 'Pairing code accepted. Preparing Runner installation.' }
    }
    $bin = if ($updateTarget) { $Previous.codexBin } else { Test-Codex -InstallIfNeeded }
    $selected = Install-Binary $version $jwt
    if ($Previous -and [version]$selected -lt [version]$Previous.version) {
        throw 'Refusing to downgrade the installed Runner.'
    }
    $next = [pscustomobject]@{
        hub = $origin; version = $selected; credential = $credential; custom = $custom
        codexHome = $env:CODEX_HOME; codexBin = $bin; roots = $roots; visibleSupervisor = $true
    }
    $wasStopped = [IO.File]::Exists($stopFile)
    $startupAttempted = $false
    if ($Previous) {
        $previousScript = [IO.File]::ReadAllText($manager)
        if ($updateTarget) { Reserve-AutoUpgrade $Previous $jwt }
        try { Stop-ManagedRunner $Previous }
        catch {
            if ($updateTarget -and !$wasStopped) {
                # The supervisor lock prevents a duplicate if the old one is still alive.
                [IO.File]::Delete($stopFile)
                Start-Process -FilePath $powerShell -ArgumentList $launchArguments -WorkingDirectory $root
            }
            throw
        }
    }
    try {
        if (!$updateTarget) { Save-Atomic $manager ([IO.File]::ReadAllText($PSCommandPath)) }
        Save-Atomic $configPath ($next | ConvertTo-Json)
        # Retire legacy startup entries. New enrollments do not create a shortcut.
        if ($Previous -and !$Previous.visibleSupervisor) { Set-LoginShortcut $false }
        if ($Action -eq 'Upgrade' -and $wasStopped) {
            Write-Host "Installed HapiX $selected. Runner is stopped."
        } else {
            $startupAttempted = $true
            Start-ManagedRunner $next $jwt
        }
    } catch {
        $failure = $_
        $launchFailed = $startupAttempted -and [IO.File]::Exists($stopFile)
        Stop-ManagedRunner $next
        if ($Previous) {
            if (!$updateTarget) { Save-Atomic $manager $previousScript }
            Save-Atomic $configPath ($Previous | ConvertTo-Json)
            if (!$wasStopped -and (!$launchFailed -or $updateTarget)) {
                [IO.File]::Delete($stopFile)
                Start-Process -FilePath $powerShell -ArgumentList $launchArguments -WorkingDirectory $root
            }
        } else {
            [IO.File]::Delete($configPath)
            [IO.File]::Delete($manager)
        }
        throw $failure
    }
    Write-Host "Manage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$manager`" -Action Diagnose"
    Write-Host 'Actions: Start, Stop, Upgrade, Diagnose, EnableAutoStart, DisableAutoStart, Uninstall, Resume -ThreadId <native UUID>.'
    Write-Host 'New session > this device > Codex > Import history. Close other writers before resuming.'
}

function Resume-Codex($Config) {
    if ($ThreadId -notmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') {
        throw 'Supply a native Codex UUID with -ThreadId.'
    }
    Set-RunnerEnvironment $Config
    Assert-ProjectRoots $Config.roots
    $null = Test-Codex
    # Probe native writer locks without deleting them. HAPI takes the store-wide
    # ownership lock during cold resume, including across different HAPI homes.
    $writer = Join-Path $env:CODEX_HOME "thread-writer-locks\$ThreadId.lock"
    if ([IO.File]::Exists($writer)) {
        try { $probe = [IO.File]::Open($writer, 'Open', 'Read', 'None') }
        catch { throw 'This native thread is busy. Close its other writer before resuming.' }
        $probe.Dispose()
    }
    $exe = Get-RunnerPath $Config
    $env:CLI_API_TOKEN = Get-PlainToken $Config.credential
    & $exe codex resume $ThreadId
    if ($LASTEXITCODE -ne 0) { throw 'Codex resume failed. Check thread ownership and Codex provider credentials.' }
}

function Invoke-Manager {
    $config = $null
    if ([IO.File]::Exists($configPath)) {
        $config = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        $origin = Get-HubOrigin $config.hub
        if ($HubUrl -and (Get-HubOrigin $HubUrl) -ne $origin) {
            throw 'This Runner is paired with another Hub. Uninstall it first.'
        }
    } elseif ($Action -eq 'Install') { $origin = Get-HubOrigin $HubUrl }
    else { throw 'Install the Windows Runner first.' }

    switch ($Action) {
        'Install' { Install-Runner $config }
        'Upgrade' { Install-Runner $config }
        'Supervise' { Start-Supervisor $config }
        'Stop' { Stop-ManagedRunner $config; Write-Host 'Runner stopped. Use Start to enable it again.' }
        'EnableAutoStart' {
            Assert-ProjectRoots $config.roots
            if ((Read-Host 'With IT approval, type YES to open the visible Runner at Windows sign-in') -cne 'YES') {
                throw 'No startup changes made.'
            }
            Set-LoginShortcut $true
            Write-Host 'Runner sign-in startup enabled.'
        }
        'DisableAutoStart' { Set-LoginShortcut $false; Write-Host 'Runner sign-in startup disabled.' }
        'Start' {
            Assert-ProjectRoots $config.roots
            $jwt = Get-Login (Get-PlainToken $config.credential)
            Start-ManagedRunner $config $jwt
        }
        'Diagnose' {
            Write-Host "Runner $($config.version), Hub $origin, workspace roots: $($config.roots -join ', ')"
            $lastExit = Join-Path $root 'last-exit.txt'
            if ([IO.File]::Exists($lastExit)) { Write-Host "Last unexpected exit: $([IO.File]::ReadAllText($lastExit))" }
            Write-Host "Hub reachable, version $(Get-HubVersion)"
            $jwt = Get-Login (Get-PlainToken $config.credential)
            Write-Host 'Authentication OK.'
            $online = Test-ConnectionToRunner $jwt $config
            Write-Host "Runner registered and online: $online"
            Set-RunnerEnvironment $config
            $null = Test-Codex
            if (!$online) { throw 'Runner offline. Check the workspace paths and run Start.' }
            if ($config.custom) { Show-CodexSourceStatus $jwt }
        }
        'Resume' { Resume-Codex $config }
        'Uninstall' {
            Stop-ManagedRunner $config
            Set-LoginShortcut $false
            # Keep management available if a live session still has hapi.exe open.
            foreach ($dir in Get-ChildItem -LiteralPath $root -Directory) {
                if ($dir.Name -match '^v\d+\.\d+\.\d+$' -and !($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    [IO.File]::Delete((Join-Path $dir.FullName 'hapi.exe'))
                    if (!$dir.GetFileSystemInfos().Length) { $dir.Delete() }
                }
            }
            [IO.File]::Delete($configPath)
            [IO.File]::Delete($manager)
            Write-Host "Runner uninstalled. Local HapiX data retained in $root\data."
        }
    }
}

# Dot-sourcing exposes the functions to the offline test harness.
if ($MyInvocation.InvocationName -eq '.') { return }
if ($env:OS -ne 'Windows_NT') { throw 'Run this script in native Windows PowerShell.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.IsSystem -or ![Environment]::UserInteractive) { throw 'Run as the signed-in Windows user.' }
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$updateTarget = $env:HAPI_UPDATE_TARGET
$updateOwner = $env:HAPI_UPDATE_PID
$updateTicket = $env:HAPI_UPDATE_TICKET
$env:HAPI_UPDATE_TARGET = $null
$env:HAPI_UPDATE_PID = $null
$env:HAPI_UPDATE_TICKET = $null
if ($updateTarget -and ($Action -ne 'Upgrade' -or !$updateTicket -or !$updateOwner)) { throw 'Invalid automatic update request.' }
$pairingCode = $env:HAPI_ENROLLMENT_CODE
$env:HAPI_ENROLLMENT_CODE = $null
$root = Join-Path $env:LOCALAPPDATA 'HAPI-Runner'
$configPath = Join-Path $root 'runner.json'
$manager = Join-Path $root 'runner.ps1'
$stopFile = Join-Path $root 'stopped'
$supervisorLock = Join-Path $root 'supervisor.lock'
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$launchArguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $manager + '" -Action Supervise'
$null = [IO.Directory]::CreateDirectory($root)
$management = $null
if ($Action -notin 'Supervise','Resume','Diagnose') {
    $management = Open-Exclusive (Join-Path $root 'management.lock')
    if (!$management) { throw 'Another HapiX management operation is running.' }
}
$savedEnvironment = @{}
foreach ($name in 'CLI_API_TOKEN','HAPI_HOME','HAPI_API_URL','HAPI_DISABLE_VERSION_HANDOFF','HAPI_RUNNER_SUPERVISED','HAPI_EXTRA_HEADERS_JSON','CODEX_HOME','PATH') {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
}
try { Invoke-Manager }
finally {
    if ($management) { $management.Dispose() }
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name])
    }
}
