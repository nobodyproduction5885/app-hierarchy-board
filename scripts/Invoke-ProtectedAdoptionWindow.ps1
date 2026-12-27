#requires -Version 7.4
# NW-ScriptId: ps-20261206-hb-protected-adoption-window
# NW-Revision: 0
[CmdletBinding(DefaultParameterSetName='Attempt')]
param(
    [Parameter(Mandatory,ParameterSetName='Baseline')][string]$CaptureWorkspace,
    [Parameter(Mandatory,ParameterSetName='Baseline')][string]$WitnessPath,
    [Parameter(Mandatory,ParameterSetName='Attempt')][string]$PlanPath,
    [Parameter(Mandatory,ParameterSetName='Attempt')][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$PlanSha256,
    [Parameter(Mandatory,ParameterSetName='Baseline')][Parameter(ParameterSetName='Attempt')][scriptblock]$CheckIdle,
    [Parameter(ParameterSetName='Attempt')][scriptblock]$CheckRegistration,
    [Parameter(Mandatory,ParameterSetName='Attempt')][scriptblock]$StartAttempt
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (!$IsWindows) { throw 'WINDOWS_REQUIRED' }
if (!('HierarchyBoard.Maintenance.WorkspaceWatch' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'WorkspaceWatch.cs')
}
function Assert-Ordinary([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($Path) -ine $Path -or $Path.Substring(2).Contains(':')) {
        throw 'ORDINARY_ABSOLUTE_PATH_REQUIRED'
    }
    $item = Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'REPARSE_PATH_REFUSED' }
        if ($item -is [IO.DirectoryInfo]) { $item = $item.Parent } else { $item = $item.Directory }
    }
}
function Assert-Outside([string]$Path, [string]$Directory) {
    $prefix = [IO.Path]::TrimEndingDirectorySeparator($Directory) + '\'
    if ($Path -ieq $Directory -or $Path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'OVERLAPPING_EVIDENCE' }
}
function Assert-Hash([string]$Path, [string]$Expected) {
    Assert-Ordinary $Path
    if ($Expected -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $Path).Hash -ine $Expected) {
        throw 'PINNED_FILE_CHANGED'
    }
}
function Require-True($Result) {
    if ($Result -isnot [bool] -or !$Result) { throw 'HOST_CHECK_FAILED_OR_AMBIGUOUS' }
}
function Write-Record([string]$Path, $Value) {
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Value -Depth 12))
    $output = [IO.File]::Open($Path,'CreateNew','Write','None')
    try { $output.Write($bytes); $output.Flush($true) } finally { $output.Dispose() }
}
function Assert-Closed {
    Require-True (& $CheckIdle)
    foreach ($path in @("$workspace-wal","$workspace-shm","$workspace-journal",(Join-Path $workspaceDirectory 'mcp-connection.json'))) {
        if (Test-Path -LiteralPath $path) { throw 'WORKSPACE_COMPANION_OR_DESCRIPTOR_PRESENT' }
    }
}
function Assert-Binding {
    $watch.AssertQuiet()
    Assert-Ordinary $workspace
    $current = [IO.File]::Open($workspace,'Open','Read','Read')
    try {
        if ([HierarchyBoard.Maintenance.WorkspaceWatch]::FileId($current) -cne $fileId) { throw 'WORKSPACE_FILE_REPLACED' }
    } finally { $current.Dispose() }
}
function Write-Witness([string]$Path) {
    Assert-Binding
    $started = [datetime]::UtcNow
    $database.Position = 0
    $output = [IO.File]::Open($Path,'CreateNew','Write','None')
    try { $database.CopyTo($output); $output.Flush($true) } finally { $output.Dispose() }
    Assert-Binding
    return [ordered]@{startedUtc=$started; capturedUtc=[datetime]::UtcNow; fileId=$fileId; bytes=$database.Length; sha256=(Get-FileHash -LiteralPath $Path).Hash}
}
function Invoke-Operator([string[]]$Arguments) {
    $log = Join-Path $evidence ($phase + '-' + $Arguments[0])
    $null = New-Item -ItemType Directory -Path $log
    $stdout = Join-Path $log 'stdout.log'
    $stderr = Join-Path $log 'stderr.log'
    & $window.node (Join-Path $PSScriptRoot 'operator.mjs') @Arguments 1> $stdout 2> $stderr
    $exitCode = $LASTEXITCODE
    Write-Record (Join-Path $log 'return.json') @{exitCode=$exitCode; observedUtc=[datetime]::UtcNow}
    if ($exitCode -ne 0) {
        $diagnostic = Get-Content -LiteralPath $stderr -Raw
        throw "OPERATOR_EXIT_$exitCode $diagnostic"
    }
    $parsed = Get-Content -LiteralPath $stdout -Raw | ConvertFrom-Json
    if ($parsed.status -cne 'PASS') { throw 'OPERATOR_POSTCONDITION_FAILED' }
    return $parsed
}
function Assert-Inventory([string]$Directory, [string]$Ledger, [string]$Digest) {
    Assert-Hash $Ledger $Digest
    Assert-Ordinary $Directory
    $expected = Get-Content -LiteralPath $Ledger -Raw | ConvertFrom-Json -AsHashtable
    $seen = 0
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Recurse -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'INVENTORY_REPARSE_POINT' }
        $name = [IO.Path]::GetRelativePath($Directory,$item.FullName).Replace('\','/')
        if (!$expected.Contains($name)) { throw 'INVENTORY_UNREVIEWED_EXTRA' }
        if ($item.PSIsContainer) {
            if ($expected[$name] -cne 'directory') { throw 'INVENTORY_TYPE_CHANGED' }
        } elseif ((Get-FileHash -LiteralPath $item.FullName).Hash -ine $expected[$name]) {
            throw 'INVENTORY_CONTENT_CHANGED'
        }
        $seen++
    }
    if ($seen -ne $expected.Count -or $seen -eq 0) { throw 'INVENTORY_MISSING' }
    return $seen
}
function Measure-Gate([scriptblock]$Check) {
    try { $detail = & $Check; return @{status='PASS'; detail=$detail} }
    catch { return @{status='FAIL'; reason=$_.Exception.Message} }
}

