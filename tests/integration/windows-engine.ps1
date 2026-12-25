$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/beside-request.ps1')
$PSNativeCommandUseErrorActionPreference = $false
function Test-OversizedDirectory($engine, $workspace, $image, $requestFile) {
    $namespace = '\\?\'
    $helper = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $helperVersion = (& $helper -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()')
    if ($LASTEXITCODE -ne 0 -or $helperVersion -notmatch '^5\.1\.') { throw 'Expected the Windows PowerShell 5.1 helper.' }
    $root = Join-Path $workspace 'scope'
    $large = Join-Path $root 'a-big'
    $sibling = Join-Path $root 'z-sibling'
    [IO.Directory]::CreateDirectory($large) | Out-Null
    [IO.Directory]::CreateDirectory($sibling) | Out-Null
    $padding = [string]::new([char]0x4E00, 158)
    $count = 19000
    if ([Text.Encoding]::UTF8.GetByteCount($padding) * $count -le 8MB) { throw 'Fixture cannot exceed the native frame.' }
    foreach ($index in 1..$count) {
        $entry = Join-Path $large ("{0:D5}{1}.txt" -f $index,$padding)
        [IO.File]::WriteAllBytes(($namespace + [IO.Path]::GetFullPath($entry)), [byte[]]::new(0))
    }
    $omitted = Join-Path $large 'omitted.png'
    $rootImage = Join-Path $root 'root.png'
    $siblingImage = Join-Path $sibling 'sibling.png'
    $independentImage = Join-Path $workspace 'independent.png'
    foreach ($target in @($omitted, $rootImage, $siblingImage, $independentImage)) { [IO.File]::Copy($image, $target) }
    # Images admitted by a folder selection are saved at the selected root.
    $expectedOutputs = @{
        $rootImage = (Join-Path $root 'root.pdf')
        $siblingImage = (Join-Path $root 'sibling.pdf')
        $independentImage = (Join-Path $workspace 'independent.pdf')
    }
    $nativeLarge = $namespace + [IO.Path]::GetFullPath($large)
    if (-not [IO.Directory]::Exists($large) -or -not [IO.File]::Exists($omitted) -or
        @([IO.Directory]::EnumerateFileSystemEntries($nativeLarge)).Count -ne ($count + 1)) {
        throw 'Oversized fixture entries were not created in the intended directory.'
    }
    Write-BesideRequest $requestFile @($root, $independentImage) 'separate'
    $strict = (& node $engine machine convert --request $requestFile) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 1 -or $strict.state -ne 'incomplete' -or @($strict.documents).Count -ne 0 -or
        @($strict.rejected).Count -ne 1 -or $strict.rejected[0].path -cne $large -or $strict.rejected[0].code -ne 'folder-too-large') {
        throw 'Strict conversion did not report only the oversized branch and refuse publication.'
    }
    if (@([IO.Directory]::EnumerateFiles(($namespace + [IO.Path]::GetFullPath($root)), '*.pdf', [IO.SearchOption]::AllDirectories)).Count -ne 0 -or
        [IO.File]::Exists($expectedOutputs[$independentImage])) { throw 'Strict conversion wrote an output.' }
    Write-Output "Strict conversion refused the oversized branch with no PDF published."
    $request = Get-Content -LiteralPath $requestFile -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
    $request['allowPartial'] = $true
    [IO.File]::WriteAllText($requestFile, (ConvertTo-Json -InputObject $request -Depth 4), [Text.UTF8Encoding]::new($false))
    $partial = (& node $engine machine convert --request $requestFile) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 1 -or $partial.state -ne 'incomplete' -or @($partial.documents).Count -ne 3 -or
        @($partial.rejected).Count -ne 1 -or $partial.rejected[0].path -cne $large -or $partial.rejected[0].code -ne 'folder-too-large') {
        Write-Output (ConvertTo-Json -InputObject $partial -Depth 8 -Compress)
        throw 'Partial conversion did not retain the oversized branch refusal and all unaffected sources.'
    }
    foreach ($target in @($rootImage, $siblingImage, $independentImage)) {
        $saved = @($partial.documents | Where-Object {
            $_.state -eq 'saved' -and $_.sources.Count -eq 1 -and $_.sources[0] -ceq $target
        })
        $expected = $expectedOutputs[$target]
        if ($saved.Count -ne 1 -or $saved[0].output -cne $expected -or -not [IO.File]::Exists($expected)) {
            Write-Output (ConvertTo-Json -InputObject $partial -Depth 8 -Compress)
            throw "Missing unaffected PDF for $target."
        }
    }
    if (@([IO.Directory]::EnumerateFiles($nativeLarge, '*.pdf')).Count -ne 0) { throw 'The scan admitted part of the oversized folder.' }
    Write-Output "Partial conversion saved the parent, sibling, and independent images, with no PDF in the oversized directory."
    [IO.Directory]::Delete(($namespace + [IO.Path]::GetFullPath($root)), $true)
    if ([IO.Directory]::Exists($root)) { throw 'Oversized fixture cleanup did not remove the directory.' }
    Write-Output "Oversized Windows directory fixture cleanup completed."
}

