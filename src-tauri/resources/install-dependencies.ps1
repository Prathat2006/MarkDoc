param(
    [Parameter(Mandatory = $true)]
    [string]$InstallRoot
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Resolve-CleanPath {
    param([string]$RawPath)
    $cleaned = $RawPath.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($cleaned)) {
        throw "InstallRoot cannot be empty."
    }
    $full = [System.IO.Path]::GetFullPath($cleaned)
    $root = [System.IO.Path]::GetPathRoot($full)
    if ($full -ne $root) {
        $full = $full.TrimEnd('\', '/')
    }
    return $full
}

function Test-DirectoryWritable {
    param([string]$Directory)
    try {
        New-Item -ItemType Directory -Path $Directory -Force | Out-Null
        $probe = Join-Path $Directory (".mdtodocx-setup-probe-" + [guid]::NewGuid())
        [IO.File]::WriteAllText($probe, "ok")
        Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
        return $true
    }
    catch {
        return $false
    }
}

$requestedRoot = Resolve-CleanPath $InstallRoot
$effectiveRoot = $requestedRoot
$usedFallback = $false
if (-not (Test-DirectoryWritable $requestedRoot)) {
    $fallbackRoot = Join-Path $env:APPDATA "com.markdoc.desktop"
    if (-not (Test-DirectoryWritable $fallbackRoot)) {
        throw "Neither '$requestedRoot' nor '$fallbackRoot' is writable for dependency setup."
    }
    $effectiveRoot = Resolve-CleanPath $fallbackRoot
    $usedFallback = $true
}

$toolsRoot = Join-Path $effectiveRoot "tools"
$logPath = Join-Path $effectiveRoot "install-dependencies.log"
New-Item -ItemType Directory -Path $toolsRoot -Force | Out-Null

$transcriptStarted = $false
try {
    Start-Transcript -LiteralPath $logPath -Force | Out-Null
    $transcriptStarted = $true
}
catch {
    "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Could not start setup transcript: $_" |
        Add-Content -LiteralPath $logPath -ErrorAction SilentlyContinue
}

function Write-Status {
    param([string]$Message)
    Write-Host "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
}

function Invoke-WithRetry {
    param(
        [string]$Description,
        [scriptblock]$Action,
        [int]$Attempts = 3
    )
    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
        try {
            return & $Action
        }
        catch {
            if ($attempt -ge $Attempts) {
                throw
            }
            $delay = $attempt * 2
            Write-Status "$Description failed (attempt $attempt/$Attempts): $_. Retrying in ${delay}s..."
            Start-Sleep -Seconds $delay
        }
    }
}

function Format-ProcessArgument {
    param([string]$Value)
    # Escape backslashes preceding quotes and any trailing backslashes so Windows
    # command-line parsing never swallows the closing double quote.
    $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    return '"' + $escaped + '"'
}

function Find-AppTool {
    param([string]$RelativePath)
    $roots = @($toolsRoot)
    $requestedTools = Join-Path $requestedRoot "tools"
    if ($requestedTools -ne $toolsRoot) {
        $roots += $requestedTools
    }
    if ($env:APPDATA) {
        $appDataTools = Join-Path $env:APPDATA "com.markdoc.desktop\tools"
        if ($roots -notcontains $appDataTools) {
            $roots += $appDataTools
        }
    }
    foreach ($root in $roots) {
        $path = Join-Path $root $RelativePath
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            return $path
        }
    }
    return $null
}