$planHandle = $null
$installerHandle = $null
$nodeHandle = $null
$phase = 'pre'
$watch = $null
$database = $null
try {
    if ($PSCmdlet.ParameterSetName -eq 'Baseline') {
        $workspace = $CaptureWorkspace
        if ($WitnessPath -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($WitnessPath) -ine $WitnessPath -or $WitnessPath.Substring(2).Contains(':')) {
            throw 'ORDINARY_ABSOLUTE_WITNESS_REQUIRED'
        }
        Assert-Ordinary (Split-Path -Parent $WitnessPath)
        Assert-Outside ([IO.Path]::GetFullPath($WitnessPath)) (Split-Path -Parent $workspace)
    } else {
        Assert-Ordinary $PlanPath
        $planHandle = [IO.File]::Open($PlanPath,'Open','Read','Read')
        Assert-Hash $PlanPath $PlanSha256
        $plan = Get-Content -LiteralPath $PlanPath -Raw | ConvertFrom-Json -AsHashtable
        $window = $plan.protectedWindow
        $hostCheck = Join-Path $PSScriptRoot 'Test-ProtectedAdoptionHost.ps1'
        if (!$CheckIdle) { $CheckIdle = { & $hostCheck -Check Idle -PlanPath $PlanPath }.GetNewClosure() }
        if (!$CheckRegistration) { $CheckRegistration = { & $hostCheck -Check Registration -PlanPath $PlanPath }.GetNewClosure() }
        $workspace = $plan.workspace
        $evidence = $window.evidenceDirectory
        foreach ($directory in @($evidence,$window.markerDirectory)) {
            Assert-Ordinary $directory
            foreach ($inputDirectory in @((Split-Path -Parent $workspace),$plan.installDir,$window.rollbackDirectory)) {
                Assert-Outside $directory $inputDirectory
                Assert-Outside $inputDirectory $directory
            }
        }
        Assert-Outside $evidence $window.markerDirectory
        Assert-Outside $window.markerDirectory $evidence
        if ((Get-ChildItem -LiteralPath $evidence -Force | Measure-Object).Count) { throw 'FRESH_EVIDENCE_DIRECTORY_REQUIRED' }
        Assert-Outside $window.node $plan.installDir
        Assert-Ordinary $window.node
        $nodeHandle = [IO.File]::Open($window.node,'Open','Read','Read')
        Assert-Hash $window.node $window.nodeSha256
        Assert-Hash $plan.manifest $window.manifestSha256
        Assert-Ordinary $plan.installer
        $installerHandle = [IO.File]::Open($plan.installer,'Open','Read','Read')
        Assert-Hash $plan.installer $plan.installerSha256
        $marker = Join-Path $window.markerDirectory ('attempt-' + $plan.installerSha256.ToLowerInvariant() + '.json')
        if (Test-Path -LiteralPath $marker) { throw 'ATTEMPT_ALREADY_CONSUMED' }
    }
    Assert-Ordinary $workspace
    $workspaceDirectory = Split-Path -Parent $workspace
    $watch = [HierarchyBoard.Maintenance.WorkspaceWatch]::Open($workspaceDirectory)
    Assert-Closed
    $watch.AssertQuiet()
    # Windows refuses this open if an existing handle has write or delete access.
    # Our share mask blocks new writers and replacement for the entire window.
    $database = [IO.File]::Open($workspace,'Open','Read','Read')
    $fileId = [HierarchyBoard.Maintenance.WorkspaceWatch]::FileId($database)
    Assert-Closed
    if ($PSCmdlet.ParameterSetName -eq 'Baseline') {
        $baseline = Write-Witness $WitnessPath
        $watch.AssertQuiet()
        return $baseline
    }

    $prePath = Join-Path $evidence 'pre.sqlite'
    $pre = Write-Witness $prePath
    Write-Record (Join-Path $evidence 'pre.json') $pre
    if ($pre.fileId -cne $window.workspaceFileId -or $pre.sha256 -ine $window.workspaceFileSha256) { throw 'BASELINE_FILE_CHANGED' }
    Assert-Hash $plan.snapshot $plan.snapshotSha256
    Assert-Hash $window.previousInstaller $window.previousInstallerSha256
    $backup = Invoke-Operator @('verify-backup','--out-dir',(Split-Path -Parent $plan.snapshot),'--workspace',$prePath)
    if (!$backup.liveMatch -or $backup.snapshotSha256 -ine $plan.snapshotSha256 -or $backup.workspaceSha256 -ine $plan.workspaceSha256) {
        throw 'BACKUP_BASELINE_CHANGED'
    }
    $null = Invoke-Operator @('verify-recovery','--exe',$plan.previousExe,'--exe-sha256',$plan.previousExeSha256,'--snapshot',$plan.previousSnapshot,'--snapshot-sha256',$plan.previousSnapshotSha256)
    $null = Assert-Inventory $window.rollbackDirectory $window.rollbackLedger $window.rollbackLedgerSha256
    Require-True (& $CheckRegistration)
    Assert-Closed
    Assert-Binding
    Write-Record $marker @{utc=[datetime]::UtcNow; planSha256=$PlanSha256; installerSha256=$plan.installerSha256; fileId=$fileId}
    $phase = 'post'
    $gates = [ordered]@{}
    $child = $null
    $exitObservation = [ordered]@{status='UNKNOWN'; exitCode=$null; observedUtc=$null}
    $continuityError = $null
    try {
        Assert-Binding
        $child = & $StartAttempt $plan.installer
        if ($child -isnot [Diagnostics.Process]) { throw 'SINGLE_PROCESS_HANDLE_REQUIRED' }
        while (!$child.WaitForExit(100)) {
            if (!$continuityError) {
                try { $watch.AssertQuiet() }
                catch { $continuityError=$_.Exception.Message; $database.Dispose() }
            }
        }
        $exitObservation = [ordered]@{status='OBSERVED'; processId=$child.Id; exitCode=$child.ExitCode; observedUtc=[datetime]::UtcNow}
    } catch { $exitObservation.reason = $_.Exception.Message }
    finally { if ($child -is [Diagnostics.Process]) { $child.Dispose() } }

    $gates.processReceipt = Measure-Gate { Write-Record (Join-Path $evidence 'process-return.json') $exitObservation }
    $postPath = Join-Path $evidence 'immediate.sqlite'
    $gates.immediate = Measure-Gate {
        if ($continuityError) { throw $continuityError }
        $post = Write-Witness $postPath
        Write-Record (Join-Path $evidence 'immediate.json') $post
        if ($post.sha256 -ine $pre.sha256 -or $post.fileId -cne $pre.fileId) { throw 'IMMEDIATE_FILE_CHANGED' }
        if ($exitObservation.status -cne 'OBSERVED') { throw 'NO_OBSERVED_PROCESS_RETURN' }
        $post
    }
    if ($gates.immediate.status -ne 'PASS') { $database.Dispose() }
    # A workspace failure must not hide independent, safe artifact observations.
    $gates.registration = Measure-Gate { Require-True (& $CheckRegistration) }
    $gates.installedFiles = Measure-Gate { Assert-Inventory $plan.installDir $window.installedLedger $window.installedLedgerSha256 }
    $gates.installedBundle = Measure-Gate { Invoke-Operator @('inspect-installed','--install-dir',$plan.installDir,'--exe-sha256',$plan.installedExeSha256,'--manifest-sha256',$window.manifestSha256) }
    $gates.rollback = Measure-Gate { Assert-Inventory $window.rollbackDirectory $window.rollbackLedger $window.rollbackLedgerSha256 }
    $gates.recovery = Measure-Gate {
        Assert-Hash $window.previousInstaller $window.previousInstallerSha256
        Assert-Hash $plan.snapshot $plan.snapshotSha256
        Invoke-Operator @('verify-recovery','--exe',$plan.previousExe,'--exe-sha256',$plan.previousExeSha256,'--snapshot',$plan.previousSnapshot,'--snapshot-sha256',$plan.previousSnapshotSha256)
    }
    $gates.backup = Measure-Gate { Invoke-Operator @('verify-backup','--out-dir',(Split-Path -Parent $plan.snapshot)) }
    $gates.verifyInstall = @{status='UNKNOWN'; reason='NO_VERIFIED_IMMEDIATE_WITNESS'}
    if ($gates.immediate.status -eq 'PASS') {
        $gates.verifyInstall = Measure-Gate {
            # The sole derived field routes SQLite to the exact retained bytes.
            # A read-only SQLite open of a closed WAL database can create WAL/SHM.
            $verifiedPlan = $plan.Clone()
            $verifiedPlan.workspace = $postPath
            $verificationPath = Join-Path $evidence 'witness-install-plan.json'
            Write-Record $verificationPath $verifiedPlan
            Assert-Hash $postPath $pre.sha256
            Invoke-Operator @('verify-install','--plan',$verificationPath)
        }
    }
    $gates.continuity = Measure-Gate {
        if ($gates.immediate.status -ne 'PASS') { throw 'WORKSPACE_CONTINUITY_UNPROVEN' }
        Assert-Closed
        Assert-Binding
    }
    $passed = $exitObservation.status -eq 'OBSERVED' -and $exitObservation.exitCode -eq 0 -and @($gates.Values | Where-Object status -ne 'PASS').Count -eq 0
    $result = [ordered]@{status=$(if ($passed) {'PASS'} else {'FAIL'}); planSha256=$PlanSha256; attemptConsumed=$true; process=$exitObservation; gates=$gates; finishedUtc=[datetime]::UtcNow}
    Write-Record (Join-Path $evidence 'postflight.json') $result
    if (!$passed) { throw 'PROTECTED_ADOPTION_POSTFLIGHT_FAILED' }
    return $result
} finally {
    if ($database) { $database.Dispose() }
    if ($watch) { $watch.Dispose() }
    if ($installerHandle) { $installerHandle.Dispose() }
    if ($nodeHandle) { $nodeHandle.Dispose() }
    if ($planHandle) { $planHandle.Dispose() }
}
