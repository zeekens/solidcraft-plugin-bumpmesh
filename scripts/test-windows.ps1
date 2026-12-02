[CmdletBinding()]
param(
    [string] $SolidCraftCliPath = 'solidcraft-cli',
    [string] $PackagePath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Write-JsonFile {
    param([string] $Path, [object] $Value)

    $json = ConvertTo-Json -InputObject $Value -Depth 20 -Compress
    [IO.File]::WriteAllText($Path, $json, [Text.UTF8Encoding]::new($false))
}

function Invoke-SolidCraft {
    param([string[]] $CliArguments)

    $output = & $solidCraft --plugins-dir $emptyPlugins @CliArguments
    if ($LASTEXITCODE -ne 0) {
        $output | Write-Host
        throw "SolidCraft CLI exited with code $LASTEXITCODE."
    }
    return $output
}

function Invoke-DesignScript {
    param([string] $Name, [object[]] $Steps, [string[]] $Arguments = @(), [switch] $Raw)

    $path = Join-Path $runDirectory "$Name.json"
    Write-JsonFile -Path $path -Value $Steps
    $output = (Invoke-SolidCraft -CliArguments (@('run', $path, '--quiet', '--results') + $Arguments)) -join "`n"
    if ($Raw) { return $output }
    return ,(ConvertFrom-Json -InputObject $output)
}

function Get-MeshGeometry {
    param([object] $Mesh)

    $points = foreach ($point in $Mesh.positions) {
        ConvertTo-Json -InputObject $point -Compress
    }
    $triangles = foreach ($triangle in $Mesh.triangles) {
        ($points[$triangle] | Sort-Object) -join '/'
    }
    return (($triangles | Sort-Object) -join "`n")
}

function Assert-UnchangedMesh {
    param([object] $Before, [object] $After, [string] $Message)

    if ((Get-MeshGeometry $Before) -ne (Get-MeshGeometry $After)) { throw $Message }
}

function Test-ReliefGeometry {
    param([object] $Mesh, [double] $DepthMm)

    $epsilon = 0.000001
    $highest = 8.0
    $lowest = 8.0
    $raised = 0
    foreach ($point in $Mesh.positions) {
        $x, $y, $z = $point
        if ($x -lt -$epsilon -or $x -gt (20.0 + $epsilon) -or
            $y -lt -$epsilon -or $y -gt (15.0 + $epsilon)) {
            throw 'The textured mesh changed the XY footprint.'
        }
        if ($z -gt (8.0 + $DepthMm + $epsilon) -or $z -lt -$epsilon) {
            throw 'The textured mesh exceeded the expected Z bounds.'
        }
        if ($z -gt (8.0 + $epsilon)) {
            if ($x -le $epsilon -or $x -ge (20.0 - $epsilon) -or
                $y -le $epsilon -or $y -ge (15.0 - $epsilon)) {
                throw 'The relief raised a vertex on the shared top boundary.'
            }
            $raised++
            $highest = [Math]::Max($highest, $z)
        }
        $lowest = [Math]::Min($lowest, $z)
    }
    if ($highest -le 8.1 -or [Math]::Abs($lowest) -gt $epsilon) {
        throw 'The test plate did not have measurable positive relief and the original bottom.'
    }

    Assert-ClosedMesh -Mesh $Mesh
    return [pscustomobject]@{
        PeakHeightMm = $highest - 8.0
        RaisedVertices = $raised
        VertexCount = $Mesh.positions.Count
        TriangleCount = $Mesh.triangles.Count
    }
}

function Assert-ClosedMesh {
    param([object] $Mesh)

    $edgeCounts = @{}
    $edgeDirections = @{}
    foreach ($triangle in $Mesh.triangles) {
        if ($triangle.Count -ne 3) { throw 'A mesh face is not a triangle.' }
        for ($i = 0; $i -lt 3; $i++) {
            $a = $triangle[$i]
            $b = $triangle[($i + 1) % 3]
            if ($a -eq $b -or $a -lt 0 -or $a -ge $Mesh.positions.Count -or
                $b -lt 0 -or $b -ge $Mesh.positions.Count) {
                throw 'The mesh has an invalid triangle index or a collapsed edge.'
            }
            $first = [Math]::Min($a, $b)
            $last = [Math]::Max($a, $b)
            $edge = "$first,$last"
            $edgeCounts[$edge]++
            if ($a -lt $b) { $edgeDirections[$edge]++ } else { $edgeDirections[$edge]-- }
        }
    }
    foreach ($edge in $edgeCounts.Keys) {
        if ($edgeCounts[$edge] -ne 2 -or $edgeDirections[$edge] -ne 0) {
            throw 'The textured mesh has an open edge or inconsistent winding.'
        }
    }

}

function Test-CylinderWrap {
    param([object] $Mesh, [double] $Radius, [double] $Height, [double] $DepthMm)

    $epsilon = 0.000001
    $quadrants = @{}
    $peak = 0.0
    foreach ($point in $Mesh.positions) {
        $x, $y, $z = $point
        $radiusAtPoint = [Math]::Sqrt($x * $x + $y * $y)
        if ($z -lt -$epsilon -or $z -gt ($Height + $epsilon) -or
            $radiusAtPoint -gt ($Radius + $DepthMm + $epsilon)) {
            throw 'Cylindrical relief exceeded the expected model bounds.'
        }
        if (($z -le $epsilon -or $z -ge ($Height - $epsilon)) -and $radiusAtPoint -gt ($Radius + $epsilon)) {
            throw 'Cylindrical relief displaced a cap vertex.'
        }
        if ($radiusAtPoint -gt ($Radius + 0.05)) {
            $quadrants["$($x -gt 0),$($y -gt 0)"] = $true
            $peak = [Math]::Max($peak, $radiusAtPoint - $Radius)
        }
    }
    if ($quadrants.Count -ne 4) { throw 'Cylindrical relief did not wrap all four quadrants.' }
    return $peak
}

function Test-SphereWrap {
    param([object] $Mesh, [double] $Radius, [double] $DepthMm)

    $octants = @{}
    $peak = 0.0
    foreach ($point in $Mesh.positions) {
        $x, $y, $z = $point
        $radiusAtPoint = [Math]::Sqrt($x * $x + $y * $y + $z * $z)
        if ($radiusAtPoint -gt ($Radius + $DepthMm + 0.000001)) {
            throw 'Triplanar relief exceeded the expected sphere radius.'
        }
        if ($radiusAtPoint -gt ($Radius + 0.04)) {
            $octants["$($x -gt 0),$($y -gt 0),$($z -gt 0)"] = $true
            $peak = [Math]::Max($peak, $radiusAtPoint - $Radius)
        }
    }
    if ($octants.Count -ne 8) { throw 'Triplanar relief did not cover all eight octants of the sphere.' }
    return $peak
}

function Test-RoundedBoxWrap {
    param([object] $Mesh, [double] $DepthMm)

    Assert-ClosedMesh -Mesh $Mesh
    $coverage = @{}
    $peak = 0.0
    foreach ($point in $Mesh.positions) {
        $x, $y, $z = $point
        $qx = [Math]::Abs($x - 11.0) - 8.0
        $qy = [Math]::Abs($y - 8.0) - 5.0
        $dx = [Math]::Max($qx, 0.0)
        $dy = [Math]::Max($qy, 0.0)
        $offset = [Math]::Sqrt($dx * $dx + $dy * $dy) + [Math]::Min([Math]::Max($qx, $qy), 0.0) - 3.0
        if ($z -lt -0.000001 -or $z -gt 10.000001 -or $offset -gt ($DepthMm + 0.000001)) {
            throw 'Outline relief exceeded the rounded box bounds.'
        }
        if (($z -le 0.000001 -or $z -ge 9.999999) -and $offset -gt 0.000001) {
            throw 'Outline relief displaced a cap vertex.'
        }
        if ($offset -gt 0.06) {
            $region = if ($qx -gt 0 -and $qy -gt 0) { "corner $($x -gt 11),$($y -gt 8)" }
                      elseif ($qx -gt $qy) { "side X $($x -gt 11)" }
                      else { "side Y $($y -gt 8)" }
            $coverage[$region] = $true
            $peak = [Math]::Max($peak, $offset)
        }
    }
    if ($coverage.Count -ne 8) { throw 'Outline relief must reach all four side walls and all four rounded corners.' }
    return $peak
}

function Assert-3mfMesh {
    param([string] $Path, [int] $TriangleCount)

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $part = $archive.GetEntry('3D/3dmodel.model')
        if ($null -eq $part) { throw 'The 3MF archive has no model part.' }
        $reader = [IO.StreamReader]::new($part.Open())
        try { [xml] $model = $reader.ReadToEnd() } finally { $reader.Dispose() }
        if ($model.DocumentElement.GetAttribute('unit') -ne 'millimeter' -or
            $model.SelectNodes('//*[local-name()="object"]').Count -ne 1 -or
            $model.SelectNodes('//*[local-name()="triangle"]').Count -ne $TriangleCount) {
            throw 'Selected-body 3MF does not match the baked mesh.'
        }
    } finally {
        $archive.Dispose()
    }
}

