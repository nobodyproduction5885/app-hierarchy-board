# NW-ScriptId: ps-hierarchy-native-acceptance
# NW-Revision: 2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ConfigPath,
    [ValidateSet('all','native','connected')][string]$Mode='all'
)
$ErrorActionPreference='Stop'
$RepoPath=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$Initial=Get-Content -LiteralPath $ConfigPath -Raw|ConvertFrom-Json
if((Get-FileHash -LiteralPath $Initial.toolkitSessionScript -Algorithm SHA256).Hash -ine $Initial.toolkitSessionScriptSha256){
    throw 'Reviewed toolkit session script identity mismatch.'
}
# This owner-reviewed private script verifies current guidance and imports the exact
# accepted manifest once in this fresh process. It is not checked into this project.
. $Initial.toolkitSessionScript
$Module=Get-Module Nobodyworld.DevTools
if(-not $Module -or $Module.Version -ne [version]'0.7.0' -or $Module.Guid -ne [guid]'a71410da-d502-44a1-9939-432d51e9f0fd'){
    throw 'The explicitly accepted toolkit runtime is required.'
}
$Config=(Read-NwJson -Path $ConfigPath).Data
$State=Get-NwRepoState -Path $RepoPath -IncludeFiles
Assert-NwRepoState -InputObject $State -ExpectedHead $Config.harnessExpectedHead -RequireRepository -RequireClean -ForbidConflicts -ThrowOnFailure|Out-Null

