# Windows PowerShell 5.1 and PowerShell 7. Keep this file ASCII for Windows PowerShell.
param(
    [string] $Distribution,
    [string] $Dir,
    [switch] $Telegram,
    [switch] $NonInteractive,
    [switch] $NoStart,
    [switch] $Help
)

& {
    $ErrorActionPreference = 'Stop'
    if ($Help) {
        Write-Output @'
Install Mochi in WSL2 from Windows PowerShell or PowerShell 7.
  .\install.ps1 [-Distribution Ubuntu] [-Dir /home/me/Mochi] [-Telegram]
                [-NonInteractive] [-NoStart]
The default is ~/Mochi in your default WSL distribution. Docker Desktop
must have Linux containers and WSL integration enabled unless using -NoStart.
'@
        return
    }

    $setup = 'Install WSL2 with wsl.exe --install, restart if prompted, then open your Linux distribution to finish setup.'
    if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { throw $setup }
    if ($Dir -and ($Dir -notmatch '^/(?!/)' -or $Dir -match '^/mnt/[a-z](/|$)|["\\\x00-\x1f]')) {
        throw 'Use an absolute Linux path for -Dir, such as /home/me/Mochi. Omit it to use ~/Mochi.'
    }

    # WSL prints UTF-16 output on some Windows versions.
    $names = (wsl.exe --list --quiet | Out-String).Replace([string][char]0, '').Trim() -split '[\r\n]+'
    if ($LASTEXITCODE -ne 0 -or -not $names[0]) { throw $setup }
    $wslArgs = @()
    if ($Distribution) {
        if ($Distribution -notin $names) { throw "Unknown WSL distribution. Available: $($names -join ', ')" }
        $wslArgs += @('--distribution', $Distribution)
    }
    # Check the actual target, including when the user relies on WSL's default.
    $kernel = wsl.exe @wslArgs --cd '~' --exec uname -r
    if ($LASTEXITCODE -ne 0 -or "$kernel" -notmatch 'WSL2|microsoft-standard') {
        throw 'Select a WSL2 Linux distribution with -Distribution. Check versions with wsl.exe --list --verbose.'
    }

    $options = @()
    if ($Dir) { $options += @('--dir', $Dir) }
    if ($Telegram) { $options += '--telegram' }
    if ($NonInteractive) { $options += '--non-interactive' }
    if ($NoStart) { $options += '--no-start' }

    $oldWslEnv = $env:WSLENV
    $download = $null
    try {
        # A checked-out copy uses its sibling installer. The one-liner downloads
        # the complete script before execution and leaves stdin free for prompts.
        if ($PSCommandPath -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'install.sh') -PathType Leaf)) {
            $installer = Get-Item -LiteralPath (Join-Path $PSScriptRoot 'install.sh')
        } else {
            if (([Net.ServicePointManager]::SecurityProtocol -band [Net.SecurityProtocolType]::Tls12) -eq 0) {
                [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            }
            $download = [IO.Path]::GetTempFileName()
            $url = 'https://git.yuk1n0w.dev/yuk1n0w/Mochi/raw/branch/main/install.sh'
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $download
            $installer = Get-Item -LiteralPath $download
        }
        $source = [IO.File]::ReadAllText($installer.FullName)
        if (-not $source.StartsWith('#!/usr/bin/env bash') -or -not $source.TrimEnd().EndsWith('main "$@"')) {
            throw 'Expected the complete Mochi install.sh. Check the repository URL and access.'
        }
        if ($source.Contains("`r")) {
            $lf = $source.Replace("`r`n", "`n").Replace("`r", "`n")
            if (-not $download) { $download = [IO.Path]::GetTempFileName() }
            [IO.File]::WriteAllText($download, $lf, (New-Object System.Text.UTF8Encoding($false)))
            $installer = Get-Item -LiteralPath $download
        }

        # Transfer only explicitly requested automation inputs, never keys on argv.
        $forward = @('MOCHI_REPO')
        if ($NonInteractive) {
            $forward += @('OPENAI_BASE_URL', 'OPENAI_API_STYLE', 'OPENAI_MODEL', 'OPENAI_API_KEY',
                          'EMBEDDING_BASE_URL', 'EMBEDDING_MODEL', 'EMBEDDING_DIMENSIONS',
                          'EMBEDDING_API_KEY', 'DEBUG_WEBCHAT_OWNER_ID')
            if ($Telegram) { $forward += 'TELEGRAM_BOT_TOKEN' }
        }
        $entries = @($oldWslEnv -split ':' | Where-Object { $_ })
        foreach ($key in $forward) {
            if ([Environment]::GetEnvironmentVariable($key) -and -not ($entries -match "^$key(/|$)")) {
                if ($key -eq 'MOCHI_REPO' -and $env:MOCHI_REPO -match '^[a-z]:[\\/]') {
                    # Ask WSL to translate a local Windows Git checkout to its Linux path.
                    $entries += 'MOCHI_REPO/up'
                } else {
                    $entries += "$key/u"
                }
            }
        }
        if ($entries.Count) { $env:WSLENV = $entries -join ':' }

        # Pass arguments separately. No shell interpolation of paths or credentials.
        wsl.exe @wslArgs --cd $installer.DirectoryName --exec bash "./$($installer.Name)" @options
        if ($LASTEXITCODE -ne 0) {
            throw "Mochi installation failed in WSL (exit $LASTEXITCODE). See the output above."
        }
    } finally {
        $env:WSLENV = $oldWslEnv
        if ($download) { Remove-Item -LiteralPath $download -Force }
    }
}
