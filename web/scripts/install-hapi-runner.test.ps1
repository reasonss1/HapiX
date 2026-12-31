# Run with powershell.exe or pwsh -NoProfile -File web/scripts/install-hapi-runner.test.ps1
$installerPath = Join-Path $PSScriptRoot '../public/install-hapi-runner.ps1'
. $installerPath -Language en

function Assert-True($Condition, $Message) {
    if (!$Condition) { throw $Message }
}
function Assert-Rejected([scriptblock]$Work, [string]$Pattern) {
    try { & $Work }
    catch {
        if ($_.Exception.Message -notmatch $Pattern) { throw }
        return
    }
    throw "Expected failure matching $Pattern"
}

$root = Join-Path ([IO.Path]::GetTempPath()) "HAPI test $([guid]::NewGuid())"
$null = [IO.Directory]::CreateDirectory($root)
$priorPath = $env:PATH
$priorHome = $env:CODEX_HOME
$runnerEnv = @{}
foreach ($name in 'HAPI_HOME','HAPI_API_URL','HAPI_DISABLE_VERSION_HANDOFF','HAPI_RUNNER_SUPERVISED','HAPI_EXTRA_HEADERS_JSON') {
    $runnerEnv[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    foreach ($url in 'http://example.org','https://hub/x','https://user@host','https://hub?x=1','file:///x') {
        Assert-Rejected { Get-HubOrigin $url } 'HTTPS'
    }
    Assert-True ((Get-HubOrigin 'https://hub.example/') -eq 'https://hub.example') 'HTTPS normalization'
    Assert-True ((Get-HubOrigin 'http://[::1]:3006') -eq 'http://[::1]:3006') 'IPv6 loopback'
    $x64 = @{ name = 'hapi-win32-x64.zip'; digest = 'sha256:' + ('1' * 64) }
    $arm = @{ name = 'hapi-win32-arm64.zip'; digest = 'sha256:' + ('2' * 64) }
    $release = @{ assets = @($x64, $arm) }
    Assert-True ((Get-ReleaseAsset $release ARM64 22631).name -eq $arm.name) 'Prefer native ARM64'
    Assert-True ((Get-ReleaseAsset $release AMD64 19045).name -eq $x64.name) 'Expected x64'
    $release.assets = @($x64)
    Assert-True ((Get-ReleaseAsset $release ARM64 22631).name -eq $x64.name) 'Windows 11 ARM emulation'
    Assert-Rejected { Get-ReleaseAsset $release ARM64 19045 } 'No compatible'
    Assert-Rejected { Get-ReleaseAsset $release x86 22000 } 'Unsupported'
    $x64.digest = ''
    Assert-Rejected { Get-ReleaseAsset $release AMD64 22000 } 'digest'

    function Invoke-RestMethod {
        @(
            @{tag_name = 'v0.38.0'}
            @{tag_name = 'v0.37.6'; prerelease = $true}
            @{tag_name = 'v0.37.3'}
            @{tag_name = 'v0.37.8'}
        )
    }
    Assert-True ((Get-RunnerRelease '0.37.6').tag_name -eq 'v0.37.3') 'Internal patch compatibility'
    Assert-Rejected { Get-RunnerRelease '0.36.9' } 'No compatible'
    function Invoke-RestMethod { throw 'secret-from-response' }
    $origin = 'https://hub.example'
    try { Invoke-Hub '/api/auth' @{ accessToken = 'secret-from-request' }; throw 'Expected auth failure' }
    catch {
        Assert-True ($_.Exception.Message -match 'Hub request failed' -and $_.Exception.Message -notmatch 'secret') 'Redact authentication errors'
    }

    $destination = Join-Path $root 'custom.zip'
    $manifest = @{ version = '0.37.4'; bytes = 3; sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }
    function Invoke-RestMethod { $manifest }
    function Invoke-WebRequest {
        param($Uri, $Headers, $OutFile, $MaximumRedirection)
        Assert-True ($Uri -eq "$origin/api/runner-builds/windows-x64/$($manifest.sha256)") 'Unexpected archive URL'
        Assert-True ($Headers.Authorization -eq 'Bearer sample' -and $MaximumRedirection -eq 0) 'Invalid download headers'
        [IO.File]::WriteAllText($OutFile, 'abc')
    }
    Get-CustomArchive '0.37.4' 'sample' $destination
    Assert-Rejected { Get-CustomArchive '0.37.3' 'sample' $destination } 'manifest'
    $manifest.bytes = 4
    Assert-Rejected { Get-CustomArchive '0.37.4' 'sample' $destination } 'size'
    $manifest.bytes = 3
    $manifest.sha256 = '0' * 64
    Assert-Rejected { Get-CustomArchive '0.37.4' 'sample' $destination } 'SHA-256'
    function Invoke-WebRequest { throw 'sample-secret' }
    Assert-Rejected { Get-CustomArchive '0.37.4' 'sample' $destination } 'Windows Runner download failed'
    $manifest.sha256 = '../untrusted'
    Assert-Rejected { Get-CustomArchive '0.37.4' 'sample' $destination } 'manifest'

    & {
        $Language = 'zh-CN'
        $system = $env:SystemRoot
        $homeDir = Join-Path $root 'private install'
        $root = $homeDir
        $archive = Join-Path $root 'sample.tgz'
        $urlExpected = 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz'
        $attempts = @{ web = 0; resume = 0; sleeps = 0 }
        function Start-Sleep { $attempts.sleeps++ }
        function Invoke-WebRequest {
            param($Uri, $OutFile, $MaximumRedirection)
            $attempts.web++
            Assert-True ($Uri -ceq $urlExpected -and $MaximumRedirection -eq 0) 'Wrong Codex origin'
            [IO.File]::WriteAllText($OutFile, 'partial')
            throw [Net.WebException]::new('private network details')
        }
        function Resume-CodexArchive($Curl, $Url, $Archive, $Timeout) {
            $attempts.resume++
            Assert-True ($Curl -eq $client -and $Url -ceq $urlExpected -and $Timeout -gt 0) 'Unexpected resume request'
            Assert-True ([IO.File]::ReadAllText($Archive) -eq 'partial') 'Lost partial download'
            [IO.File]::AppendAllText($Archive, '-complete')
        }
        try {
            $env:SystemRoot = Join-Path $root 'mock system'
            $client = Join-Path $env:SystemRoot 'System32\curl.exe'
            $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($client))
            Assert-Rejected { Install-PrivateCodex } '无法从 registry.npmjs.org 下载 Codex'
            Assert-True ($attempts.web -eq 3 -and $attempts.sleeps -eq 2) 'Expected bounded PowerShell retries'
            Assert-True (@(Get-ChildItem -LiteralPath $root).Count -eq 1) 'Leaked staging files'
            [IO.File]::WriteAllText($client, '')
            Assert-Rejected { Get-PrivateCodexArchive $archive } 'SHA-256 校验失败'
            Assert-True ($attempts.web -eq 4 -and $attempts.resume -eq 1) 'Checksum error must stop immediately'
            Assert-True ([IO.File]::ReadAllText($archive) -eq 'partial-complete') 'Resume did not run'
            & {
                function Get-FileHash {
                    param($LiteralPath, $Algorithm)
                    Assert-True ($Algorithm -eq 'SHA256' -and [IO.File]::ReadAllText($LiteralPath) -eq 'partial-complete') 'Unchecked transfer'
                    @{ Hash = 'a268036769577a16341c3adfa83671ad659d18e955f8293ef803ef8ada7774ed' }
                }
                Get-PrivateCodexArchive $archive
            }
            $existing = Join-Path $root 'codex-0.180.0'
            $null = [IO.Directory]::CreateDirectory($existing)
            [IO.File]::WriteAllText((Join-Path $existing 'keep.txt'), 'keep')
            Assert-Rejected { Install-PrivateCodex } '已存在，未覆盖'
            Assert-True ($attempts.web -eq 5 -and [IO.File]::Exists((Join-Path $existing 'keep.txt'))) 'Existing files were touched'
        } finally {
            $env:SystemRoot = $system
        }
    }
    & {
        $Language = 'zh-CN'
        $stageDir = Join-Path $root 'stage'
        $targetDir = Join-Path $root 'target'
        $delays = [Collections.Generic.List[int]]::new()
        function Start-Sleep([int]$Milliseconds) {
            $delays.Add($Milliseconds)
            if ($recover) { $null = [IO.Directory]::CreateDirectory($stageDir) }
        }
        $recover = $false
        Assert-Rejected { Move-PrivateCodex $stageDir $targetDir } '文件占用和目录写入权限'
        Assert-True (($delays -join ',') -eq '250,500,1000,2000,4000') 'Move retries must stop'
        $delays.Clear()
        $recover = $true
        Move-PrivateCodex $stageDir $targetDir
        Assert-True ($delays.Count -eq 1 -and [IO.Directory]::Exists($targetDir)) 'Move failed to recover'
    }

    $installer = [IO.File]::ReadAllText($installerPath)
    Assert-True ([BitConverter]::ToString([IO.File]::ReadAllBytes($installerPath), 0, 3) -eq 'EF-BB-BF') 'Installer needs UTF-8 BOM for Windows PowerShell'
    Assert-True ($installer -notmatch 'Set-ExecutionPolicy|WindowStyle\s+Hidden') 'Persistent policy or hidden window'
    Assert-True ($installer.Contains('-NonInteractive -ExecutionPolicy Bypass -File')) 'Supervisor cannot start'
    & {
        $ApproveCurrentFolder = $true
        $pairingCode = 'a' * 32
        function Read-Host { 'no' }
        Confirm-Enrollment @($PWD.ProviderPath)
        Assert-Rejected { Confirm-Enrollment @($PWD.ProviderPath,'extra') } 'Pairing cancelled'
    }
    Assert-Rejected { Assert-ProjectRoots @() } 'project directory'
    Assert-Rejected { Assert-ProjectRoots @('relative') } 'absolute local'
    Assert-Rejected { Assert-ProjectRoots @([IO.Path]::GetPathRoot($root)) } 'drive root'
    Assert-Rejected { Assert-ProjectRoots @($root) } 'dedicated project'
    & {
        $priorProfile = $env:USERPROFILE
        $priorSystem = $env:SystemRoot
        $priorLocal = $env:LOCALAPPDATA
        $base = $root
        $root = Join-Path $base 'runner'
        try {
            $env:USERPROFILE = Join-Path $base 'user'
            $env:SystemRoot = Join-Path $base 'System'
            $env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'Local'
            $project = Join-Path $env:USERPROFILE 'my project'
            $sys = Join-Path $env:SystemRoot 'system32'
            foreach ($dir in @($project,$sys,$env:LOCALAPPDATA)) { $null = [IO.Directory]::CreateDirectory($dir) }
            Assert-Rejected { Assert-ProjectRoots @($env:USERPROFILE) } 'dedicated project'
            Assert-Rejected { Assert-ProjectRoots @($sys) } 'dedicated project'
            Assert-Rejected { Assert-ProjectRoots @($project,$env:LOCALAPPDATA) } 'dedicated project'
            Assert-ProjectRoots @($project)
            $Language = 'zh-CN'
            Assert-Rejected { Assert-ProjectRoots @('relative') } '绝对路径'
            Assert-Rejected { Assert-ProjectRoots @([IO.Path]::GetPathRoot($base)) } '整个磁盘'
            Assert-Rejected { Assert-ProjectRoots @($sys) } '系统目录'
            Assert-Rejected { Assert-ProjectRoots @($project,$env:LOCALAPPDATA) } '应用数据目录'
            Push-Location -LiteralPath $env:USERPROFILE
            try {
                $expected = [regex]::Escape($PWD.ProviderPath) + ".*用户主目录.*cd 'C:\\Projects\\MyApp'.*实际项目路径"
                Assert-Rejected { Assert-ProjectRoots @($PWD.ProviderPath) } $expected
            } finally { Pop-Location }
            Assert-ProjectRoots @($project)
        } finally {
            $env:USERPROFILE = $priorProfile
            $env:SystemRoot = $priorSystem
            $env:LOCALAPPDATA = $priorLocal
        }
    }
    $supervisorLock = Join-Path $root 'supervisor.lock'
    $lease = Open-Exclusive $supervisorLock
    try {
        Assert-True ($null -ne $lease) 'Acquire startup lock'
        Assert-True ($null -eq (Open-Exclusive $supervisorLock)) 'Concurrent supervisor accepted'
    } finally { $lease.Dispose() }

    $manager = Join-Path $root 'runner.ps1'
    $configPath = Join-Path $root 'runner.json'
    $stopFile = Join-Path $root 'stopped'
    & {
        $updateOwner = '101'
        $updateTarget = '0.37.4'
        $managementPath = Join-Path $root 'management.lock'
        function Get-ItemProperty { @{ PROCESSOR_ARCHITECTURE = 'AMD64'; CurrentBuildNumber = '22631' } }
        function Get-RunnerState { @{ pid = 102 } }
        function Get-CustomArchive {
            $userLease = Open-Exclusive $managementPath
            Assert-True ($null -ne $userLease) 'Automatic download blocked manual management'
            try {
                if ($manualStop) { [IO.File]::WriteAllText($stopFile, '') }
            } finally { $userLease.Dispose() }
        }
        [IO.File]::WriteAllText($configPath, '{}')
        foreach ($manualStop in $true, $false) {
            $script:management = Open-Exclusive $managementPath
            try {
                Assert-Rejected { Install-Binary '0.37.4' 'jwt' $true } 'changed during download'
                Assert-True ([IO.File]::Exists($stopFile) -eq $manualStop) 'Lost manual stop'
                Assert-True ($null -ne $script:management) 'Missing management lock after download'
            } finally {
                if ($script:management) { $script:management.Dispose() }
                [IO.File]::Delete($stopFile)
            }
        }
        [IO.File]::Delete($configPath)
    }
    $env:CODEX_HOME = Join-Path $root '.codex'
    $null = [IO.Directory]::CreateDirectory($env:CODEX_HOME)
    $native = Join-Path $env:CODEX_HOME 'config.toml'
    Save-Atomic $native 'preserve'
    # Run the actual CLI checks with an isolated launcher and no real credentials.
    & {
        $stub = Join-Path $root 'codex-test.ps1'
        [IO.File]::WriteAllText($stub, @'
if ($args[0] -eq '--version') { Write-Output "codex-cli $testVersion"; exit 0 }
if ($args[0] -ne 'login' -or $args[1] -ne 'status') { throw 'Unexpected CLI call' }
Write-Output 'private-login-data'
Write-Error 'private-login-error'
exit $testLoginExit
'@)
        function Get-Command { [pscustomobject]@{ Source = $stub } }
        $testVersion = '0.154.0'
        foreach ($testLoginExit in 1, 0) {
            $result = Test-Codex *>&1
            $output = $result | Out-String
            Assert-True ($output -notmatch 'private-login') 'Login output leaked'
            Assert-True ($result[-1] -eq $root) 'Lost Codex location'
            if ($testLoginExit) {
                Assert-True ($output -match 'login unconfirmed' -and $output -notmatch 'login confirmed') 'Invalid login warning'
            } else { Assert-True ($output -match 'login confirmed') 'Missing login detection' }
        }
        function Install-PrivateCodex { throw 'Unexpected download' }
        $null = Test-Codex -InstallIfNeeded
        function Install-PrivateCodex { $script:testInstallCount++; [pscustomobject]@{ Source = $stub } }
        $script:testInstallCount = 0
        $testVersion = '0.153.0'
        Assert-Rejected { Test-Codex } 'Update Codex'
        Assert-Rejected { Test-Codex -InstallIfNeeded } 'Update Codex'
        function Get-Command { }
        $testVersion = '0.180.0'
        Assert-True ((Test-Codex -InstallIfNeeded) -eq $root -and $script:testInstallCount -eq 2) 'Missing or old CLI fallback'
        Assert-Rejected { Test-Codex } 'Install the native'
        function Get-RunnerState { @{ startedWithMachineId = 'mine' } }
        function Invoke-Hub { $sourceState }
        $sourceState = @{ active = $null; sources = @() }
        Assert-True ((Show-CodexSourceStatus 'jwt' *>&1 | Out-String) -match 'No active') 'Missing source status'
        $sourceState.sources = @(@{ id = 'saved' })
        $notice = Show-CodexSourceStatus 'jwt' *>&1 | Out-String
        Assert-True ($notice -match 'saved but inactive' -and $notice -match 'Sync to devices' -and $notice -match 'NEW Codex session') 'Missing instructions for saved sources'
        $sourceState = @{ active = @{version = 1}; devices = @(
            @{ id = 'other'; status = 'synced'; online = $true; supportsSync = $true }
            @{ id = 'mine'; status = 'pending'; online = $true; supportsSync = $true }
        ) }
        Assert-True ((Show-CodexSourceStatus 'jwt' *>&1 | Out-String) -match 'pending') 'Reported another device'
        $sourceState.devices[1].status = 'synced'
        Assert-True ((Show-CodexSourceStatus 'jwt' *>&1 | Out-String) -match 'synced') 'Missing sync receipt'
        $sourceState.devices[1].status = 'failed'
        Assert-True ((Show-CodexSourceStatus 'jwt' *>&1 | Out-String) -match 'sync failed') 'Missing sync failure'
        function Invoke-Hub { throw 'private-api-error' }
        $output = Show-CodexSourceStatus 'jwt' *>&1 | Out-String
        Assert-True ($output -match 'unavailable' -and $output -notmatch 'private-api-error') 'Status failure leaked'
    }
    function Test-Codex { 'C:\Program Files\Codex' }
    function Invoke-Hub { @{ appVersion = '0.37.4'; capabilities = @{ customWindowsX64Runner = $true } } }
    function Get-InstallToken { 'example:team' }
    function Get-Login { 'jwt' }
    function Install-Binary($version, $jwt, $custom) {
        Assert-True ($version -eq [version]'0.37.4' -and $jwt -eq 'jwt' -and $custom) 'Missing authenticated Hub selection'
        '0.37.3'
    }
    & {
        function Start-Process { throw 'Policy rejected process' }
        Assert-Rejected { Start-ManagedRunner @{} 'test' } 'Ask IT'
        Assert-True ([IO.File]::Exists($stopFile)) 'Policy rejection should stop the supervisor'
        [IO.File]::Delete($stopFile)
    }
    function Stop-ManagedRunner { [IO.File]::WriteAllText($stopFile, '') }
    function Start-ManagedRunner { [IO.File]::Delete($stopFile) }
    function Set-LoginShortcut([bool]$Enabled) { $script:shortcutEvents += @($Enabled) }
    $script:shortcutEvents = @()
    $Action = 'Install'
    & {
        function Read-Host { 'NO' }
        function Get-InstallToken { throw 'redeemed too early' }
        Assert-Rejected { Install-Runner $null } 'Pairing cancelled'
        Assert-True (![IO.File]::Exists($configPath)) 'Credentials saved before consent'
    }
    function Read-Host { 'YES' }
    Install-Runner $null
    Assert-True ($shortcutEvents.Count -eq 0) 'Autostart must be opt-in'
    & {
        $Action = 'EnableAutoStart'
        function Read-Host { 'no' }
        Assert-Rejected { Invoke-Manager } 'No startup changes'
    }
    Assert-True ($shortcutEvents.Count -eq 0) 'Startup enabled without approval'
    $Action = 'EnableAutoStart'
    Invoke-Manager
    $Action = 'DisableAutoStart'
    Invoke-Manager
    Assert-True ($shortcutEvents.Count -eq 2 -and $shortcutEvents[0] -and !$shortcutEvents[1]) 'Startup actions failed'
    $Action = 'Install'
    $saved = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
    Assert-True ([BitConverter]::ToString([IO.File]::ReadAllBytes($manager), 0, 3) -eq 'EF-BB-BF') 'Installed manager lost its UTF-8 BOM'
    Assert-True ([BitConverter]::ToString([IO.File]::ReadAllBytes($configPath), 0, 3) -ne 'EF-BB-BF') 'Unexpected BOM in runner.json'
    Assert-True ($saved.roots.Count -eq 1 -and $saved.roots[0] -eq $PWD.ProviderPath) 'Missing project folder'
    Assert-True ((Get-PlainToken $saved.credential) -eq 'example:team') 'Credential round trip'
    Assert-True (![IO.File]::ReadAllText($configPath).Contains('example:team')) 'Token in plaintext'
    Install-Runner $saved
    Assert-True (([IO.File]::ReadAllText($configPath) | ConvertFrom-Json).roots.Count -eq 1) 'Duplicate workspace'
    function Get-InstallToken { 'example:other' }
    Assert-Rejected { Install-Runner $saved } 'namespace'
    $Action = 'Upgrade'
    function Install-Binary { '0.37.4' }
    & {
        $updateOwner = '101'
        $updateTarget = '0.37.4'
        $updateTicket = 'fixture-ticket'
        $origin = Get-HubOrigin $saved.hub
        function Get-RunnerState { @{ pid = 101; httpPort = 32000; startedWithApiUrl = $origin; startedWithCliVersion = '0.37.3' } }
        function Test-ConnectionToRunner { $true }
        function Test-Codex { throw 'Automatic upgrades must not install Codex' }
        function Invoke-RestMethod {
            param($Method, $Uri, $Body)
            Assert-True ($Uri -ceq 'http://127.0.0.1:32000/prepare-update') 'Unexpected update destination'
            Assert-True (($Body | ConvertFrom-Json).ticket -ceq $updateTicket) 'Missing switch ticket'
            @{ ready = $ready }
        }
        $ready = $false
        Assert-Rejected { Install-Runner $saved } 'busy'
        Assert-True (![IO.File]::Exists($stopFile)) 'Busy Runner stopped'
        $ready = $true
        $updateTarget = '0.37.5'
        Assert-Rejected { Install-Runner $saved } 'no longer applies'
        $updateTarget = '0.37.4'
        $updateOwner = '999'
        Assert-Rejected { Install-Runner $saved } 'no longer applies'
        $updateOwner = '101'
        Assert-Rejected { Assert-AutoUpgrade $saved '0.37.4' $false } 'no longer applies'
        & {
            $script:restored = $false
            function Start-ManagedRunner { [IO.File]::WriteAllText($stopFile, ''); throw 'launch failed' }
            function Start-Process { $script:restored = $true }
            Assert-Rejected { Install-Runner $saved } 'launch failed'
            Assert-True ($script:restored -and ![IO.File]::Exists($stopFile)) 'Automatic rollback did not restart the previous Runner'
            Assert-True (([IO.File]::ReadAllText($configPath) | ConvertFrom-Json).version -eq $saved.version) 'Automatic rollback lost the previous version'
        }
        Install-Runner $saved
        $upgraded = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        Assert-True ($upgraded.version -eq '0.37.4' -and $upgraded.roots[0] -eq $saved.roots[0]) 'Upgrade lost workspace'
        Save-Atomic $configPath ($saved | ConvertTo-Json)
    }
    & {
        function Start-ManagedRunner { [IO.File]::WriteAllText($stopFile, ''); throw 'policy denial' }
        function Start-Process { $script:unexpectedStart = $true }
        Assert-Rejected { Install-Runner $saved } 'policy denial'
        Assert-True (!$unexpectedStart) 'A denied launch must not retry'
        Assert-True ([IO.File]::Exists($stopFile)) 'Policy rejection should stay stopped'
        [IO.File]::Delete($stopFile)
    }
    function Start-ManagedRunner { [IO.File]::Delete($stopFile); throw 'registration failed' }
    function Start-Process { $script:restartRequested = $true }
    Save-Atomic $manager 'previous manager'
    Assert-Rejected { Install-Runner $saved } 'registration failed'
    Assert-True $restartRequested 'Previous Runner not restarted'
    Assert-True (([IO.File]::ReadAllText($configPath) | ConvertFrom-Json).version -eq '0.37.3') 'Config rollback'
    Assert-True ([IO.File]::ReadAllText($manager) -eq 'previous manager') 'Manager rollback'
    Assert-True ([IO.File]::ReadAllText($native) -eq 'preserve') 'Codex config changed'
    [IO.File]::WriteAllText($stopFile, '')
    Install-Runner $saved
    Assert-True ([IO.File]::Exists($stopFile)) 'Upgrade restarted a stopped Runner'

    function Invoke-Hub { @{ appVersion = '0.37.5' } }
    Assert-Rejected { Install-Runner $saved } 'no longer offers'

    $ThreadId = 'not-a-uuid'
    Assert-Rejected { Resume-Codex $saved } 'UUID'
    $ThreadId = [guid]::NewGuid().ToString()
    $locks = [IO.Directory]::CreateDirectory((Join-Path $env:CODEX_HOME 'thread-writer-locks'))
    $writer = Open-Exclusive (Join-Path $locks.FullName "$ThreadId.lock")
    try { Assert-Rejected { Resume-Codex $saved } 'busy' }
    finally { $writer.Dispose() }
    Write-Host 'Windows installer checks passed.'
} finally {
    $env:PATH = $priorPath
    $env:CODEX_HOME = $priorHome
    foreach ($name in $runnerEnv.Keys) {
        [Environment]::SetEnvironmentVariable($name, $runnerEnv[$name])
    }
    Remove-Item -LiteralPath $root -Recurse -Force
}