$repo = Split-Path -Parent $PSScriptRoot
$solidCraft = (Get-Command -Name $SolidCraftCliPath -CommandType Application -ErrorAction Stop).Source
if (-not $PackagePath) { $PackagePath = Join-Path $repo 'target/plugin/solidcraft-bumpmesh' }
$package = (Resolve-Path -LiteralPath $PackagePath).Path
$manifest = Get-Content -LiteralPath (Join-Path $package 'plugin.json') -Raw | ConvertFrom-Json
if ($manifest.id -ne 'solidcraft-bumpmesh' -or $manifest.runtime.module -ne 'solidcraft-bumpmesh.wasm') {
    throw 'The package must contain the solidcraft-bumpmesh prototype.'
}

$runDirectory = Join-Path $repo ("target/windows-test/" + [Guid]::NewGuid().ToString('N'))
$emptyPlugins = Join-Path $runDirectory 'empty-plugins'
$testPackage = Join-Path $runDirectory 'solidcraft-bumpmesh'
$testDirectory = Join-Path $testPackage 'tests'
$settingsDirectory = Join-Path $runDirectory 'settings'
$null = New-Item -ItemType Directory -Path $emptyPlugins, $testDirectory, $settingsDirectory -Force
Copy-Item -LiteralPath (Join-Path $package 'plugin.json'), (Join-Path $package $manifest.runtime.module) -Destination $testPackage

