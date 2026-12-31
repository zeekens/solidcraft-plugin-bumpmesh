[CmdletBinding()]
param(
    [string] $SolidCraftCliPath = 'solidcraft-cli',
    [string] $PackagePath,
    [string] $NodePath = 'node'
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

function Measure-RoundedBoxRelief {
    param([object] $Mesh)

    $regions = @{}
    $peak = 0.0
    foreach ($point in $Mesh.positions) {
        $x, $y, $z = $point
        $dx = [Math]::Abs($x - 11.0) - 8.0
        $dy = [Math]::Abs($y - 8.0) - 5.0
        $rx = [Math]::Max($dx, 0)
        $ry = [Math]::Max($dy, 0)
        $outward = [Math]::Sqrt($rx*$rx + $ry*$ry) + [Math]::Min([Math]::Max($dx,$dy),0) - 3.0
        if ($z -lt -0.000001 -or $z -gt 10.000001) {
            throw 'The top or bottom of the rounded box was displaced vertically.'
        }
        if ($outward -gt 0.06) {
            $peak = [Math]::Max($peak, $outward)
            $region = if ($dx -gt 0 -and $dy -gt 0) { "corner $($x -gt 11),$($y -gt 8)" }
                      elseif ($dx -gt $dy) { "side X $($x -gt 11)" }
                      else { "side Y $($y -gt 8)" }
            $regions[$region] = $true
        }
    }
    if ($regions.Count -ne 8) { throw 'Texture failed to reach all four side walls and four rounded corners.' }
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
if ($manifest.runtime.limits.fuel -ne 35000000000) {
    throw 'The fine-resolution regression requires the 35 billion-unit fuel allowance.'
}

$runDirectory = Join-Path $repo ("target/windows-test/" + [Guid]::NewGuid().ToString('N'))
$emptyPlugins = Join-Path $runDirectory 'empty-plugins'
$testPackage = Join-Path $runDirectory 'solidcraft-bumpmesh'
$testDirectory = Join-Path $testPackage 'tests'
$settingsDirectory = Join-Path $runDirectory 'settings'
$null = New-Item -ItemType Directory -Path $emptyPlugins, $testDirectory, $settingsDirectory -Force
Copy-Item -LiteralPath (Join-Path $package 'plugin.json'), (Join-Path $package $manifest.runtime.module) -Destination $testPackage
Copy-Item -LiteralPath (Join-Path $package 'previews') -Destination $testPackage -Recurse

$shape = @(
    @{ command = 'solid.box'; params = @{ length = 22; width = 16; height = 10; corner = @(0, 0, 0) } },
    @{ command = 'solid.fillet'; params = @{ body = 'Body1'; radius = 3; edges = @(@(0, 0, 5), @(22, 0, 5), @(22, 16, 5), @(0, 16, 5)) } }
)
$inspect = @{ command = 'document.inspect'; params = @{ bodies = 'names'; timeline = $false; sketches = $false; measure = $false } }
$sourceMesh = @{ command = 'model.mesh'; params = @{ body = 'Body1' } }
$meshName = 'Textured Body1'
$texturedMesh = @{ command = 'model.mesh'; params = @{ body = $meshName } }

$options = @{
    body = @(@{ type = 'body'; name = 'Body1' })
    texture = 'roof-tiles'
    projection = 'outline-wrap'
    spacing = 9.5
    depth = 0.7
    resolution = 1.1
    keep_caps = $true
}
$zero = $options.Clone()
$zero.depth = 0
$fine = $options.Clone()
$fine.resolution = 0.9
$invalid = $options.Clone()
$invalid.depth = -0.5
$invalidHeight = $options.Clone()
$invalidHeight.texture = 'brick'
$invalidHeight.independent_spacing = $true
$invalidHeight.spacing_v = 0
$cases = @{
    'roof-tiles' = @{ params = $options; expect = @{ reply = @{ result = @{ name = $meshName } }; model = @{ body_count = 2 } } }
    'roof-tiles-fine' = @{ params = $fine; expect = @{ reply = @{ result = @{ name = $meshName; triangles = 10404; vertices = 5204 } }; model = @{ body_count = 2 } } }
    'zero-depth' = @{ params = $zero; expect = @{ reply = @{ result = @{ name = $meshName } }; model = @{ body_count = 2 } } }
    'negative-depth' = @{ params = $invalid; expect = @{ error = 'invalid_input'; model = @{ body_count = 1 } } }
    'invalid-independent-height' = @{ params = $invalidHeight; expect = @{ error = 'invalid_input'; model = @{ body_count = 1 } } }
}
foreach ($case in $cases.GetEnumerator()) {
    $case.Value.entry = 'apply-bumpmesh'
    $case.Value.design = 'rounded-box.sc'
    Write-JsonFile -Path (Join-Path $testDirectory "$($case.Key).json") -Value $case.Value
}

$settingsBefore = $env:SOLIDCRAFT_SETTINGS_DIR
$env:SOLIDCRAFT_SETTINGS_DIR = $settingsDirectory
try {
    Invoke-SolidCraft -CliArguments @('--version') | Write-Host
    $sourceDesign = Join-Path $testDirectory 'rounded-box.sc'
    $baseline = Invoke-DesignScript -Name 'create-rounded-box' -Steps ($shape + @($sourceMesh)) -Arguments @('--save', $sourceDesign)
    # Recreate the neutral fixture used in the standalone Brick comparison.
    $paritySource = (Invoke-DesignScript -Name 'create-brick-parity-box' -Steps @(
        @{ command = 'solid.box'; params = @{ length = 40; width = 24; height = 12; corner = @(0, 0, 0) } },
        @{ command = 'solid.fillet'; params = @{ body = 'Body1'; radius = 3; edges = @(@(0, 0, 6), @(40, 0, 6), @(40, 24, 6), @(0, 24, 6)) } },
        @{ command = 'model.mesh'; params = @{ body = 'Body1'; tolerance = 0.05 } }
    ))[-1]
    $parityMesh = @{
        name = 'Body1'
        positions = @(foreach ($point in $paritySource.positions) { $point })
        triangles = @(foreach ($face in $paritySource.triangles) { $face })
    }
    $parityImport = @{ command = 'timeline.add'; params = @{ feature = @{
        type = 'mesh_import'; component = 0; name = 'Body1'; body_names = @('Body1')
        file = 'rounded-box-source.3mf'; meshes = @($parityMesh)
    } } }
    $parityFixture = Join-Path $testDirectory 'brick-parity.sc'
    $null = Invoke-DesignScript -Name 'import-brick-parity-mesh' -Steps @($parityImport) -Arguments @('--save', $parityFixture)
    $parityOptions = $options.Clone()
    $parityOptions.texture = 'brick'
    $parityOptions.spacing = 6
    $parityOptions.depth = 0.25
    $parityOptions.resolution = 1.6
    Write-JsonFile -Path (Join-Path $testDirectory 'brick-parity.json') -Value @{
        design = 'brick-parity.sc'
        entry = 'apply-bumpmesh'
        params = $parityOptions
        expect = @{ reply = @{ result = @{ name = $meshName; triangles = 6628; vertices = 3316 } }; model = @{ body_count = 2 } }
    }

    Invoke-SolidCraft -CliArguments @('plugin', 'check', $package) | Write-Host
    Invoke-SolidCraft -CliArguments @('plugin', 'test', $testPackage, '--require-cases') | Write-Host

    $descriptor = Invoke-DesignScript -Name 'inspect-package' -Raw -Steps @(@{
        command = 'plugin.inspect'; params = @{ path = $testPackage }
    })
    $identity = [regex]::Match($descriptor, '(?m)^\s*"approval"\s*:\s*"([a-f0-9]{64})"\s*,?\s*$')
    if (-not $identity.Success) { throw 'SolidCraft did not return a plugin approval hash.' }
    $apply = @{
        command = 'plugin.run'
        params = @{ path = $testPackage; approval = $identity.Groups[1].Value; entry = 'apply-bumpmesh'; params = $options }
    }
    $saved = Join-Path $runDirectory 'bumpmesh-roof-tiles-rounded-box.sc'
    $result = Invoke-DesignScript -Name 'apply-and-check-history' -Steps @(
        $apply, $inspect, $sourceMesh,
        @{ command = 'edit.undo'; params = @{} }, $inspect,
        @{ command = 'edit.redo'; params = @{} }, $inspect
    ) -Arguments @('--in', $sourceDesign, '--save', $saved)
    if ($result[0].result.name -ne $meshName -or $result[0].result.feature -lt 1 -or
        $result[1].bodies.Count -ne 2 -or $result[1].bodies -notcontains $meshName -or
        $result[4].bodies.Count -ne 1 -or $result[4].bodies[0] -ne 'Body1' -or
        $result[6].bodies.Count -ne 2 -or $result[6].bodies -notcontains $meshName) {
        throw 'The operation did not round-trip through one Undo and one Redo.'
    }
    Assert-UnchangedMesh -Before $baseline[2] -After $result[2] -Message 'Applying BumpMesh changed the source box.'

    $threeMf = Join-Path $runDirectory 'bumpmesh-roof-tiles-rounded-box.3mf'
    $stl = Join-Path $runDirectory 'bumpmesh-roof-tiles-rounded-box.stl'
    $reopened = Invoke-DesignScript -Name 'reopen-and-export' -Steps @(
        @{ command = 'plugin.list'; params = @{} }, $inspect, $texturedMesh,
        @{ command = 'file.export_3mf'; params = @{ path = $threeMf; bodies = @($meshName) } },
        @{ command = 'file.export_stl'; params = @{ path = $stl; bodies = @($meshName) } }
    ) -Arguments @('--in', $saved)
    if ($reopened[0].plugins.Count -ne 0 -or $reopened[1].bodies -notcontains $meshName) {
        throw 'The baked result did not reopen with the empty plugin directory.'
    }
    $mesh = $reopened[2]
    Assert-ClosedMesh -Mesh $mesh
    if ($mesh.triangles.Count -ne $result[0].result.triangles -or $mesh.triangles.Count -ne 5990) {
        throw 'Unexpected mesh size for the pinned BumpMesh rounded-box fixture.'
    }
    $peak = Measure-RoundedBoxRelief -Mesh $mesh
    Assert-3mfMesh -Path $threeMf -TriangleCount $mesh.triangles.Count
    $stlData = [IO.File]::ReadAllBytes($stl)
    if ($stlData.Length -ne (84 + 50 * $mesh.triangles.Count) -or [BitConverter]::ToUInt32($stlData, 80) -ne $mesh.triangles.Count) {
        throw 'Selected-body binary STL does not match the baked mesh.'
    }

    # Thin triangles around the embossed 8 used to prevent picking an unrelated wall.
    $tag = Join-Path $runDirectory 'tag.sc'
    $tag3mf = Join-Path $runDirectory 'tag.3mf'
    $tagSource = Invoke-DesignScript -Name 'embossed-tag' -Steps @(
        @{ command = 'solid.box'; params = @{ length = 16; width = 8; height = 3; corner = @(0, 0, -3) } },
        @{ command = 'sketch.create'; params = @{ plane = 'XY' } },
        @{ command = 'sketch.text'; params = @{ text = '8'; height = 1.5; at = @(7, 3) } },
        @{ command = 'sketch.finish'; params = @{} },
        @{ command = 'solid.extrude'; params = @{ distance = 0.2; operation = 'join'; targets = @('Body1') } },
        @{ command = 'appearance.assign'; params = @{ bodies = @('Body1'); color = '#129ac3' } },
        @{ command = 'model.faces'; params = @{ body = 'Body1' } }, $sourceMesh
    ) -Arguments @('--save', $tag)
    $wall = @($tagSource[6].faces | Where-Object {
        $_.PSObject.Properties['plane_normal'] -and $_.plane_normal -and
        $_.plane_normal[1] -lt -0.99 -and [Math]::Abs($_.point[1]) -lt 1e-6
    })
    if ($wall.Count -ne 1) { throw 'Expected one front wall on the embossed tag.' }
    $apply.params.params = @{
        body = $options.body; texture = 'brick'; projection = 'planar-xz'
        spacing = 4; depth = 0.15; resolution = 0.25; coverage = 'selected-surfaces'
        include_faces = @(@{ type = 'face'; body = 'Body1'; index = $wall[0].index; point = @(8, 0, -1.5) })
    }
    $appearance = @{ command = 'appearance.list'; params = @{ body = $meshName } }
    $tagBake = Invoke-DesignScript -Name 'texture-tag-wall' -Steps @(
        $apply, $texturedMesh, $appearance, @{ command = 'edit.undo'; params = @{} }, $inspect,
        @{ command = 'edit.redo'; params = @{} }, $appearance,
        @{ command = 'file.export_3mf'; params = @{ path = $tag3mf; bodies = @($meshName) } }
    ) -Arguments @('--in', $tag)
    Assert-ClosedMesh -Mesh $tagBake[1]
    $raised = @($tagSource[7].positions | Where-Object { $_[2] -gt 0.1 })
    $after = @($tagBake[1].positions | Where-Object { $_[2] -gt 0.1 })
    if (!$raised.Count -or $raised.Count -ne $after.Count -or $tagBake[4].bodies.Count -ne 1 -or
        !($tagBake[1].positions | Where-Object { $_[1] -lt -0.03 })) {
        throw 'Expected wall relief, intact raised lettering and a single undo step.'
    }
    foreach ($point in $raised) {
        if (!($after | Where-Object {
            [Math]::Abs($_[0] - $point[0]) -lt 1e-5 -and [Math]::Abs($_[1] - $point[1]) -lt 1e-5 -and
            [Math]::Abs($_[2] - $point[2]) -lt 1e-5
        })) { throw 'Texturing a wall moved the raised lettering.' }
    }
    $tagReopened = Invoke-DesignScript -Name 'reopen-tag' -Steps @($appearance) -Arguments @('--in', $tag3mf)
    foreach ($look in @($tagBake[2], $tagBake[6], $tagReopened[0])) {
        if (($look.body.color | ForEach-Object { [Math]::Round($_ * 255) }) -join ',' -ne '18,154,195') {
            throw 'The baked body lost its color during bake, redo or 3MF round-trip.'
        }
    }

    $apply.params.params = $zero
    # Imported colors have no explicit appearance assignment. An override wins.
    $parityMesh.color = @(0.2, 0.4, 0.6)
    $imported = Invoke-DesignScript -Name 'imported-color' -Steps @(
        $parityImport, $apply, $appearance, @{ command = 'edit.undo'; params = @{} },
        @{ command = 'appearance.assign'; params = @{ bodies = @('Body1'); color = '#129ac3' } },
        $apply, $appearance
    )
    $rgb = @(foreach ($look in @($imported[2], $imported[6])) {
        ($look.body.color | ForEach-Object { [Math]::Round($_ * 255) }) -join ','
    })
    if ($rgb[0] -ne '51,102,153' -or $rgb[1] -ne '18,154,195') {
        throw 'Expected the imported body color and then its explicit override.'
    }
    Write-Host 'Verified selection next to raised text, body color, override precedence and 3MF color round-trip.'

    $flat = Invoke-DesignScript -Name 'zero-depth-geometry' -Steps @($apply, $texturedMesh) -Arguments @('--in', $sourceDesign)
    Assert-UnchangedMesh -Before $baseline[2] -After $flat[1] -Message 'Zero depth changed the geometry.'

    # Existing calls can omit coverage and still explicitly texture the caps.
    $capOptions = $options.Clone()
    $capOptions.texture = 'brick'
    $capOptions.projection = 'planar-xy'
    $capOptions.depth = 0.02
    $capOptions.resolution = 1.3
    $capOptions.keep_caps = $false
    $box = @{ command = 'solid.box'; params = @{ length = 22; width = 16; height = 10; corner = @(0, 0, 0) } }
    $apply.params.params = $capOptions
    $implicitCap = (Invoke-DesignScript -Name 'caps-implicit-coverage' -Steps @($box, $apply, $texturedMesh))[2]
    $capOptions.coverage = 'whole-body'
    $explicitCap = (Invoke-DesignScript -Name 'caps-explicit-coverage' -Steps @($box, $apply, $texturedMesh))[2]
    Assert-UnchangedMesh -Before $implicitCap -After $explicitCap -Message 'Omitting default coverage changed the cap setting.'
    if (-not ($implicitCap.positions | Where-Object { $_[2] -gt 10.01 })) { throw 'Cap relief disappeared.' }

    $elevation = 1000000.0
    $box.params.corner = @(0, 0, $elevation)
    $translated = (Invoke-DesignScript -Name 'translated-small-relief' -Steps @($box, $apply, $texturedMesh))[2]
    if ($translated.positions.Count -ne $explicitCap.positions.Count -or
        (ConvertTo-Json -InputObject $translated.triangles -Compress) -ne (ConvertTo-Json -InputObject $explicitCap.triangles -Compress)) {
        throw 'Translation changed the topology of the baked mesh.'
    }
    for ($i = 0; $i -lt $translated.positions.Count; $i++) {
        $actual = $translated.positions[$i]
        $expected = $explicitCap.positions[$i]
        if ([Math]::Abs($actual[0] - $expected[0]) -gt 1e-8 -or [Math]::Abs($actual[1] - $expected[1]) -gt 1e-8 -or
            [Math]::Abs(($actual[2] - $elevation) - $expected[2]) -gt 1e-8) {
            throw 'Small cap relief or its phase changed after translation.'
        }
    }

    $coarse = $options.Clone()
    $coarse.texture = 'twill'
    $coarse.resolution = 3.2
    $apply.params.params = $coarse
    foreach ($projection in @('triplanar', 'box', 'cylindrical', 'spherical', 'planar-xy', 'planar-xz', 'planar-yz')) {
        $coarse.projection = $projection
        $sample = Invoke-DesignScript -Name "twill-$projection" -Steps @($apply, $texturedMesh) -Arguments @('--in', $sourceDesign)
        if ($sample[0].result.name -ne $meshName -or $sample[0].result.triangles -ne $sample[1].triangles.Count) {
            throw "Unexpected textured mesh for $projection."
        }
        Assert-ClosedMesh -Mesh $sample[1]
    }

    $brick = $options.Clone()
    $brick.texture = 'brick'
    $brick.resolution = 1.3
    $placements = [ordered]@{
        'default' = @{}
        'linked-height' = @{ independent_spacing = $false; spacing_v = 6.0 }
        'independent-height' = @{ independent_spacing = $true; spacing_v = 6.0 }
        'offset-u' = @{ offset_u = 0.19 }
        'offset-v' = @{ offset_v = -0.23 }
        'rotation' = @{ rotation = 90 }
    }
    $brickGeometry = $null
    foreach ($placement in $placements.GetEnumerator()) {
        $brickOptions = $brick.Clone()
        foreach ($field in $placement.Value.GetEnumerator()) {
            $brickOptions[$field.Key] = $field.Value
        }
        $apply.params.params = $brickOptions
        $sample = Invoke-DesignScript -Name "brick-$($placement.Key)" -Steps @($apply, $texturedMesh) -Arguments @('--in', $sourceDesign)
        if ($sample[0].result.name -ne $meshName -or $sample[0].result.triangles -ne $sample[1].triangles.Count) {
            throw "Unexpected BumpMesh Brick mesh for $($placement.Key)."
        }
        Assert-ClosedMesh -Mesh $sample[1]
        $geometry = Get-MeshGeometry -Mesh $sample[1]
        switch ($placement.Key) {
            'default' {
                $brickGeometry = $geometry
                $null = Measure-RoundedBoxRelief -Mesh $sample[1]
            }
            'linked-height' {
                if ($geometry -ne $brickGeometry) { throw 'Changing the inactive tile height changed the mesh.' }
            }
            default {
                if ($geometry -eq $brickGeometry) { throw "Brick placement $($placement.Key) did not change the mesh." }
            }
        }
    }

    $faceInfo = Invoke-DesignScript -Name 'rounded-box-faces' -Steps @(@{
        command = 'model.faces'; params = @{ body = 'Body1' }
    }) -Arguments @('--in', $sourceDesign)
    $wall = $faceInfo[0].faces | Where-Object { $_.plane_normal -and $_.plane_normal[0] -gt 0.99 } | Select-Object -First 1
    if ($null -eq $wall) { throw 'The rounded-box fixture has no right wall.' }
    $masked = $brick.Clone()
    $masked.exclude_faces = @(@{ type = 'face'; body = 'Body1'; index = $wall.index; point = $wall.point })
    $apply.params.params = $masked
    $sample = Invoke-DesignScript -Name 'exclude-right-wall' -Steps @($apply, $texturedMesh) -Arguments @('--in', $sourceDesign)
    Assert-ClosedMesh -Mesh $sample[1]
    $wallVertices = @($sample[1].positions | Where-Object { $_[0] -ge 21.99 -and $_[1] -gt 3.5 -and $_[1] -lt 12.5 -and $_[2] -gt 0.2 -and $_[2] -lt 9.8 })
    if ($wallVertices.Count -eq 0 -or ($wallVertices | Where-Object { [Math]::Abs($_[0] - 22) -gt 0.00001 })) {
        throw 'Face exclusion did not keep the selected wall smooth.'
    }
    if (-not ($sample[1].positions | Where-Object { $_[0] -lt -0.06 })) {
        throw 'Face exclusion suppressed the opposite wall too.'
    }
    # A 0.04 mm boss on a wide plate used to exhaust the guest during
    # whole-body refinement with the top excluded at 0.5 mm.
    $plate = @{ command = 'solid.box'; params = @{ length = 20; width = 20; height = 3; corner = @(-10, -10, 0) } }
    $boss = @{ command = 'solid.cylinder'; params = @{
        radius = 4; height = 0.04; base = @(0, 0, 3); operation = 'join'; targets = @('Body1')
    } }
    $plateSteps = @($plate, $boss)
    $plateFaces = Invoke-DesignScript -Name 'plate-faces' -Steps ($plateSteps + @(
        @{ command = 'model.faces'; params = @{ body = 'Body1' } }
    ))
    $top = $plateFaces[2].faces | Sort-Object { $_.point[2] } -Descending | Select-Object -First 1
    $apply.params.params = @{
        body = @(@{ type = 'body'; name = 'Body1' })
        texture = 'brick'; projection = 'planar-xy'; spacing = 3; depth = 0.12
        coverage = 'whole-body'; keep_caps = $false; resolution = 0.5
        exclude_faces = @(@{ type = 'face'; body = 'Body1'; index = $top.index; point = $top.point })
    }
    $plateResult = Invoke-DesignScript -Name 'plate-exclusion' -Steps ($plateSteps + @($apply, $texturedMesh))
    $plateMesh = $plateResult[3]
    Assert-ClosedMesh -Mesh $plateMesh
    $cap = @($plateMesh.positions | Where-Object { $_[0]*$_[0] + $_[1]*$_[1] -lt 15.8 -and $_[2] -gt 3.03 })
    if (!$cap.Count -or ($cap | Where-Object { [Math]::Abs($_[2] - 3.04) -gt 0.00001 }) -or
        -not ($plateMesh.positions | Where-Object { $_[0] -gt 5 -and $_[2] -gt 3.05 }) -or
        $plateResult[2].result.PSObject.Properties['resolution_limited']) {
        throw 'Expected full 0.5 mm plate relief and a smooth boss cap.'
    }
    Write-Host 'Verified 0.5 mm whole-body relief with a shallow boss excluded.'

    # A legitimate viewport point can sit inside the analytic cylinder by
    # more than the plugin's 0.05 mm source chord. Keep this synthetic so a
    # regression in either pick validation or fuel accounting is reproducible.
    $cylinder = @{ command = 'solid.cylinder'; params = @{ radius = 25; height = 70 } }
    $surface = Invoke-DesignScript -Name 'cylinder-faces' -Steps @(
        $cylinder, @{ command = 'model.faces'; params = @{ body = 'Body1' } }
    )
    $side = $surface[1].faces | Where-Object { $_.surface_type -eq 'cylinder' } | Select-Object -First 1
    if ($null -eq $side) { throw 'Missing cylindrical face.' }
    $apply.params.params = @{
        body = @(@{ type = 'body'; name = 'Body1' })
        coverage = 'selected-surfaces'
        include_faces = @(@{ type = 'face'; body = 'Body1'; index = $side.index; point = @(0, -24.91, 35) })
        texture = 'basket'; projection = 'box'; spacing = 3; depth = 0.25; resolution = 1.1
    }
    $dense = Invoke-DesignScript -Name 'dense-cylinder' -Steps @($cylinder, $apply, $texturedMesh)
    Assert-ClosedMesh -Mesh $dense[2]
    if ($dense[1].result.triangles -gt 16384 -or $dense[1].result.vertices -gt 8192 -or
        $dense[1].result.resolution_limited -ne $true) {
        throw 'Dense refinement did not report the mesh budget correctly.'
    }
    if (-not ($dense[2].positions | Where-Object { $_[0] -gt 25.05 -and $_[2] -gt 5 -and $_[2] -lt 65 }) -or
        ($dense[2].positions | Where-Object { $_[2] -lt -0.00001 -or $_[2] -gt 70.00001 })) {
        throw 'Cylindrical relief was lost or crossed a cap.'
    }
    Write-Host 'Verified a curved viewport pick and a dense masked bake under the standard fuel limit.'

    # All 128 distinct seeds lie on the same connected cylindrical wall.
    # Probing each point separately used to exceed the host call budget.
    $apply.params.params.coverage = 'connected-fill'
    $apply.params.params.fill_angle = 12
    $apply.params.params.include_faces = @(foreach ($i in 0..127) {
        $point = @((25 * [Math]::Cos(0.04 * $i)), (25 * [Math]::Sin(0.04 * $i)), (10 + 0.35 * $i))
        @{ type = 'face'; body = 'Body1'; index = $side.index; point = $point }
    })
    $filled = Invoke-DesignScript -Name 'full-seed-list' -Steps @($cylinder, $apply, $texturedMesh)
    foreach ($field in 'positions', 'triangles') {
        $expected = ConvertTo-Json -InputObject $dense[2].$field -Depth 4 -Compress
        $actual = ConvertTo-Json -InputObject $filled[2].$field -Depth 4 -Compress
        if ($expected -cne $actual) { throw "Connected fill changed the cylinder $field." }
    }
    Write-Host 'Verified a full list of 128 fill points matches the single CAD face.'

    # Install only after the save/reopen check has exercised the empty plugin folder.
    $mcpArchive = Join-Path $runDirectory 'mcp-plugin.zip'
    Compress-Archive -LiteralPath (Join-Path $package 'plugin.json'), (Join-Path $package $manifest.runtime.module), (Join-Path $package 'previews') -DestinationPath $mcpArchive
    $node = (Get-Command -Name $NodePath -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    & $node (Join-Path $PSScriptRoot 'test-refine.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'The masked subdivision regression failed.' }
    & $node (Join-Path $PSScriptRoot 'test-face-mask.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'The CAD face selection regression failed.' }
    & $node (Join-Path $PSScriptRoot 'test-native-tool.mjs') $solidCraft $emptyPlugins $sourceDesign $manifest.version $mcpArchive
    if ($LASTEXITCODE -ne 0) { throw 'The SolidCraft MCP plugin regression failed.' }

    Write-Host ('Verified the BumpMesh engine on four sides and four corners. {0} closed triangles, {1:F4} mm peak radial relief.' -f $mesh.triangles.Count, $peak)
    Write-Host 'Verified the Twill preset through all seven other projection modes.'
    Write-Host 'Verified BumpMesh Brick placement and exclusion of one wall, with relief on the opposite wall.'
    Write-Host 'Verified legacy cap settings and translated small relief through plugin.run.'
    Write-Host 'Verified source geometry, Undo/Redo, reopen, selected-body STL and 3MF, and zero depth.'
    Write-Host "Test artifacts are under $runDirectory"
} finally {
    $env:SOLIDCRAFT_SETTINGS_DIR = $settingsBefore
}
