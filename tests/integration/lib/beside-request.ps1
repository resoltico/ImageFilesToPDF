function Write-BesideRequest([string]$File, [string[]]$Inputs, [string]$Mode = 'combined') {
    $request = @{
        schemaVersion = 2
        contract = "image-files-to-pdf/request/destination"
        inputs = $Inputs
        destination = @{ kind = 'beside-sources'; mode = $Mode }
        recursive = $true
    }
    [IO.File]::WriteAllText($File, (ConvertTo-Json -InputObject $request -Depth 4), [Text.UTF8Encoding]::new($false))
}