$box = @{ command = 'solid.box'; params = @{ length = 20; width = 15; height = 8; corner = @(0, 0, 0) } }
$inspect = @{ command = 'document.inspect'; params = @{ bodies = 'names'; timeline = $false; sketches = $false; measure = $false } }
$sourceMesh = @{ command = 'model.mesh'; params = @{ body = 'Body1' } }
$sourceDesign = Join-Path $testDirectory 'plate.sc'

$surface = @{
    body = @(@{ type = 'body'; name = 'Body1' })
    scale_mm = 8.0
    depth_mm = 0.5
    resolution_mm = 2.0
}
$zero = $surface.Clone()
$zero.depth_mm = 0.0
$invalid = $surface.Clone()
$invalid.depth_mm = -0.5
$meshName = 'Textured Body1'
$cases = @{
    'raised-plate' = @{ params = $surface; expect = @{ reply = @{ result = @{ name = $meshName } }; model = @{ body_count = 2 } } }
    'zero-depth' = @{ params = $zero; expect = @{ reply = @{ result = @{ name = $meshName } }; model = @{ body_count = 2 } } }
    'negative-depth' = @{ params = $invalid; expect = @{ error = 'invalid_input'; model = @{ body_count = 1 } } }
}
foreach ($case in $cases.GetEnumerator()) {
    $case.Value.entry = 'apply'
    $case.Value.design = 'plate.sc'
    Write-JsonFile -Path (Join-Path $testDirectory "$($case.Key).json") -Value $case.Value
}

