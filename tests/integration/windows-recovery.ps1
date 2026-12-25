param([string]$Artifact = ($env:IFTP_TEST_CLI ?? (Join-Path $PSScriptRoot '../../dist/Image-Files-to-PDF.cjs')))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/beside-request.ps1')
$Artifact = (Resolve-Path -LiteralPath $Artifact).Path
$work = [IO.Directory]::CreateTempSubdirectory('iftp-recovery-').FullName
$destination = [IO.Directory]::CreateDirectory((Join-Path $work 'destination'))
$name = "iftp-$([guid]::NewGuid().ToString('N'))"
$source = Join-Path $destination.FullName "$name.png"
$settings = Join-Path $work 'settings.json'
$receiptFile = Join-Path $work 'receipt.json'
$beforeAcl = Get-Acl -LiteralPath $destination.FullName
$recovery = $null
$registry = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders', $true)
$key = '{374DE290-123F-4565-9164-39C4925E467B}'
$oldValue = $registry.GetValue($key, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$oldKind = if ($null -ne $oldValue) { $registry.GetValueKind($key) } else { $null }
$env:IFTP_TEST_DOWNLOADS_BASE = $work
$relocated = [IO.Directory]::CreateDirectory((Join-Path $work 'Relocated ā 資料'))

try {
    $registry.SetValue($key, '%IFTP_TEST_DOWNLOADS_BASE%\Relocated ā 資料', [Microsoft.Win32.RegistryValueKind]::ExpandString)
    & vips black $source 64 48
    if ($LASTEXITCODE -ne 0) { throw 'The image fixture could not be created.' }
    $hash = (Get-FileHash -LiteralPath $source).Hash
    Write-BesideRequest $settings @($source)
    $acl = Get-Acl -LiteralPath $destination.FullName
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'CreateFiles', 'None', 'None', 'Deny')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $destination.FullName -AclObject $acl
    $negative = Join-Path $destination.FullName 'claim-negative-control'
    $denied = $false
    try { [IO.File]::WriteAllText($negative, 'This write must be denied.') }
    catch [UnauthorizedAccessException] { $denied = $true }
    if (-not $denied) { throw 'The test directory still allows file creation.' }
    Set-Acl -LiteralPath $destination.FullName -AclObject $beforeAcl

    # Lose permission at the claim, after the real preflight and PDF validation.
    $probe = Join-Path $work 'deny-claim.cjs'
    $env:IFTP_TEST_CLAIM_TARGET = Join-Path $destination.FullName "$name.pdf"
    $env:IFTP_TEST_CLAIM_USER = "*$sid"
    @'
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const link = fs.linkSync;
const requested = process.env.IFTP_TEST_CLAIM_TARGET;
const directory = fs.realpathSync.native(path.dirname(requested));
const target = path.join(directory, path.basename(requested));
fs.linkSync = (from, to) => {
    if (path.normalize(to) === target) {
        execFileSync(path.join(process.env.SystemRoot, "System32/icacls.exe"),
            [directory, "/deny", process.env.IFTP_TEST_CLAIM_USER + ":(WD)"]);
    }
    return link(from, to);
};
'@ | Set-Content -LiteralPath $probe -Encoding utf8
    & node --require $probe $Artifact machine convert --request $settings > $receiptFile
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 1) {
        Get-Content -LiteralPath $receiptFile -Raw -Encoding utf8
        throw "Expected an incomplete run after the denied claim, but the CLI exited $exitCode."
    }
    $receipt = [IO.File]::ReadAllText($receiptFile, [Text.UTF8Encoding]::new($false, $true)) | ConvertFrom-Json
    $document = $receipt.documents[0]
    if ($document.state -ne 'recovered' -or [IO.File]::Exists((Join-Path $destination.FullName "$name.pdf")) -or
        (Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'The source, final name, or recovery record is incorrect.' }

    $recovery = $document.recovery
    $folder = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($recovery))
    if (-not [string]::Equals($folder, $relocated.FullName, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Recovery did not use the relocated Windows known folder.'
    }
    & qpdf --check $recovery
    if ($LASTEXITCODE -ne 0) { throw 'The recovery PDF failed independent validation.' }
    & pdfcpu validate --conf disable --mode=strict $recovery
    if ($LASTEXITCODE -ne 0) { throw 'The recovery PDF failed strict validation.' }
    Write-Output 'A denied NTFS claim preserved the source, and the relocated UTF-8 Downloads path holds a verified PDF.'
}
finally {
    if ($null -eq $oldKind) { $registry.DeleteValue($key, $false) }
    else { $registry.SetValue($key, $oldValue, $oldKind) }
    $registry.Dispose()
    Remove-Item Env:IFTP_TEST_DOWNLOADS_BASE -ErrorAction SilentlyContinue
    Remove-Item Env:IFTP_TEST_CLAIM_TARGET,Env:IFTP_TEST_CLAIM_USER -ErrorAction SilentlyContinue
    Set-Acl -LiteralPath $destination.FullName -AclObject $beforeAcl
    if ($recovery -and [IO.Path]::GetFileName($recovery) -ceq "$name.pdf") {
        [IO.File]::Delete($recovery)
    }
    [IO.Directory]::Delete($work, $true)
}