function Find-PathTool {
    param([string]$Name)
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($command) {
        return $command.Source
    }

    $directories = @()
    foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)}) |
        Where-Object { $_ }) {
        $directories += @(
            (Join-Path $root "Pandoc"),
            (Join-Path $root "Graphviz\bin"),
            (Join-Path $root "MiKTeX\miktex\bin\x64"),
            (Join-Path $root "nodejs")
        )
    }
    foreach ($root in @($env:LOCALAPPDATA, $env:APPDATA) | Where-Object { $_ }) {
        $directories += @(
            (Join-Path $root "Programs\MiKTeX\miktex\bin\x64"),
            (Join-Path $root "Programs\Pandoc"),
            (Join-Path $root "npm")
        )
    }
    $extensions = if ([System.IO.Path]::GetExtension($Name)) {
        @("")
    }
    else {
        @(".exe", ".cmd", ".bat")
    }
    foreach ($directory in $directories) {
        foreach ($extension in $extensions) {
            $path = Join-Path $directory "$Name$extension"
            if (Test-Path -LiteralPath $path -PathType Leaf) {
                return $path
            }
        }
    }
    return $null
}

function Get-NativeCommandOutput {
    param(
        [string]$Executable,
        [string[]]$Arguments
    )

    # Windows PowerShell 5.1 surfaces native stderr as an ErrorRecord. Some
    # tools (notably pdftoppm -v) print a successful version banner to stderr.
    # Temporarily relax the preference so that banner can be captured and the
    # caller can validate the real process exit code.
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = & $Executable @Arguments 2>&1 | Out-String
        $exitCode = $LASTEXITCODE
        return [pscustomobject]@{ Output = $output; ExitCode = $exitCode }
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }
}

function Invoke-CheckedProcess {
    param(
        [string]$Executable,
        [string[]]$Arguments,
        [string]$Description,
        [string]$OutputPath
    )

    $quotedArguments = $Arguments | ForEach-Object { Format-ProcessArgument $_ }
    $process = Start-Process -FilePath $Executable `
        -ArgumentList ($quotedArguments -join " ") `
        -Wait -PassThru -NoNewWindow `
        -RedirectStandardOutput $OutputPath `
        -RedirectStandardError "$OutputPath.err"
    if ($process.ExitCode -ne 0) {
        $details = Get-Content -LiteralPath $OutputPath -Raw -ErrorAction SilentlyContinue
        $errors = Get-Content -LiteralPath "$OutputPath.err" -Raw -ErrorAction SilentlyContinue
        throw "$Description failed with exit code $($process.ExitCode). $errors $details"
    }
}

function Get-HeaderString {
    param($Headers, [string]$Name)
    if ($null -eq $Headers) { return "" }
    $value = $Headers[$Name]
    if ($null -eq $value) { return "" }
    if ($value -is [array]) { return [string]($value | Select-Object -First 1) }
    return [string]$value
}