$settingsBefore = $env:SOLIDCRAFT_SETTINGS_DIR
$env:SOLIDCRAFT_SETTINGS_DIR = $settingsDirectory
try {
    Invoke-SolidCraft -CliArguments @('--version') | Write-Host
    $baseline = Invoke-DesignScript -Name 'create-plate' -Steps @($box, $sourceMesh) -Arguments @('--save', $sourceDesign)
    Invoke-SolidCraft -CliArguments @('plugin', 'check', $package) | Write-Host
    Invoke-SolidCraft -CliArguments @('plugin', 'test', $testPackage, '--require-cases') | Write-Host

    $descriptor = Invoke-DesignScript -Name 'inspect-package' -Raw -Steps @(@{
        command = 'plugin.inspect'; params = @{ path = $testPackage }
    })
    # The descriptor also holds schema maps whose empty keys Windows PowerShell cannot deserialize.
    $identity = [regex]::Match($descriptor, '(?m)^\s*"approval"\s*:\s*"([a-f0-9]{64})"\s*,?\s*$')
    if (-not $identity.Success) { throw 'SolidCraft did not return a plugin approval hash.' }
    $apply = @{
        command = 'plugin.run'
        params = @{ path = $testPackage; approval = $identity.Groups[1].Value; entry = 'apply'; params = $surface }
    }
    $texturedMesh = @{ command = 'model.mesh'; params = @{ body = $meshName } }
    $saved = Join-Path $runDirectory 'textured-plate.sc'
    $result = Invoke-DesignScript -Name 'apply-and-check-history' -Steps @(
        $apply, $inspect, $sourceMesh,
        @{ command = 'edit.undo'; params = @{} }, $inspect,
        @{ command = 'edit.redo'; params = @{} }, $inspect
    ) -Arguments @('--in', $sourceDesign, '--save', $saved)
    if ($result[0].result.name -ne $meshName -or $result[0].result.feature -lt 1 -or
        $result[1].bodies.Count -ne 2 -or $result[1].bodies -notcontains $meshName -or
        $result[4].bodies.Count -ne 1 -or $result[4].bodies[0] -ne 'Body1' -or
        $result[6].bodies.Count -ne 2 -or $result[6].bodies -notcontains $meshName) {
        throw 'The feature did not round-trip through one Undo and one Redo.'
    }
    Assert-UnchangedMesh -Before $baseline[1] -After $result[2] -Message 'Applying texture changed the source body.'

    $stl = Join-Path $runDirectory 'textured-plate.stl'
    $threeMf = Join-Path $runDirectory 'textured-plate.3mf'
    $reopened = Invoke-DesignScript -Name 'reopen-and-export' -Steps @(
        @{ command = 'plugin.list'; params = @{} }, $inspect, $texturedMesh,
        @{ command = 'file.export_stl'; params = @{ path = $stl; bodies = @($meshName) } },
        @{ command = 'file.export_3mf'; params = @{ path = $threeMf; bodies = @($meshName) } }
    ) -Arguments @('--in', $saved)
    if ($reopened[0].plugins.Count -ne 0 -or $reopened[1].bodies.Count -ne 2 -or $reopened[1].bodies -notcontains $meshName) {
        throw 'The baked result did not reopen with the empty plugin directory.'
    }
    $metrics = Test-ReliefGeometry -Mesh $reopened[2] -DepthMm $surface.depth_mm
    if ($metrics.VertexCount -ne $result[0].result.vertices -or $metrics.TriangleCount -ne $result[0].result.triangles) {
        throw 'The baked mesh counts do not match the plugin reply.'
    }
    $stlBytes = [IO.File]::ReadAllBytes($stl)
    if ($stlBytes.Length -lt 84 -or [BitConverter]::ToUInt32($stlBytes, 80) -ne $metrics.TriangleCount -or
        $stlBytes.Length -ne (84 + 50 * $metrics.TriangleCount)) {
        throw 'Selected-body binary STL does not match the baked mesh.'
    }
    Assert-3mfMesh -Path $threeMf -TriangleCount $metrics.TriangleCount

    $apply.params.params = $zero
    $flat = Invoke-DesignScript -Name 'zero-depth-geometry' -Steps @($apply, $texturedMesh) -Arguments @('--in', $sourceDesign)
    Assert-UnchangedMesh -Before $baseline[1] -After $flat[1] -Message 'Zero depth changed the geometry.'

    Write-Host ('Verified {0} triangles, {1} raised vertices, and {2:F4} mm of peak relief.' -f
        $metrics.TriangleCount, $metrics.RaisedVertices, $metrics.PeakHeightMm)
    Write-Host 'Verified source geometry, closed mesh, single-step Undo/Redo, reopen, selected-body STL and 3MF, and zero depth.'

    $sampleDirectory = Join-Path $runDirectory 'samples'
    $null = New-Item -ItemType Directory -Path $sampleDirectory
    $patterns = @('carbon-twill', 'bricks', 'rounded-bumps', 'diamond-knurl')
    $cylinder = @{ command = 'solid.cylinder'; params = @{ radius = 6; height = 12; base = @(0, 0, 0) } }
    $sphere = @{ command = 'solid.sphere'; params = @{ radius = 7; center = @(0, 0, 0) } }
    foreach ($projection in @('top', 'cylindrical', 'triplanar')) {
        foreach ($pattern in $patterns) {
            $sample = "$projection-$pattern"
            $params = $surface.Clone()
            $params.pattern = $pattern
            $params.projection = $projection
            $params.scale_mm = 9.5
            $params.depth_mm = 0.4
            $params.resolution_mm = 0.65
            $apply.params.params = $params
            $create = switch ($projection) {
                'top' { $box }
                'cylindrical' { $cylinder }
                'triplanar' { $sphere }
            }
            $export = Join-Path $sampleDirectory "$sample.3mf"
            $result = Invoke-DesignScript -Name $sample -Steps @(
                $create, $sourceMesh, $apply, $texturedMesh, $sourceMesh,
                @{ command = 'file.export_3mf'; params = @{ path = $export; bodies = @($meshName) } }
            )
            $baked = $result[3]
            if ($result[2].result.name -ne $meshName -or $result[2].result.triangles -ne $baked.triangles.Count) {
                throw "Unexpected plugin result for $sample."
            }
            Assert-UnchangedMesh -Before $result[1] -After $result[4] -Message "Applying $sample changed the source body."
            $peak = switch ($projection) {
                'top' { (Test-ReliefGeometry -Mesh $baked -DepthMm $params.depth_mm).PeakHeightMm }
                'cylindrical' {
                    Assert-ClosedMesh -Mesh $baked
                    Test-CylinderWrap -Mesh $baked -Radius 6 -Height 12 -DepthMm $params.depth_mm
                }
                'triplanar' {
                    Assert-ClosedMesh -Mesh $baked
                    Test-SphereWrap -Mesh $baked -Radius 7 -DepthMm $params.depth_mm
                }
            }
            Assert-3mfMesh -Path $export -TriangleCount $baked.triangles.Count
            Write-Host ('Verified {0} with {1} triangles and {2:F4} mm of peak relief.' -f $sample, $baked.triangles.Count, $peak)
        }
    }

    $roundedBox = @{ command = 'solid.box'; params = @{ length = 22; width = 16; height = 10; corner = @(0, 0, 0) } }
    $fillet = @{ command = 'solid.fillet'; params = @{ body = 'Body1'; radius = 3; edges = @(@(0, 0, 5), @(22, 0, 5), @(22, 16, 5), @(0, 16, 5)) } }
    $params = $surface.Clone()
    $params.pattern = 'rounded-bumps'
    $params.projection = 'outline-wrap'
    $params.scale_mm = 9.5
    $params.depth_mm = 0.35
    $params.resolution_mm = 1.1
    $apply.params.params = $params
    $outlineExport = Join-Path $sampleDirectory 'outline-wrap-rounded-box.3mf'
    $outline = Invoke-DesignScript -Name 'outline-wrap-rounded-box' -Steps @(
        $roundedBox, $fillet, $sourceMesh, $apply, $texturedMesh, $sourceMesh,
        @{ command = 'file.export_3mf'; params = @{ path = $outlineExport; bodies = @($meshName) } }
    )
    $baked = $outline[4]
    if ($outline[3].result.name -ne $meshName -or $outline[3].result.triangles -ne $baked.triangles.Count) {
        throw 'SolidCraft returned an unexpected outline wrap result.'
    }
    Assert-UnchangedMesh -Before $outline[2] -After $outline[5] -Message 'Outline wrapping changed the source rounded box.'
    $peak = Test-RoundedBoxWrap -Mesh $baked -DepthMm $params.depth_mm
    Assert-3mfMesh -Path $outlineExport -TriangleCount $baked.triangles.Count
    Write-Host ('Verified BumpMesh outline wrap on four walls and four rounded corners with {0} triangles and {1:F4} mm of peak relief.' -f $baked.triangles.Count, $peak)
    Write-Host "Test artifacts are under $runDirectory"
} finally {
    $env:SOLIDCRAFT_SETTINGS_DIR = $settingsBefore
}
