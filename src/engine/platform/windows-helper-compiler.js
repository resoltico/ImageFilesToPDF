"use strict";

const WINDOWS_HELPER_COMPILATION = String.raw`function Write-CompilerFile($file, [byte[]]$bytes) {
    $stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $stream.Write($bytes, 0, $bytes.Length) }
    finally { $stream.Dispose() }
}

# Windows PowerShell 5.1 Add-Type can misread compiler paths from its CodeDOM
# response file. See https://github.com/trycua/cua/issues/2106 for a related failure.
# Use Add-Type again only if the native Unicode TEMP regression passes with it.
$compiler = [IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(), 'csc.exe')
# Leave room for both filenames within the .NET Framework compiler's path budget.
$compileParent = [IO.Path]::GetTempPath()
$compileDirectory = [IO.Path]::Combine($compileParent, [IO.Path]::GetRandomFileName())
$pendingDirectory = [IO.Path]::Combine($compileParent, [IO.Path]::GetRandomFileName())
$compileSecurity = New-PrivateDirectorySecurity
$compileOwner = $compileSecurity.GetOwner([Security.Principal.SecurityIdentifier])
if ([IO.Directory]::Exists($pendingDirectory) -or [IO.File]::Exists($pendingDirectory)) {
    throw 'The compiler scratch path already exists.'
}
try {
    [void][IO.Directory]::CreateDirectory($pendingDirectory, $compileSecurity)
} catch {
    $fault = $_.Exception.GetBaseException()
    $json = ConvertTo-Json -InputObject @{
        ok = $false; code = $fault.HResult; diagnostic = $fault.Message; scratchParent = $compileParent
    } -Compress
    while ($null -ne $reader.ReadLine()) { $writer.WriteLine($json) }
    return
}
Assert-PrivateDirectory $pendingDirectory $compileOwner
try {
    # A same-volume directory move reserves the working name without reusing an existing entry.
    [IO.Directory]::Move($pendingDirectory, $compileDirectory)
} catch {
    [IO.Directory]::Delete($pendingDirectory)
    throw
}
Assert-PrivateDirectory $compileDirectory $compileOwner
$sourceFile = [IO.Path]::Combine($compileDirectory, 'h.cs')
$assemblyFile = [IO.Path]::Combine($compileDirectory, 'h.dll')
$resourceFile = [IO.Path]::Combine($compileDirectory, 'h.res')
try {
    Write-CompilerFile $sourceFile ([Text.Encoding]::UTF8.GetBytes($nativeSource))
    # The helper is loaded in memory and needs no Win32 resources. Supply the
    # empty .res header so csc does not generate a long temporary resource name.
    # https://learn.microsoft.com/dotnet/csharp/language-reference/compiler-messages/cs1567
    # The 32-byte header has zero data and uses ordinal zero for type and name.
    $resource = [byte[]]::new(32)
    $resource[4] = 32
    $resource[8] = $resource[9] = $resource[12] = $resource[13] = 255
    Write-CompilerFile $resourceFile $resource
    # In a pipe-backed Windows PowerShell session, native invocation can return
    # without a compiler exit status. Wait on the compiler process directly.
    $start = [Diagnostics.ProcessStartInfo]::new($compiler)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.Arguments = '/nologo /target:library "/out:' + $assemblyFile + '" "/win32res:' + $resourceFile + '" "' + $sourceFile + '"'
    $compilerProcess = [Diagnostics.Process]::Start($start)
    try {
        $compilerProcess.StandardInput.Close()
        $compilerOutput = $compilerProcess.StandardOutput.ReadToEndAsync()
        $compilerError = $compilerProcess.StandardError.ReadToEndAsync()
        $compilerProcess.WaitForExit()
        $compilerExit = $compilerProcess.ExitCode
        if ($compilerExit -ne 0) {
            throw ('The Windows helper compiler failed (compiler exit status: ' + $compilerExit + '). ' +
                $compilerOutput.Result + [Environment]::NewLine + $compilerError.Result)
        }
    } finally {
        $compilerProcess.Dispose()
    }
    [void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($assemblyFile))
} finally {
    [IO.File]::Delete($sourceFile)
    [IO.File]::Delete($assemblyFile)
    [IO.File]::Delete($resourceFile)
    [IO.Directory]::Delete($compileDirectory)
}`;

module.exports = { WINDOWS_HELPER_COMPILATION };
