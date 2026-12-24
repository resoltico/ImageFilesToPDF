param([Parameter(Mandatory)][string]$Tarball)
# The npm route on Windows: install the packed tarball globally into a private
# prefix, run npm's launchers, and uninstall. Records how Windows PowerShell
# execution policies treat npm's .ps1 launcher instead of assuming it.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/beside-request.ps1')
$Tarball = (Resolve-Path -LiteralPath $Tarball).Path
if ($Tarball -notmatch 'image-files-to-pdf-(?<version>\d+\.\d+\.\d+(?:-[\w.]+)?)\.tgz$') { throw 'Pass the packed npm tarball.' }
$version = $Matches.version
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$work = [IO.Directory]::CreateTempSubdirectory('iftp-npm-route-').FullName
$prefix = Join-Path $work 'prefix'
$env:npm_config_audit = 'false'
$env:npm_config_fund = 'false'
$env:npm_config_update_notifier = 'false'
try {
    & npm install --global --prefix $prefix $Tarball
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
    $cmd = Join-Path $prefix 'image-files-to-pdf.cmd'
    $ps1 = Join-Path $prefix 'image-files-to-pdf.ps1'
    foreach ($shim in $cmd, $ps1) { if (-not [IO.File]::Exists($shim)) { throw "npm did not create $shim." } }
    $archive = Join-Path $work 'package.tgz'
    [IO.File]::Copy($Tarball, $archive)
    Push-Location -LiteralPath $work
    try {
        & tar.exe -xf 'package.tgz' 'package/Image-Files-to-PDF.cjs'
        if ($LASTEXITCODE -ne 0) { throw 'Could not extract the packaged CLI for byte verification.' }
    } finally { Pop-Location }
    $archived = Join-Path $work 'package/Image-Files-to-PDF.cjs'
    $installed = Join-Path $prefix 'node_modules/image-files-to-pdf/Image-Files-to-PDF.cjs'
    if ((Get-FileHash -LiteralPath $archived).Hash -ne (Get-FileHash -LiteralPath $installed).Hash) {
        throw 'The installed CLI bytes differ from the tested archive.'
    }

    $reported = (& $cmd --version | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $reported -ne "Image Files to PDF $version") { throw "The .cmd launcher reported '$reported'." }
    $help = & $cmd -h | Out-String
    if ($help -notmatch '(?m)^  image-files-to-pdf <convert\|plan> <destination>') { throw 'Help does not name the npm command.' }

    $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    foreach ($policy in 'Restricted', 'RemoteSigned', 'Bypass') {
        $output = & $windowsPowerShell -NoProfile -ExecutionPolicy $policy -Command "& '$ps1' --version" 2>&1 | Out-String
        $outcome = if ($LASTEXITCODE -eq 0 -and $output.Trim() -eq "Image Files to PDF $version") { 'runs' } else { "refused: $($output.Trim().Split([Environment]::NewLine)[0])" }
        Write-Output "Windows PowerShell 5.1, execution policy ${policy}: the .ps1 launcher $outcome"
        if ($policy -ne 'Restricted' -and $outcome -ne 'runs') { throw "The .ps1 launcher failed under $policy." }
    }

    $photo = Join-Path $work 'photo.png'
    & vips black $photo 64 48 --bands 3
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the fixture.' }
    [IO.File]::Copy($photo, (Join-Path $work '-dash.png'))
    Push-Location -LiteralPath $work
    try {
        $dash = & $cmd plan --output dash.pdf ./-dash.png | Out-String
        if ($LASTEXITCODE -ne 0 -or $dash -notmatch '-dash\.png') { throw 'Relative dash path through npm .cmd failed.' }
        $dash = & $windowsPowerShell -NoProfile -ExecutionPolicy Bypass -File $ps1 plan --output dash.pdf ./-dash.png | Out-String
        if ($LASTEXITCODE -ne 0 -or $dash -notmatch '-dash\.png') { throw 'Relative dash path through npm .ps1 failed.' }
    } finally { Pop-Location }
    foreach ($expected in ([ordered]@{ request = 3; result = 4 }).GetEnumerator()) {
        $schema = (& $cmd machine schema $expected.Key) | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $schema.title -ne "Image Files to PDF $($expected.Key) v$($expected.Value)") {
            throw "Missing installed $($expected.Key) schema v$($expected.Value)."
        }
    }
    $settings = Join-Path $work 'settings.json'
    Write-BesideRequest $settings @($photo) 'separate'
    $receiptFile = Join-Path $work 'receipt.json'
    $nodeDirectory = Split-Path -Parent (& node --print process.execPath)
    $vipsDirectory = Split-Path -Parent (Get-Command vips.exe).Source
    $savedPath = $env:PATH
    try {
        $env:PATH = "$nodeDirectory;$vipsDirectory;$env:SystemRoot\System32"
        if (Get-Command pdfcpu.exe -ErrorAction SilentlyContinue) { throw 'The isolated runtime PATH contains pdfcpu.' }
        & $cmd machine convert --request $settings > $receiptFile
        if ($LASTEXITCODE -ne 0) { throw "Conversion through the .cmd launcher exited $LASTEXITCODE." }
    } finally { $env:PATH = $savedPath }
    $receipt = $utf8.GetString([IO.File]::ReadAllBytes($receiptFile)) | ConvertFrom-Json
    if ($receipt.state -ne 'complete' -or -not [IO.File]::Exists($receipt.documents[0].output)) { throw 'The conversion receipt is not complete.' }
    if ($receipt.schemaVersion -ne 4 -or $receipt.toolVersion -ne $version -or $receipt.destination.mode -ne 'separate') {
        throw 'The packaged conversion has inconsistent provenance.'
    }
    & pdfcpu validate --conf disable --mode=strict $receipt.documents[0].output
    if ($LASTEXITCODE -ne 0) { throw 'The PDF failed strict validation.' }
    & qpdf --check $receipt.documents[0].output
    if ($LASTEXITCODE -ne 0) { throw 'The PDF failed the qpdf structure check.' }

    $packedSettings = Join-Path $prefix 'node_modules/image-files-to-pdf/docs/examples/custom-paper.settings.json'
    $customPdf = Join-Path $work 'custom.pdf'
    & $cmd convert --settings $packedSettings --physical-ppi 600 --output $customPdf $photo
    if ($LASTEXITCODE -ne 0) { throw 'Conversion with the packaged standalone settings failed.' }
    & qpdf --check $customPdf
    if ($LASTEXITCODE -ne 0) { throw 'The custom PDF failed the qpdf structure check.' }
    $custom = (& qpdf --json $customPdf) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $custom.pages.Count -ne 1) { throw 'Expected one custom PDF page.' }
    $drawing = $custom.pages[0].contents[0].Split(' ')[0]
    $operators = (& qpdf "--show-object=$drawing" --filtered-stream-data $customPdf) | Out-String
    if ($LASTEXITCODE -ne 0 -or $operators -notmatch '0 0 283\.4645669291 425\.1968503937 re f' -or
        $operators -notmatch '7\.68 0 0 5\.76 .* cm') { throw 'The custom paper or explicit density did not reach the PDF.' }
    $diagnostic = (& $cmd doctor --json --plan --settings $packedSettings --destination $work) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $diagnostic.healthy -or ($diagnostic.checks.id -join ',') -ne 'node,settings,destination,probe-scratch,vipsheader') {
        throw 'Expected the installed doctor to qualify planning with the packaged settings.'
    }

    # Only Node's directory and the system directory stay on PATH.
    try {
        $env:PATH = "$nodeDirectory;$env:SystemRoot\System32"
        $refusalFile = Join-Path $work 'refusal.json'
        & $cmd machine convert --request $settings > $refusalFile
        $status = $LASTEXITCODE
    } finally { $env:PATH = $savedPath }
    if ($status -ne 3) { throw "Missing tools exited $status, not 3." }
    $refusal = $utf8.GetString([IO.File]::ReadAllBytes($refusalFile)) | ConvertFrom-Json
    if ($refusal.schemaVersion -ne 4 -or $refusal.toolVersion -ne $version -or $null -ne $refusal.settings) {
        throw 'The packaged setup refusal has inconsistent provenance.'
    }
    $codes = @($refusal.issues | ForEach-Object { $_.code }) -join ','
    if ($codes -ne 'tool-missing,tool-missing,install-hint') { throw "Unexpected setup issues: $codes" }

    & npm uninstall --global --prefix $prefix image-files-to-pdf
    if ($LASTEXITCODE -ne 0) { throw 'npm uninstall failed.' }
    foreach ($shim in $cmd, $ps1) { if ([IO.File]::Exists($shim)) { throw "Uninstall left $shim." } }
    Write-Output "npm route passed on Windows $env:PROCESSOR_ARCHITECTURE`: install, launchers, conversion, missing tools and uninstall for $version."
}
finally {
    [IO.Directory]::Delete($work, $true)
}
