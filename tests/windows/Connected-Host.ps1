# NW-ScriptId: ps-hierarchy-native-connected-host
# NW-Revision: 1
param([Parameter(Mandatory)][string]$SpecPath)
$ErrorActionPreference='Stop'
$Spec=Get-Content -LiteralPath $SpecPath -Raw|ConvertFrom-Json
$Self=[Diagnostics.Process]::GetCurrentProcess()
$Identity=[ordered]@{pid=$PID;exe=$Self.MainModule.FileName;startedUtc=$Self.StartTime.ToUniversalTime().ToString('o')}
if($Identity.exe -ine $Spec.exe -or (Get-FileHash -LiteralPath $Spec.launcher -Algorithm SHA256).Hash -ine $Spec.launcherSha256){
    throw 'Host executable or launcher identity mismatch.'
}
# -NoExit reaches prompt even when native Ctrl+C interrupts the launcher pipeline.
# The prompt exposes a run-specific idle witness; the native helper only types exit.
$global:HierarchyAcceptanceHost=[pscustomobject]@{Spec=$Spec;Identity=$Identity}
function global:prompt {
    $State=$global:HierarchyAcceptanceHost
    $Idle=[ordered]@{runId=$State.Spec.runId;cycleId=$State.Spec.cycleId;identity=$State.Identity;state='idle';prompt=$State.Spec.idlePrompt}
    if(-not(Test-Path -LiteralPath $State.Spec.idlePath)){
        [IO.File]::WriteAllText($State.Spec.idlePath,($Idle|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
    }
    # A real idle prompt permits only the driver's fixed, console-scoped exit input.
    # No release command channel, arbitrary eval, or terminal/container close.
    return $State.Spec.idlePrompt
}
& $Spec.launcher
