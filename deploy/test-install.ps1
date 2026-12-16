# Offline checks for the PowerShell launcher. The Bash installer is exercised
# separately by deploy/test-install.sh.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $root 'install.ps1'
$installerText = [IO.File]::ReadAllText($entry)
$fixture = @{
    Kernel = '6.6.87.2-microsoft-standard-WSL2'
    ExitCode = 0
    Calls = 0
    DistroList = "U$([char]0)buntu" + [Environment]::NewLine + 'My Linux'
}

function Assert-MochiCheck($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-MochiFailure([scriptblock] $Command, $Pattern) {
    try { & $Command } catch {
        if ($_.Exception.Message -notmatch $Pattern) { throw }
        return
    }
    throw "Expected failure matching $Pattern"
}

function wsl.exe {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq '--list') { return $fixture.DistroList }
    if ($args -contains 'uname') { return $fixture.Kernel }
    $fixture.Calls++
    $fixture.Arguments = $args
    $fixture.Forward = $env:WSLENV
    $directory = $args[[array]::IndexOf($args, '--cd') + 1]
    $file = $args[[array]::IndexOf($args, 'bash') + 1]
    $source = [IO.File]::ReadAllText((Join-Path $directory $file))
    Assert-MochiCheck ($source -eq [IO.File]::ReadAllText((Join-Path $root 'install.sh'))) 'Wrong script sent to WSL'
    $global:LASTEXITCODE = $fixture.ExitCode
}

function Invoke-WebRequest {
    param($Uri, $OutFile, [switch] $UseBasicParsing)
    Assert-MochiCheck ($Uri -eq 'https://git.yuk1n0w.dev/yuk1n0w/Mochi/raw/branch/main/install.sh') 'Unexpected URL'
    $fixture.Download = $OutFile
    if ($fixture.Truncate) { [IO.File]::WriteAllText($OutFile, '<html>Unavailable</html>') }
    elseif ($fixture.Crlf) {
        $crlf = ([IO.File]::ReadAllText((Join-Path $root 'install.sh'))).Replace("`n", "`r`n")
        [IO.File]::WriteAllText($OutFile, $crlf, (New-Object System.Text.UTF8Encoding($false)))
    }
    else { [IO.File]::Copy((Join-Path $root 'install.sh'), $OutFile, $true) }
}

$prior = @{}
foreach ($name in 'WSLENV','OPENAI_API_KEY','TELEGRAM_BOT_TOKEN','MOCHI_REPO') {
    $prior[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    $env:WSLENV = 'EXISTING/u:OPENAI_API_KEY/u'
    $env:OPENAI_API_KEY = 'private-fixture'
    $env:TELEGRAM_BOT_TOKEN = 'fixture-telegram'
    $env:MOCHI_REPO = 'https://example.invalid/Mochi.git'
    & $entry -Distribution 'My Linux' -Dir '/home/me/test path' -Telegram -NonInteractive -NoStart
    $line = $fixture.Arguments -join '|'
    Assert-MochiCheck ($line -like '--distribution|My Linux|--cd|*|--exec|bash|./install.sh|--dir|/home/me/test path|--telegram|--non-interactive|--no-start') 'Argument boundaries changed'
    Assert-MochiCheck ($line -notmatch 'fixture') 'Credential on command line'
    Assert-MochiCheck ($fixture.Forward -eq 'EXISTING/u:OPENAI_API_KEY/u:MOCHI_REPO/u:TELEGRAM_BOT_TOKEN/u') 'Incorrect WSL environment'
    Assert-MochiCheck ($env:WSLENV -eq 'EXISTING/u:OPENAI_API_KEY/u') 'WSLENV leaked'
    Assert-MochiCheck (-not $fixture.Download) 'Local checkout caused a download'

    # Simulate the downloaded PowerShell one-liner in a fresh scope.
    $env:MOCHI_REPO = 'E:\My projects\Mochi'
    & { $installerText | Invoke-Expression }
    Assert-MochiCheck ($fixture.Calls -eq 2 -and $fixture.Download) 'One-liner did not launch'
    Assert-MochiCheck (-not (Test-Path -LiteralPath $fixture.Download)) 'Download left behind'
    Assert-MochiCheck ($fixture.Forward -notmatch 'TELEGRAM') 'Unrequested forwarding'
    Assert-MochiCheck ($fixture.Forward -match 'MOCHI_REPO/up') 'Local checkout path not translated'
    $fixture.ExitCode = 7
    Assert-MochiFailure { & ([scriptblock]::Create($installerText)) -NonInteractive } 'exit 7'
    Assert-MochiCheck (-not (Test-Path -LiteralPath $fixture.Download)) 'Failed download left behind'
    Assert-MochiCheck ($env:WSLENV -eq 'EXISTING/u:OPENAI_API_KEY/u') 'Failure changed WSLENV'
    $fixture.Truncate = $true
    Assert-MochiFailure { & ([scriptblock]::Create($installerText)) } 'complete Mochi'
    $fixture.Truncate = $false
    $fixture.ExitCode = 0
    # Verify CRLF line endings in downloaded install.sh are normalized to LF before WSL bash runs.
    $fixture.Crlf = $true
    & ([scriptblock]::Create($installerText)) -NoStart
    Assert-MochiCheck (-not (Test-Path -LiteralPath $fixture.Download)) 'CRLF temp file left behind'
    $fixture.Crlf = $false
    Assert-MochiFailure { & $entry -Distribution Missing } 'Unknown WSL'
    Assert-MochiFailure { & $entry -Dir 'C:\Mochi' } 'absolute Linux'
    Assert-MochiFailure { & $entry -Dir '/mnt/c/Mochi' } 'absolute Linux'
    $fixture.Kernel = '4.4.0-Microsoft'
    Assert-MochiFailure { & $entry -Distribution Ubuntu } 'Select a WSL2'
    $fixture.DistroList = ''
    Assert-MochiFailure { & $entry } 'Install WSL2'
    Assert-MochiCheck ($fixture.Calls -eq 4) 'Invalid input launched the installer'
    Write-Output 'Windows launcher checks passed.'
} finally {
    foreach ($name in $prior.Keys) {
        [Environment]::SetEnvironmentVariable($name, $prior[$name], 'Process')
    }
}
