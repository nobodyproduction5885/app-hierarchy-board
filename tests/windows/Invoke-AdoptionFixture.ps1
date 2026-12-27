#requires -Version 7.4
# NW-ScriptId: ps-20261206-hb-adoption-fixture
# NW-Revision: 0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Directory, [Parameter(Mandatory)][string]$Scenario)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$entry = Join-Path $PSScriptRoot '../../scripts/Invoke-ProtectedAdoptionWindow.ps1'
$planPath = Join-Path $Directory 'fixture-plan.json'
$plan = Get-Content -LiteralPath $planPath -Raw | ConvertFrom-Json -AsHashtable
$workspace = $plan.workspace
$baseline = & $entry -CaptureWorkspace $workspace -WitnessPath (Join-Path $Directory 'baseline.sqlite') -CheckIdle { $true }
$hostEntry = Join-Path $PSScriptRoot '../../scripts/Test-ProtectedAdoptionHost.ps1'
$plan.protectedWindow.host = $env:COMPUTERNAME
$plan.protectedWindow.ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$plan.protectedWindow.sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
$plan.protectedWindow.registryPath = 'fixture-hkcu-uninstall'
$plan.protectedWindow.workspaceFileId = $baseline.fileId
$plan.protectedWindow.workspaceFileSha256 = $baseline.sha256
$hold = $null
$state = @{registrations=0}
switch ($Scenario) {
    'existing-writer' { $hold = [IO.File]::Open($workspace,'Open','ReadWrite','ReadWrite') }
    'journal' { [IO.File]::WriteAllText("$workspace-journal",'pending') }
    'wal' { [IO.File]::WriteAllText("$workspace-wal",'pending') }
    'shm' { [IO.File]::WriteAllText("$workspace-shm",'pending') }
    'descriptor' { [IO.File]::WriteAllText((Join-Path (Split-Path $workspace) 'mcp-connection.json'),'fixture') }
    'baseline-changed' {
        & $plan.protectedWindow.node -e "const d=new(require('node:sqlite').DatabaseSync)(process.argv[1]);const s=JSON.parse(d.prepare('select payload from workspace where id=1').get().payload);s.sequence++;d.prepare('update workspace set payload=? where id=1').run(JSON.stringify(s));d.close()" $workspace
        if ($LASTEXITCODE) { throw 'Fixture writer failed' }
    }
}
$plan | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $planPath
$parameters = @{
    PlanPath=$planPath; PlanSha256=(Get-FileHash -LiteralPath $planPath).Hash
    CheckIdle={
        # Supply only fixture process records to the production classifier.
        function Get-CimInstance {
            [CmdletBinding()] param([string]$ClassName)
            if ($ClassName -ne 'Win32_Process') { throw 'Unexpected process query' }
            if ($Scenario -eq 'unknown-provider') { return }
            [pscustomobject]@{ProcessId=$PID;Name='pwsh.exe';CommandLine='own fixture controller'}
            if ($Scenario -eq 'running') { [pscustomobject]@{ProcessId=-1;Name='hierarchy-node.exe';CommandLine='fixture'} }
            if ($Scenario -eq 'ambiguous') { [pscustomobject]@{ProcessId=-1;Name='node.exe';CommandLine=$null} }
        }
        & $hostEntry -Check Idle -PlanPath $planPath
    }
    CheckRegistration={
        $state.registrations++
        if ($Scenario -eq 'race' -and $state.registrations -eq 1) {
            $barrier = $env:HIERARCHY_ADOPTION_RACE_ROOT
            [IO.File]::WriteAllText((Join-Path $barrier "$PID.ready"),'ready')
            $deadline = [datetime]::UtcNow.AddSeconds(15)
            while ([IO.Directory]::GetFiles($barrier,'*.ready').Count -ne 2) {
                if ([datetime]::UtcNow -gt $deadline) { throw 'Second fixture did not reach preflight' }
                Start-Sleep -Milliseconds 25
            }
        }
        if ($Scenario -eq 'postflight-change' -and $state.registrations -eq 2) {
            [IO.File]::WriteAllText("$workspace-journal", 'transient')
            [IO.File]::Delete("$workspace-journal")
        }
        function Get-ChildItem {
            param([string]$LiteralPath)
            if ($LiteralPath -notlike 'HKCU:*Uninstall') { throw 'Unexpected registration query' }
            $key = [pscustomobject]@{PSPath='fixture-hkcu-uninstall'}
            $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($Name) if ($Name -eq 'DisplayName') { 'Hierarchy Board' } }
            $key
            if ($Scenario -eq 'registry-ambiguous') { $key }
        }
        function Get-ItemProperty {
            param([string]$LiteralPath)
            if ($LiteralPath -cne 'fixture-hkcu-uninstall') { throw 'Unexpected registration path' }
            return [pscustomobject]@{PSPath=$LiteralPath;InstallLocation=$plan.installDir;DisplayIcon=(Join-Path $plan.installDir 'hierarchy-board.exe')}
        }
        & $hostEntry -Check Registration -PlanPath $planPath
    }
    StartAttempt={
        param($Candidate)
        if ($Candidate -cne $plan.installer) { throw 'Fixture path mismatch' }
        if ($Scenario -eq 'unknown-exit') { throw 'No process handle returned' }
        $info = [Diagnostics.ProcessStartInfo]::new($plan.protectedWindow.node)
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        foreach ($arg in @((Join-Path $PSScriptRoot 'adoption-competitor.mjs'),$Directory,$Scenario)) { $info.ArgumentList.Add($arg) }
        return [Diagnostics.Process]::Start($info)
    }
}
foreach ($callback in @('CheckIdle','CheckRegistration','StartAttempt')) {
    $parameters[$callback] = $parameters[$callback].GetNewClosure()
}
$result = @{}
try { $null = & $entry @parameters; $result.refused=$false }
catch {
    $result.reason=$_.Exception.Message
    $result.refused=$result.reason -cne 'PROTECTED_ADOPTION_POSTFLIGHT_FAILED'
}
finally { if ($hold) { $hold.Dispose() } }
if ($Scenario -eq 'repeat') {
    $fresh = Join-Path $Directory 'second-evidence'
    $null = New-Item -ItemType Directory -Path $fresh
    $plan.protectedWindow.evidenceDirectory = $fresh
    $second = Join-Path $Directory 'second-plan.json'
    $plan | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $second
    $parameters.PlanPath=$second
    $parameters.PlanSha256=(Get-FileHash -LiteralPath $second).Hash
    try { $null = & $entry @parameters; throw 'Replay unexpectedly admitted' }
    catch { $result.repeatReason=$_.Exception.Message }
}
$result | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Directory 'fixture-result.json')
if ($result.refused -and $Scenario -notin @('running','ambiguous','existing-writer','journal','wal','shm','descriptor','baseline-changed','registry-ambiguous','unknown-provider','race')) {
    throw $result.reason
}
