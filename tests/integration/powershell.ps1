param([string]$Artifact = ($env:IFTP_TEST_CLI ?? (Join-Path $PSScriptRoot '../../dist/Image-Files-to-PDF.cjs')))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/beside-request.ps1')
$Artifact = (Resolve-Path -LiteralPath $Artifact).Path
$work = [IO.Directory]::CreateTempSubdirectory('iftp-powershell-')
Push-Location -LiteralPath $work.FullName
try {
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $name = "-photo $([char]0xe9).png"
    $settings = "settings $([char]0x101).json"
    Write-BesideRequest (Join-Path $work.FullName $settings) @($name)
    & vips black (Join-Path $work.FullName $name) 64 48
    if ($LASTEXITCODE -ne 0) { throw 'The native image fixture failed.' }
    $before = (Get-FileHash -LiteralPath $name).Hash
    & node $Artifact machine convert --request $settings > receipt.json 2> convert.stderr
    if ($LASTEXITCODE -ne 0) { throw "Unexpected conversion exit: $LASTEXITCODE" }
    $text = $utf8.GetString([IO.File]::ReadAllBytes((Join-Path $work.FullName 'receipt.json')))
    if (-not $text.EndsWith("`n") -or $text.Split("`n").Length -ne 2) { throw 'Expected one UTF-8 receipt line.' }
    $receipt = $text | ConvertFrom-Json
    $doc = $receipt.documents[0]
    if ($receipt.state -ne 'complete' -or [IO.Path]::GetFileName($doc.sources[0]) -cne $name -or
        -not [IO.File]::Exists($doc.output) -or $before -ne (Get-FileHash -LiteralPath $name).Hash) {
        throw 'PowerShell changed an operand, a receipt path, or the source.'
    }
    & node $Artifact machine convert --request $settings unexpected > bad.json 2> bad.stderr
    if ($LASTEXITCODE -ne 2) { throw 'PowerShell did not preserve the usage exit status.' }
    if ((Get-Content -LiteralPath 'bad.json' -Raw -Encoding utf8 | ConvertFrom-Json).state -ne 'invalid-request') { throw 'Invalid receipt was lost.' }
    $global:LASTEXITCODE = 0
    Write-Output "PowerShell $($PSVersionTable.PSVersion): machine request, dash-leading Unicode source, UTF-8 redirection and exit status passed."
}
catch {
    foreach ($log in @('receipt.json', 'convert.stderr', 'bad.json', 'bad.stderr')) {
        if (Test-Path -LiteralPath $log -PathType Leaf) {
            Write-Output "PowerShell fixture output ($log)"
            Get-Content -LiteralPath $log -Encoding utf8 -ErrorAction Continue | ForEach-Object { Write-Output "  $_" }
        }
    }
    throw
}
finally {
    Pop-Location
    $work.Delete($true)
}