function Install-Pandoc {
    $destination = Join-Path $toolsRoot "pandoc"
    $downloadDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("MarkDoc-pandoc-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $downloadDirectory -Force | Out-Null
    try {
        Write-Status "Pandoc was not found. Downloading the latest official Windows release."
        $headers = @{ "User-Agent" = "MarkDoc-Desktop-Installer" }
        $release = Invoke-WithRetry -Description "Pandoc release lookup" -Action {
            Invoke-RestMethod -Uri "https://api.github.com/repos/jgm/pandoc/releases/latest" -Headers $headers
        }
        $asset = $release.assets |
            Where-Object { $_.name -match '^pandoc-[\d.]+-windows-x86_64\.zip$' } |
            Select-Object -First 1
        if (-not $asset) {
            throw "The latest Pandoc release did not provide a Windows x64 ZIP archive."
        }
        $expectedDigest = ""
        if ($asset.digest -match '^sha256:([0-9a-fA-F]{64})$') {
            $expectedDigest = $Matches[1]
        }

        $archive = Join-Path $downloadDirectory $asset.name
        Invoke-WithRetry -Description "Pandoc archive download" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $archive
        }
        if ($expectedDigest) {
            $actualDigest = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
            if ($actualDigest -ne $expectedDigest) {
                throw "The downloaded Pandoc archive failed its SHA-256 verification."
            }
        }
        else {
            throw "The latest Pandoc release did not provide a SHA-256 digest for $($asset.name)."
        }

        $unpacked = Join-Path $downloadDirectory "unpacked"
        Expand-Archive -LiteralPath $archive -DestinationPath $unpacked -Force
        $pandocExecutable = Get-ChildItem -LiteralPath $unpacked -Filter "pandoc.exe" -File -Recurse |
            Select-Object -First 1
        if (-not $pandocExecutable) {
            throw "The downloaded Pandoc archive did not contain pandoc.exe."
        }

        if (Test-Path -LiteralPath $destination) {
            Remove-Item -LiteralPath $destination -Recurse -Force -ErrorAction SilentlyContinue
        }
        New-Item -ItemType Directory -Path $destination -Force | Out-Null
        Get-ChildItem -LiteralPath $pandocExecutable.DirectoryName -Force |
            Copy-Item -Destination $destination -Recurse -Force
        $probe = Get-NativeCommandOutput -Executable (Join-Path $destination "pandoc.exe") -Arguments @("--version")
        $firstLine = ($probe.Output -split "`r?`n" | Select-Object -First 1).Trim()
        if ($probe.ExitCode -ne 0 -or $firstLine -notmatch '^pandoc ') {
            throw "The app-local Pandoc installation did not pass its version check."
        }
        Write-Status "Installed app-local $firstLine."
    }
    finally {
        Remove-Item -LiteralPath $downloadDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Install-Graphviz {
    $destination = Join-Path $toolsRoot "graphviz"
    $downloadDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("MarkDoc-graphviz-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $downloadDirectory -Force | Out-Null
    try {
        Write-Status "Graphviz was not found. Downloading the latest official Windows x64 archive."
        $page = Invoke-WithRetry -Description "Graphviz download page lookup" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri "https://graphviz.org/download/"
        }
        $archiveMatch = [regex]::Match(
            $page.Content,
            'https://gitlab\.com/api/v4/projects/4207231/packages/generic/graphviz-releases/[\d.]+/windows_10_cmake_Release_Graphviz-[\d.]+-win64\.zip'
        )
        if (-not $archiveMatch.Success) {
            throw "The official Graphviz download page did not provide a Windows x64 ZIP archive."
        }

        $archiveUrl = $archiveMatch.Value
        $archiveName = [System.IO.Path]::GetFileName($archiveUrl)
        $archive = Join-Path $downloadDirectory $archiveName
        $archiveResponse = Invoke-WithRetry -Description "Graphviz archive download" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri $archiveUrl -OutFile $archive -PassThru
        }
        $expectedDigest = Get-HeaderString -Headers $archiveResponse.Headers -Name "x-checksum-sha256"
        $checksumResponse = $null
        if ($expectedDigest -notmatch '(?i)^[0-9a-f]{64}$') {
            # Some GitLab package mirrors return a stale checksum sidecar.
            # Prefer the digest attached to the actual archive response.
            $checksumResponse = Invoke-WithRetry -Description "Graphviz checksum download" -Action {
                Invoke-WebRequest -UseBasicParsing -Uri "$archiveUrl.sha256"
            }
            $expectedDigest = Get-HeaderString -Headers $checksumResponse.Headers -Name "x-checksum-sha256"
        }
        if ($expectedDigest -notmatch '(?i)^[0-9a-f]{64}$' -and $null -ne $checksumResponse) {
            $checksum = [regex]::Match([string]$checksumResponse.Content, '(?i)\b[0-9a-f]{64}\b')
            if ($checksum.Success) {
                $expectedDigest = $checksum.Value
            }
        }
        if ($expectedDigest -notmatch '(?i)^[0-9a-f]{64}$') {
            throw "The official Graphviz checksum endpoint did not provide a valid SHA-256 digest in its header or body."
        }
        $actualDigest = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
        if ($actualDigest -ne $expectedDigest) {
            throw "The downloaded Graphviz archive failed its SHA-256 verification."
        }

        $unpacked = Join-Path $downloadDirectory "unpacked"
        Expand-Archive -LiteralPath $archive -DestinationPath $unpacked -Force
        $dot = Get-ChildItem -LiteralPath $unpacked -Filter "dot.exe" -File -Recurse |
            Where-Object { $_.Directory.Name -eq "bin" } |
            Select-Object -First 1
        if (-not $dot) {
            throw "The downloaded Graphviz archive did not contain bin\dot.exe."
        }

        if (Test-Path -LiteralPath $destination) {
            Remove-Item -LiteralPath $destination -Recurse -Force -ErrorAction SilentlyContinue
        }
        New-Item -ItemType Directory -Path $destination -Force | Out-Null
        Get-ChildItem -LiteralPath $dot.Directory.Parent.FullName -Force |
            Copy-Item -Destination $destination -Recurse -Force
        $probe = Get-NativeCommandOutput -Executable (Join-Path $destination "bin\dot.exe") -Arguments @("-V")
        if ($probe.ExitCode -ne 0 -or $probe.Output -notmatch 'graphviz version') {
            throw "The app-local Graphviz installation did not pass its version check."
        }
        Write-Status "Installed app-local Graphviz: $($probe.Output.Trim())."
    }
    finally {
        Remove-Item -LiteralPath $downloadDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Test-GraphvizRuntime {
    $dot = Find-AppTool "graphviz\bin\dot.exe"
    if (-not $dot) {
        $dot = Find-PathTool "dot"
    }
    if (-not $dot) {
        return $false
    }
    $probe = Get-NativeCommandOutput -Executable $dot -Arguments @("-V")
    return ($probe.ExitCode -eq 0 -and $probe.Output -match 'graphviz version')
}

function Find-AppBrowser {
    $browserCandidates = @(
        @{ Root = (Join-Path $toolsRoot "chromium\chrome\win64"); File = "chrome.exe" },
        @{ Root = (Join-Path $toolsRoot "chromium\chrome-win64"); File = "chrome.exe" },
        @{ Root = (Join-Path $toolsRoot "chromium\chrome-headless-shell\win64"); File = "chrome-headless-shell.exe" },
        @{ Root = (Join-Path $env:USERPROFILE ".cache\puppeteer\chrome\win64"); File = "chrome.exe" },
        @{ Root = (Join-Path $env:USERPROFILE ".cache\puppeteer\chrome-headless-shell\win64"); File = "chrome-headless-shell.exe" }
    )
    if ($requestedRoot -ne $effectiveRoot) {
        $browserCandidates += @(
            @{ Root = (Join-Path $requestedRoot "tools\chromium\chrome\win64"); File = "chrome.exe" },
            @{ Root = (Join-Path $requestedRoot "tools\chromium\chrome-headless-shell\win64"); File = "chrome-headless-shell.exe" }
        )
    }
    foreach ($candidate in $browserCandidates) {
        if (Test-Path -LiteralPath $candidate.Root -PathType Container) {
            $browser = Get-ChildItem -LiteralPath $candidate.Root -Filter $candidate.File -File -Recurse |
                Select-Object -First 1
            if ($browser) {
                return $browser.FullName
            }
        }
    }

    foreach ($variable in @("PUPPETEER_EXECUTABLE_PATH", "CHROME_PATH")) {
        $path = [Environment]::GetEnvironmentVariable($variable)
        if ($path -and (Test-Path -LiteralPath $path -PathType Leaf)) {
            return $path
        }
    }
    foreach ($root in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}) |
        Where-Object { $_ }) {
        foreach ($relative in @(
            "Google\Chrome\Application\chrome.exe",
            "Microsoft\Edge\Application\msedge.exe"
        )) {
            $path = Join-Path $root $relative
            if (Test-Path -LiteralPath $path -PathType Leaf) {
                return $path
            }
        }
    }
    return $null
}

function Test-MermaidRuntime {
    $mmdc = Find-AppTool "mermaid\mmdc.cmd"
    $node = Find-AppTool "mermaid\node.exe"
    if (-not $mmdc) {
        $mmdc = Find-PathTool "mmdc"
    }
    if (-not $node) {
        $node = Find-PathTool "node"
    }
    if (-not $mmdc -or -not $node -or -not (Find-AppBrowser)) {
        return $false
    }
    $nodeProbe = Get-NativeCommandOutput -Executable $node -Arguments @("--version")
    if ($nodeProbe.ExitCode -ne 0 -or $nodeProbe.Output -notmatch '(?m)^v(\d+\.\d+\.\d+)') {
        return $false
    }
    return ([version]$Matches[1] -ge [version]"22.13.0")
}

function Install-MermaidRuntime {
    $mermaidRoot = Join-Path $toolsRoot "mermaid"
    $downloadDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("MarkDoc-mermaid-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $downloadDirectory -Force | Out-Null
    try {
        Write-Status "A complete Mermaid runtime was not found. Downloading Node.js and Mermaid CLI."
        $nodeReleases = Invoke-WithRetry -Description "Node.js release index lookup" -Action {
            Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json"
        }
        $nodeRelease = $nodeReleases |
            Where-Object {
                $_.version -match '^v22\.' -and $_.files -contains "win-x64-zip"
            } |
            Select-Object -First 1
        if (-not $nodeRelease) {
            throw "The Node.js download index did not contain a supported Windows x64 release."
        }

        $nodeArchiveName = "node-$($nodeRelease.version)-win-x64.zip"
        $nodeBaseUrl = "https://nodejs.org/dist/$($nodeRelease.version)"
        $checksums = Invoke-WithRetry -Description "Node.js checksum download" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri "$nodeBaseUrl/SHASUMS256.txt"
        }
        $checksumLine = $checksums.Content -split "`n" |
            Where-Object { $_ -match "\s+$([regex]::Escape($nodeArchiveName))\s*$" } |
            Select-Object -First 1
        if (-not $checksumLine) {
            throw "The Node.js release checksum file did not contain $nodeArchiveName."
        }
        $expectedDigest = ($checksumLine.Trim() -split '\s+')[0]
        $nodeArchive = Join-Path $downloadDirectory $nodeArchiveName
        Invoke-WithRetry -Description "Node.js archive download" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri "$nodeBaseUrl/$nodeArchiveName" -OutFile $nodeArchive
        }
        $actualDigest = (Get-FileHash -LiteralPath $nodeArchive -Algorithm SHA256).Hash
        if ($actualDigest -ne $expectedDigest) {
            throw "The downloaded Node.js archive failed its SHA-256 verification."
        }

        $nodeUnpacked = Join-Path $downloadDirectory "node"
        Expand-Archive -LiteralPath $nodeArchive -DestinationPath $nodeUnpacked -Force
        $nodeExecutable = Get-ChildItem -LiteralPath $nodeUnpacked -Filter "node.exe" -File -Recurse |
            Select-Object -First 1
        if (-not $nodeExecutable) {
            throw "The downloaded Node.js archive did not contain node.exe."
        }
        New-Item -ItemType Directory -Path $mermaidRoot -Force | Out-Null
        Get-ChildItem -LiteralPath $nodeExecutable.DirectoryName -Force |
            Copy-Item -Destination $mermaidRoot -Recurse -Force

        $node = Join-Path $mermaidRoot "node.exe"
        # The npm tree inside the Node.js ZIP can omit package metadata and
        # node-gyp files. Fetch the complete official npm package and verify
        # its registry-published SHA-512 integrity before extracting it.
        $npmRelease = Invoke-WithRetry -Description "npm package metadata lookup" -Action {
            Invoke-RestMethod -Uri "https://registry.npmjs.org/npm/10.9.4"
        }
        if ($npmRelease.dist.integrity -notmatch '^sha512-(.+)$') {
            throw "The npm registry did not provide a SHA-512 integrity value for npm 10.9.4."
        }
        $expectedNpmIntegrity = $Matches[1]
        $npmArchive = Join-Path $downloadDirectory "npm-10.9.4.tgz"
        Invoke-WithRetry -Description "npm package download" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri $npmRelease.dist.tarball -OutFile $npmArchive
        }
        $actualNpmIntegrity = [Convert]::ToBase64String(
            [Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes($npmArchive))
        )
        if ($actualNpmIntegrity -ne $expectedNpmIntegrity) {
            throw "The downloaded npm package failed its SHA-512 integrity verification."
        }
        $npmPackageRoot = Join-Path $downloadDirectory "npm-package"
        New-Item -ItemType Directory -Path $npmPackageRoot -Force | Out-Null
        $tarExe = Join-Path $env:SystemRoot "System32\tar.exe"
        if (-not (Test-Path -LiteralPath $tarExe -PathType Leaf)) {
            $tarExe = "tar.exe"
        }
        & $tarExe -xzf $npmArchive -C $npmPackageRoot
        if ($LASTEXITCODE -ne 0) {
            throw "The verified npm package could not be extracted."
        }
        $npmCli = Join-Path $npmPackageRoot "package\bin\npm-cli.js"
        if (-not (Test-Path -LiteralPath $npmCli -PathType Leaf)) {
            throw "The verified npm package did not contain npm's command-line entry point."
        }

        $existingBrowser = Find-AppBrowser
        $previousBrowserCache = $env:PUPPETEER_CACHE_DIR
        $previousSkipDownload = $env:PUPPETEER_SKIP_DOWNLOAD
        $previousPath = $env:PATH
        $env:PUPPETEER_CACHE_DIR = Join-Path $toolsRoot "chromium"
        # Ensure lifecycle scripts (e.g. Puppeteer's Chromium download) can invoke
        # the app-local node.exe even on devices without a global Node.js install.
        $env:PATH = "$mermaidRoot;$env:PATH"
        if ($existingBrowser) {
            Write-Status "Reusing existing browser at $existingBrowser for Mermaid."
            $env:PUPPETEER_SKIP_DOWNLOAD = "true"
        }
        else {
            Write-Status "No system Chromium/Chrome/Edge found; downloading Chromium for Mermaid."
            Remove-Item Env:PUPPETEER_SKIP_DOWNLOAD -ErrorAction SilentlyContinue
        }
        try {
            Invoke-CheckedProcess -Executable $node `
                -Arguments @(
                    $npmCli,
                    "install",
                    "--prefix",
                    $mermaidRoot,
                    "--omit=dev",
                    "--no-audit",
                    "--no-fund",
                    "@mermaid-js/mermaid-cli@12.0.0",
                    "puppeteer@^25.0.0"
                ) `
                -Description "Mermaid CLI installation" `
                -OutputPath (Join-Path $downloadDirectory "npm-install.log")
        }
        finally {
            $env:PATH = $previousPath
            if ($null -eq $previousBrowserCache) {
                Remove-Item Env:PUPPETEER_CACHE_DIR -ErrorAction SilentlyContinue
            }
            else {
                $env:PUPPETEER_CACHE_DIR = $previousBrowserCache
            }
            if ($null -eq $previousSkipDownload) {
                Remove-Item Env:PUPPETEER_SKIP_DOWNLOAD -ErrorAction SilentlyContinue
            }
            else {
                $env:PUPPETEER_SKIP_DOWNLOAD = $previousSkipDownload
            }
        }

        $cli = Join-Path $mermaidRoot "node_modules\@mermaid-js\mermaid-cli\src\cli.js"
        $browser = Find-AppBrowser
        if (-not (Test-Path -LiteralPath $cli -PathType Leaf) -or -not $browser) {
            throw "Mermaid setup completed, but its CLI or browser executable is missing."
        }
        @'
@echo off
setlocal
"%~dp0node.exe" "%~dp0node_modules\@mermaid-js\mermaid-cli\src\cli.js" %*
exit /b %ERRORLEVEL%
'@ | Set-Content -LiteralPath (Join-Path $mermaidRoot "mmdc.cmd") -Encoding ASCII
        $versionProbe = Get-NativeCommandOutput -Executable $node -Arguments @($cli, "--version")
        if ($versionProbe.ExitCode -ne 0) {
            throw "Installed Mermaid CLI failed its version check: $($versionProbe.Output)"
        }
        Write-Status "Installed Mermaid CLI ($($versionProbe.Output.Trim())) and Node.js ($($nodeRelease.version))."
    }
    finally {
        Remove-Item -LiteralPath $downloadDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Find-TexExecutable {
    param([string]$Name)
    $candidates = @(
        "miktex\texmfs\install\miktex\bin\x64\$Name.exe",
        "miktex\texmfs\install\bin\x64\$Name.exe",
        "texmfs\install\miktex\bin\x64\$Name.exe",
        "texmfs\install\bin\x64\$Name.exe"
    )
    foreach ($relativePath in $candidates) {
        $executable = Find-AppTool $relativePath
        if ($executable) { return $executable }
    }
    return (Find-PathTool $Name)
}

function Test-TexRuntime {
    foreach ($name in @("xelatex", "pdflatex", "pdftoppm", "initexmf")) {
        $executable = Find-TexExecutable $name
        if (-not $executable) {
            return $false
        }
        $versionArgument = if ($name -eq "pdftoppm") { "-v" } else { "--version" }
        $probe = Get-NativeCommandOutput -Executable $executable -Arguments @($versionArgument)
        if ($probe.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($probe.Output)) {
            return $false
        }
    }
    return $true
}

function Get-MiKTeXSetupDigest {
    # MiKTeX publishes the setup utility archive SHA-256 on its official download
    # page. The standalone EXE itself is unsigned, so fetch the published digest
    # dynamically (falling back to the last verified digest if the page layout changes).
    $fallbackDigest = "0571e90f6d94353089b4f189fd82a532f9fe559a388c7e7f1102b14b3c1ae27d"
    try {
        $page = Invoke-WithRetry -Description "MiKTeX download page lookup" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri "https://miktex.org/download"
        }
        $match = [regex]::Match(
            $page.Content,
            'miktexsetup-[^<]+-x64\.zip[\s\S]{0,600}?SHA-256:</div>\s*<div[^>]*>([0-9a-fA-F]{64})</div>'
        )
        if ($match.Success) {
            return $match.Groups[1].Value
        }
    }
    catch {
        Write-Status "Could not read live MiKTeX digest ($_); falling back to pinned digest."
    }
    return $fallbackDigest
}

function Install-PortableMiKTeX {
    $downloadDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("MarkDoc-miktex-" + [guid]::NewGuid())
    $repository = Join-Path $downloadDirectory "repository"
    $miktexRoot = Join-Path $toolsRoot "miktex"
    New-Item -ItemType Directory -Path $downloadDirectory -Force | Out-Null
    $succeeded = $false
    try {
        Write-Status "A complete TeX toolchain was not found. Downloading the official MiKTeX setup utility."
        $expectedDigest = Get-MiKTeXSetupDigest
        $setupArchive = Join-Path $downloadDirectory "miktexsetup-x64.zip"
        Invoke-WithRetry -Description "MiKTeX setup utility download" -Action {
            Invoke-WebRequest -UseBasicParsing -Uri "https://miktex.org/download/win/miktexsetup-x64.zip" -OutFile $setupArchive
        }
        $actualDigest = (Get-FileHash -LiteralPath $setupArchive -Algorithm SHA256).Hash
        if ($actualDigest -ne $expectedDigest) {
            throw "The downloaded MiKTeX setup archive failed its SHA-256 verification (expected $expectedDigest, got $actualDigest)."
        }
        Expand-Archive -LiteralPath $setupArchive -DestinationPath $downloadDirectory -Force
        $setup = Get-ChildItem -LiteralPath $downloadDirectory -Filter "miktexsetup_standalone.exe" -File -Recurse |
            Select-Object -First 1
        if (-not $setup) {
            throw "The MiKTeX setup archive did not contain miktexsetup_standalone.exe."
        }
        New-Item -ItemType Directory -Path $repository -Force | Out-Null
        Invoke-WithRetry -Description "MiKTeX package download" -Attempts 2 -Action {
            Invoke-CheckedProcess -Executable $setup.FullName `
                -Arguments @(
                    "--quiet",
                    "--local-package-repository=$repository",
                    "--package-set=basic",
                    "download"
                ) `
                -Description "MiKTeX package download" `
                -OutputPath (Join-Path $downloadDirectory "miktex-download.log")
        }

        Invoke-CheckedProcess -Executable $setup.FullName `
            -Arguments @(
                "--quiet",
                "--local-package-repository=$repository",
                "--package-set=basic",
                "--portable=$miktexRoot",
                "--use-registry=no",
                "--modify-path=no",
                "install"
            ) `
            -Description "Portable MiKTeX installation" `
            -OutputPath (Join-Path $downloadDirectory "miktex-install.log")

        $initexmf = Find-TexExecutable "initexmf"
        if ($initexmf) {
            $null = Get-NativeCommandOutput -Executable $initexmf -Arguments @("--set-config-value=[MPM]AutoInstall=1")
        }

        if (-not (Test-TexRuntime)) {
            throw "MiKTeX setup completed, but required TeX executables (xelatex, pdflatex, pdftoppm, initexmf) were not found in $miktexRoot."
        }
        $succeeded = $true
        Write-Status "Installed portable MiKTeX under $miktexRoot."
    }
    catch {
        Write-Status "MiKTeX setup failed. Temporary setup files were retained at $downloadDirectory."
        throw
    }
    finally {
        if ($succeeded) {
            Remove-Item -LiteralPath $downloadDirectory -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

$failures = @()
try {
    if (-not [Environment]::Is64BitOperatingSystem) {
        throw "MarkDoc desktop requires 64-bit Windows."
    }
    Write-Status "InstallRoot=$requestedRoot EffectiveRoot=$effectiveRoot FallbackUsed=$usedFallback"

    try {
        $pandoc = Find-AppTool "pandoc\pandoc.exe"
        if (-not $pandoc) {
            $pandoc = Find-PathTool "pandoc"
        }
        if ($pandoc) {
            $probe = Get-NativeCommandOutput -Executable $pandoc -Arguments @("--version")
            $firstLine = ($probe.Output -split "`r?`n" | Select-Object -First 1).Trim()
            if ($probe.ExitCode -ne 0 -or $firstLine -notmatch '^pandoc ') {
                throw "The detected Pandoc executable failed its version check: $pandoc"
            }
            Write-Status "Using existing $firstLine at $pandoc."
        }
        else {
            Install-Pandoc
        }
    }
    catch {
        Write-Status "Pandoc setup failed: $_"
        $failures += "Pandoc: $_"
    }

    try {
        if (Test-TexRuntime) {
            Write-Status "Using the existing TeX tools found on PATH, in a standard install location, or in MarkDoc's tools directory."
        }
        else {
            Install-PortableMiKTeX
        }
    }
    catch {
        Write-Status "MiKTeX setup failed: $_"
        $failures += "MiKTeX: $_"
    }

    try {
        if (-not (Test-GraphvizRuntime)) {
            Install-Graphviz
        }
        else {
            Write-Status "Using the existing, verified Graphviz executable."
        }
    }
    catch {
        Write-Status "Graphviz setup failed: $_"
        $failures += "Graphviz: $_"
    }

    try {
        if (-not (Test-MermaidRuntime)) {
            Install-MermaidRuntime
        }
        else {
            Write-Status "Using the existing Mermaid, Node.js, and browser runtime."
        }
    }
    catch {
        Write-Status "Mermaid setup failed: $_"
        $failures += "Mermaid: $_"
    }

    if ($failures.Count -gt 0) {
        Write-Status "Dependency setup completed with $($failures.Count) failure(s): $($failures -join ' | ')"
        throw "One or more dependencies failed to install: $($failures -join '; ')"
    }
    Write-Status "All MarkDoc export dependencies are ready."
}
finally {
    if ($transcriptStarted) {
        Stop-Transcript | Out-Null
    }
}