$work = [IO.Directory]::CreateTempSubdirectory('iftp-probe-').FullName
$previousLocalAppData = $env:LOCALAPPDATA
try {
    # Compare exact receipt paths with the on-disk spelling of the fixture root.
    $canonicalWork = & node --print "require('node:fs').realpathSync.native(process.argv[1])" $work
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the fixture directory.' }
    $work = $canonicalWork
    $env:LOCALAPPDATA = Join-Path $work 'state'
    [IO.Directory]::CreateDirectory($env:LOCALAPPDATA) | Out-Null
    $tool = (Resolve-Path ($env:IFTP_TEST_CLI ?? (Join-Path $PSScriptRoot '../../dist/Image-Files-to-PDF.cjs'))).Path
    $fixture = Join-Path $work 'fixture.png'
    & vips black $fixture 64 48 --bands 3
    if ($LASTEXITCODE -ne 0) { throw 'Fixture generation failed.' }
    $album = Join-Path $work 'album'
    [IO.Directory]::CreateDirectory($album) | Out-Null
    foreach ($index in 1..20) { [IO.File]::Copy($fixture, (Join-Path $album "$index.png")) }
    $hidden = Join-Path $album "hidden.png"
    [IO.File]::Copy($fixture, $hidden)
    [IO.File]::SetAttributes($hidden, [IO.FileAttributes]::Hidden)
    $hiddenFolder = Join-Path $album 'hidden-folder'
    [IO.Directory]::CreateDirectory($hiddenFolder) | Out-Null
    $inside = Join-Path $hiddenFolder 'inside.png'
    [IO.File]::Copy($fixture, $inside)
    [IO.File]::SetAttributes($hiddenFolder, [IO.FileAttributes]::Hidden)
    $settings = Join-Path $work 'settings.json'
    Write-BesideRequest $settings @($album) 'separate'
    $receipt = Join-Path $work 'receipt.json'
    $stderr = Join-Path $work 'stderr.txt'
    $probe = Join-Path $work 'count-helpers.cjs'
    $countFile = Join-Path $work 'helper-count'
    @'
const children = require("node:child_process");
const { writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const spawn = children.spawn;
let helpers = 0;
children.spawn = function (file, ...args) {
    const child = spawn.call(this, file, ...args);
    if (child.pid && basename(file).toLowerCase() === "powershell.exe") { helpers++; }
    return child;
};
process.on("exit", () => writeFileSync(join(__dirname, "helper-count"), String(helpers)));
'@ | Set-Content -LiteralPath $probe -Encoding utf8
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $args = ('--require "{0}" "{1}" machine convert --request "{2}"' -f $probe,$tool,$settings)
    $node = Start-Process -FilePath 'node' -ArgumentList $args -PassThru -NoNewWindow -RedirectStandardOutput $receipt -RedirectStandardError $stderr
    if (-not $node.WaitForExit(90000)) { $node.Kill(); throw 'Engine timed out.' }
    $timer.Stop()
    if ($node.ExitCode -ne 0) {
        Get-Content -LiteralPath $stderr
        Get-Content -LiteralPath $receipt
        throw "20-image run failed: $($node.ExitCode)"
    }
    $helpers = [int][IO.File]::ReadAllText($countFile)
    $result = Get-Content -LiteralPath $receipt -Raw -Encoding utf8 | ConvertFrom-Json
    $version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../package.json') -Raw -Encoding utf8 | ConvertFrom-Json).version
    Write-Host "20 images: $($result.documents.Count) documents, $helpers PowerShell processes, $([math]::Round($timer.Elapsed.TotalSeconds,2)) seconds"
    if ($result.state -ne 'complete' -or $result.documents.Count -ne 20 -or $helpers -ne 1) { throw 'Native process-budget contract failed.' }
    if ($result.schemaVersion -ne 4 -or $result.toolVersion -ne $version -or $result.destination.mode -ne 'separate') { throw 'Missing machine provenance.' }
    $hiddenSkips = @($result.skipped | Where-Object { $_.code -eq 'hidden' })
    if ($result.skipped.Count -ne 2 -or $hiddenSkips[0].path -cne $hiddenFolder -or $hiddenSkips[1].path -cne $hidden) { throw 'Missing native Hidden evidence.' }
    if (Test-Path -LiteralPath (Join-Path $hiddenFolder 'inside.pdf')) { throw 'The scan entered a hidden folder.' }
    Write-BesideRequest $settings @($hidden, $hiddenFolder) 'separate'
    $explicit = (& node $tool machine plan --request $settings) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $explicit.plan.documents.Count -ne 2 -or $explicit.skipped.Count -ne 0) { throw 'Explicit hidden selection was refused.' }
    if ($inside -cnotin @($explicit.plan.documents.sources) -or $hidden -cnotin @($explicit.plan.documents.sources)) { throw 'Explicit hidden paths lost their provenance.' }
    $longDir = Join-Path (Join-Path $work ('a' * 130)) ('b' * 130)
    [IO.Directory]::CreateDirectory($longDir) | Out-Null
    $source = Join-Path $longDir 'photo.png'
    [IO.File]::Copy($fixture, ('\\?\' + $source))
    Write-BesideRequest $settings @($source) 'separate'
    $json = & node $tool machine convert --request $settings
    if ($LASTEXITCODE -ne 0) { throw "Long-path engine failed: $json" }
    $result = $json | ConvertFrom-Json
    if ($result.state -ne 'complete' -or $result.documents[0].state -ne 'saved') { throw 'Expected one saved long-path PDF.' }
    $pdf = '\\?\' + $result.documents[0].output
    & pdfcpu validate --conf disable --mode=strict $pdf
    if ($LASTEXITCODE -ne 0) { throw 'Long-path PDF failed strict validation.' }
    Write-Host ("Converted and validated an image at a " + $source.Length + "-character path.")
    Test-OversizedDirectory $tool $work $fixture $settings
    # The partial-conversion assertion deliberately expects exit 1.
    $global:LASTEXITCODE = 0
} finally {
    $env:LOCALAPPDATA = $previousLocalAppData
    Remove-Item -LiteralPath ('\\?\' + $work) -Recurse -Force -ErrorAction SilentlyContinue
}
