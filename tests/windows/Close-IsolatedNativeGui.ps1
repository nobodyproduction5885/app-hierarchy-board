# NW-ScriptId: ps-hierarchy-isolated-native-normal-close
# NW-Revision: 0
# Sends only WM_CLOSE to the exact owned acceptance-only Tauri window.
# No taskkill/Stop-Process, force, registry, or production workspace operation.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ProcessId,
    [Parameter(Mandatory)][string]$ExpectedExe,
    [Parameter(Mandatory)][string]$ExpectedRunRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $IsWindows -or $PSVersionTable.PSVersion -lt [version]'7.4') {
    throw 'WINDOWS_POWERSHELL7_REQUIRED'
}
if (-not [IO.Path]::IsPathFullyQualified($ExpectedRunRoot) -or
    -not [IO.Path]::IsPathFullyQualified($ExpectedExe)) {
    throw 'FULLY_QUALIFIED_ACCEPTANCE_PATHS_REQUIRED'
}
$Run = [IO.Path]::GetFullPath($ExpectedRunRoot)
$Exe = [IO.Path]::GetFullPath($ExpectedExe)
$Rel = [IO.Path]::GetRelativePath($Run, $Exe)
if ($Rel -ine 'isolated-app\hierarchy-board.exe' -or
    $Run -notmatch '[\\/]Nobodyworld[\\/]Qualification[\\/]HierarchyBoard[\\/]native-isolated-[a-f0-9]{16}$') {
    throw 'ACCEPTANCE_ONLY_EXECUTABLE_REQUIRED'
}
$Process = Get-Process -Id $ProcessId -ErrorAction Stop
if ([string]::IsNullOrWhiteSpace($Process.Path) -or
    [IO.Path]::GetFullPath($Process.Path) -ine $Exe) {
    throw 'OWNED_EXECUTABLE_IDENTITY_MISMATCH'
}
if ($Process.MainWindowTitle -cne 'Hierarchy Board Native Acceptance' -or
    $Process.MainWindowHandle -eq [IntPtr]::Zero) {
    throw 'EXACT_ACCEPTANCE_WINDOW_NOT_FOUND'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NwHierarchyAcceptanceClose {
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr handle, StringBuilder buffer, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr handle, StringBuilder buffer, int size);
    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool PostMessage(IntPtr handle, uint msg, UIntPtr wParam, IntPtr lParam);
}
'@ -ErrorAction Stop
$Window = $Process.MainWindowHandle
[uint32]$WindowPid = 0
[void][NwHierarchyAcceptanceClose]::GetWindowThreadProcessId($Window,[ref]$WindowPid)
$Title = [Text.StringBuilder]::new(256)
$Class = [Text.StringBuilder]::new(256)
[void][NwHierarchyAcceptanceClose]::GetWindowText($Window,$Title,256)
[void][NwHierarchyAcceptanceClose]::GetClassName($Window,$Class,256)
if ($WindowPid -ne [uint32]$ProcessId -or
    $Title.ToString() -cne 'Hierarchy Board Native Acceptance' -or
    $Class.ToString() -cne 'Tauri Window') {
    throw 'TAURI_WINDOW_OWNER_TITLE_OR_CLASS_MISMATCH'
}
if (-not [NwHierarchyAcceptanceClose]::PostMessage($Window,0x0010,[UIntPtr]::Zero,[IntPtr]::Zero)) {
    throw 'OWNED_WM_CLOSE_REQUEST_FAILED'
}
Write-Output 'EXACT_OWNED_ACCEPTANCE_WINDOW_WM_CLOSE=REQUESTED'