function Assert-PrivatePath([string]$Path) {
    if(-not [IO.Path]::IsPathFullyQualified($Path)){throw 'All configuration paths must be absolute.'}
    $Cursor=[IO.Path]::GetFullPath($Path)
    while($Cursor) {
        if(Test-Path -LiteralPath (Join-Path $Cursor '.git')){throw 'Private evidence/config/export must be outside Git checkouts.'}
        $Parent=Split-Path -Parent $Cursor
        if($Parent -eq $Cursor){break}
        $Cursor=$Parent
    }
}
foreach($Key in @('evidenceRoot','exportPath')){Assert-PrivatePath $Config[$Key]}
Assert-PrivatePath ([IO.Path]::GetFullPath($ConfigPath))
if($Config.preserveExistingBoards -ne $true){throw 'Explicit preserveExistingBoards=true is required.'}
if($Config.runId -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'){throw 'A bounded explicit runId is required.'}
if(-not $Config.nativeBoardName -or $Config.nativeBoardName.Length -gt 240){throw 'A unique disposable nativeBoardName is required.'}
foreach($Key in @('pythonPath','pwshPath','appPath','companionPath','desktopLauncher','importPath','connectedLauncher','nodePath')){
    if(-not [IO.Path]::IsPathFullyQualified($Config[$Key]) -or -not(Test-Path -LiteralPath $Config[$Key] -PathType Leaf)){throw "Missing explicit file: $Key"}
}
foreach($Key in @('desktopData','webViewData','connectedData')){
    if(-not [IO.Path]::IsPathFullyQualified($Config[$Key])){throw "Expected an absolute data path: $Key"}
}
if($Config.candidate.installedExeSha256 -cnotmatch '^[A-Fa-f0-9]{64}$' -or
   (Get-FileHash -LiteralPath $Config.appPath -Algorithm SHA256).Hash -ine $Config.candidate.installedExeSha256){
    throw 'Installed application identity mismatch. No application input was sent.'
}
if((Get-FileHash -LiteralPath $Config.companionPath -Algorithm SHA256).Hash -ine $Config.candidate.companionSha256){
    throw 'Installed companion identity mismatch.'
}
if(Test-Path -LiteralPath $Config.exportPath){throw 'Export destination exists; choose a new disposable path.'}
if((Test-Path -LiteralPath $Config.evidenceRoot) -and @(Get-ChildItem -LiteralPath $Config.evidenceRoot -Force).Count){
    throw 'Evidence directory must be new or empty. Earlier receipts will not be overwritten.'
}
foreach($Script in @('Start-Acceptance.ps1','Observe-Ownership.ps1','Start-ConnectedConsole.ps1','Connected-Host.ps1')){
    $Syntax=Test-NwScript -Path (Join-Path $PSScriptRoot $Script)
    if(-not $Syntax.IsValid){$Syntax.Diagnostics|Out-String|Write-Error;throw 'Harness script syntax check failed.'}
}
$CompilerRoot=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
$Compiler=Join-Path $CompilerRoot 'csc.exe'
if(-not(Test-Path -LiteralPath $Compiler)){throw 'Built-in .NET Framework C# compiler is required.'}
New-Item -ItemType Directory -Path $Config.evidenceRoot -Force|Out-Null
$Source=Join-Path $PSScriptRoot 'NativeUi.cs'
$SourceHash=(Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
$Config.nativeHelper=Join-Path $Config.evidenceRoot ('NativeUi-'+$SourceHash.Substring(0,16)+'.exe')
$Arguments=@('/nologo','/target:exe',('/out:'+$Config.nativeHelper),
    '/reference:System.Core.dll','/reference:System.Web.Extensions.dll','/reference:System.Drawing.dll',
    ('/reference:'+(Join-Path $CompilerRoot 'WPF/UIAutomationClient.dll')),
    ('/reference:'+(Join-Path $CompilerRoot 'WPF/UIAutomationTypes.dll')),
    ('/reference:'+(Join-Path $CompilerRoot 'WPF/WindowsBase.dll')),$Source)
$Compile=Invoke-NwCli -FilePath $Compiler -ArgumentList $Arguments -WorkingDirectory $RepoPath -TimeoutSeconds 60
$Compile|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $Config.evidenceRoot 'compile.private.json') -Encoding utf8
if(-not $Compile.Succeeded){throw 'Native helper compilation failed; inspect the private compile receipt.'}
$ResolvedConfig=Join-Path $Config.evidenceRoot 'config.private.json'
$Config|ConvertTo-Json -Depth 10|Set-Content -LiteralPath $ResolvedConfig -Encoding utf8
$Sources=@(Get-ChildItem -LiteralPath $PSScriptRoot -File|Where-Object Extension -in @('.py','.cs','.ps1','.mjs')|
    ForEach-Object {[ordered]@{file=$_.Name;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}})
[ordered]@{
    capturedUtc=[DateTime]::UtcNow.ToString('o')
    harnessHead=$State.HeadSha
    harnessSources=$Sources
    helperSha256=(Get-FileHash -LiteralPath $Config.nativeHelper -Algorithm SHA256).Hash
    importSha256=(Get-FileHash -LiteralPath $Config.importPath -Algorithm SHA256).Hash
    desktopLauncherSha256=(Get-FileHash -LiteralPath $Config.desktopLauncher -Algorithm SHA256).Hash
    connectedLauncherSha256=(Get-FileHash -LiteralPath $Config.connectedLauncher -Algorithm SHA256).Hash
    toolkitSessionSha256=$Config.toolkitSessionScriptSha256
    candidate=$Config.candidate
}|ConvertTo-Json -Depth 10|Set-Content -LiteralPath (Join-Path $Config.evidenceRoot 'identity.private.json') -Encoding utf8
# Interactive GUI orchestration is deliberately not an Invoke-NwCli leaf:
# accepted 0.7.0 kills a timed-out CLI process tree, which could include the app.
# Native helper/observer calls have their own finite bounds; failures leave the app
# intact for diagnosis. No replacement process/timeout engine is introduced here.
$DriverArguments=@((Join-Path $PSScriptRoot 'acceptance.py'),'--config',$ResolvedConfig,'--mode',$Mode)
$Clock=[Diagnostics.Stopwatch]::StartNew()
$DriverExitCode=$null
try {
    & $Config.pythonPath @DriverArguments 1> (Join-Path $Config.evidenceRoot 'driver.stdout.private.log') 2> (Join-Path $Config.evidenceRoot 'driver.stderr.private.log')
    $DriverExitCode=$LASTEXITCODE
} finally {
    [ordered]@{exitCode=$DriverExitCode;durationMilliseconds=$Clock.ElapsedMilliseconds;forcedTreeTermination=$false}|
        ConvertTo-Json|Set-Content -LiteralPath (Join-Path $Config.evidenceRoot 'driver.private.json') -Encoding utf8
}
$ResultPath=Join-Path $Config.evidenceRoot 'acceptance.json'
if(Test-Path -LiteralPath $ResultPath){
    $Result=(Read-NwJson -Path $ResultPath).Data
    $Result.gates.GetEnumerator()|Sort-Object Name|ForEach-Object {
        [pscustomobject]@{Gate=$_.Key;Status=$_.Value.status}
    }|Format-Table -AutoSize
}
if($DriverExitCode -ne 0){throw 'Native acceptance failed; inspect the private result and receipts. No forced cleanup was performed.'}
