function Write-BesideRequest([string]$File, [string[]]$Inputs, [string]$Mode = 'combined') {
    $request = @{
        schemaVersion = 1
        inputs = $Inputs
        destination = @{ kind = 'beside-sources' }
        recursive = $true
        settings = @{ mode = $Mode }
    }
    [IO.File]::WriteAllText($File, (ConvertTo-Json -InputObject $request -Depth 4), [Text.UTF8Encoding]::new($false))
}
