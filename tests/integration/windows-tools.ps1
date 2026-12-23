$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'iftp-native-tools'
New-Item -ItemType Directory -Path $root | Out-Null

function Add-Tool([string]$Url, [string]$Sha256, [string]$Name) {
    $archive = Join-Path $root "$Name.zip"
    $target = Join-Path $root $Name
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $archive
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $Sha256) {
        throw "Unexpected SHA256 for $Name."
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $target
    $tools = @(Get-ChildItem -LiteralPath $target -Recurse -Filter "$Name.exe" -File)
    if ($tools.Count -ne 1) { throw "Expected exactly one $Name.exe." }
    $tools[0].Directory.FullName | Out-File -FilePath $env:GITHUB_PATH -Encoding utf8 -Append
}
# Native QA builds per architecture. The independent pdfcpu validator publishes
# x86-64 only and runs under emulation on ARM64.
switch ($env:PROCESSOR_ARCHITECTURE) {
    'ARM64' {
        Add-Tool 'https://github.com/libvips/build-win64-mxe/releases/download/v8.19.0/vips-dev-arm64-all-8.19.0.zip' '276f5ca89395cfd158a1463f2617230b67194b82ef2f800eb5eec97aec7ae791' 'vips'
        Add-Tool 'https://github.com/qpdf/qpdf/releases/download/v12.4.3/qpdf-12.4.3-msvc-arm64.zip' 'b3dbb3a1e478b3cecdb9d0b35fefc5477e06eb3aeeede91443998c6885dc39b6' 'qpdf'
    }
    'AMD64' {
        Add-Tool 'https://github.com/libvips/build-win64-mxe/releases/download/v8.19.0/vips-dev-x64-all-8.19.0.zip' '93ec360ed025340fc50772a1cf708713c2b2f0031f79aaa56887073ec9ca49e9' 'vips'
        Add-Tool 'https://github.com/qpdf/qpdf/releases/download/v12.4.3/qpdf-12.4.3-msvc64.zip' 'ca71e0cf021ba87613d791ac4c5ce735c10b6e21aee3ed1dae40a87f48cb7e30' 'qpdf'
    }
    default { throw "No pinned tools for $env:PROCESSOR_ARCHITECTURE." }
}
Add-Tool 'https://github.com/pdfcpu/pdfcpu/releases/download/v0.16.4/pdfcpu_0.16.4_Windows_x86_64.zip' 'faf6c51d6f54d96a8c1ad5beee02143460b8ae97bd9630cbab1a253adaa43558' 'pdfcpu'
