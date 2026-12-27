#requires -Version 7.4
# NW-ScriptId: ps-20261206-hb-adoption-host
# NW-Revision: 0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Idle','Registration')][string]$Check,
    [Parameter(Mandatory)][string]$PlanPath
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'WINDOWS_REQUIRED' }
$plan = Get-Content -LiteralPath $PlanPath -Raw | ConvertFrom-Json
$window = $plan.protectedWindow
$ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
if ($env:COMPUTERNAME -ine $window.host -or $ownerSid -cne $window.ownerSid -or $session -ne $window.sessionId -or $session -eq 0) {
    throw 'APPROVED_USER_SESSION_OR_HOST_CHANGED'
}
if ($Check -eq 'Idle') {
    $installerName = [IO.Path]::GetFileName($plan.installer)
    $sawThisProcess = $false
    foreach ($process in Get-CimInstance -ClassName Win32_Process -ErrorAction Stop) {
        if ($process.ProcessId -eq $PID) { $sawThisProcess = $true; continue }
        if ($process.Name -ieq 'hierarchy-board.exe' -or $process.Name -ilike 'hierarchy-node*.exe' -or $process.Name -ieq $installerName) {
            return $false
        }
        if ($process.Name -in @('node.exe','pwsh.exe','powershell.exe')) {
            if ([string]::IsNullOrWhiteSpace($process.CommandLine)) { return $false }
            if ($process.CommandLine -match '(?i)operator\.mjs.+verify-install|Invoke-ProtectedAdoptionWindow\.ps1|hierarchy.?board.+(?:server|mcp)\.mjs|hb\d+-protected-adoption\.ps1' -or
                $process.CommandLine.Contains($plan.workspace,[StringComparison]::OrdinalIgnoreCase) -or
                $process.CommandLine.Contains($plan.installDir,[StringComparison]::OrdinalIgnoreCase)) { return $false }
        }
    }
    return $sawThisProcess
}
$uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$entries = @(foreach ($key in Get-ChildItem -LiteralPath $uninstall) {
    if ($key.GetValue('DisplayName') -ieq 'Hierarchy Board') { Get-ItemProperty -LiteralPath $key.PSPath }
})
if ($entries.Count -ne 1) { return $false }
$entry = $entries[0]
if ($entry.PSPath -ine $window.registryPath -or $entry.InstallLocation.Trim().Trim('"') -ine $plan.installDir) { return $false }
if ($entry.DisplayIcon -notmatch '^\s*(?:"([^"]+)"|([^,]+?))(?:,\s*-?\d+)?\s*$') { return $false }
$icon = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
return ([IO.Path]::GetFullPath($icon) -ieq (Join-Path $plan.installDir 'hierarchy-board.exe'))
