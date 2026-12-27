# NW-ScriptId: ps-hierarchy-native-connected-start
# NW-Revision: 2
param([Parameter(Mandatory)][string]$ConfigPath,[Parameter(Mandatory)][string]$OutputPath)
$ErrorActionPreference='Stop'
$Initial=Get-Content -LiteralPath $ConfigPath -Raw|ConvertFrom-Json
. $Initial.toolkitSessionScript
$Config=(Read-NwJson -Path $ConfigPath).Data
if(Test-Path -LiteralPath $OutputPath){throw 'Start receipt exists.'}
function Get-WindowsPathTokenVariants {
 param([Parameter(Mandatory)][string]$Path)
 $Resolved=[IO.Path]::GetFullPath($Path).TrimEnd([char[]]'\/')
 $Backslash=$Resolved.Replace('/','\')
 $Forward=$Backslash.Replace('\','/')
 @($Backslash,$Forward)|Select-Object -Unique
}
$HostScript=Join-Path $PSScriptRoot 'Connected-Host.ps1'
$Hosts=@(Get-NwOwnedProcess -CommandLineToken $HostScript|Where-Object {$_.ExecutablePath -eq $Config.pwshPath -and $_.ProcessId -ne $PID})
$ConnectedDataTokens=@(Get-WindowsPathTokenVariants -Path $Config.connectedData)
$Owned=@($ConnectedDataTokens|ForEach-Object {Get-NwOwnedProcess -CommandLineToken $_}|Where-Object {$_.ExecutablePath -eq $Config.nodePath}|Sort-Object ProcessId -Unique)
$Listeners=@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue|Where-Object LocalPort -eq $Config.connectedPort)
$Descriptor=Join-Path $Config.connectedData 'mcp-connection.json'
if($Hosts.Count -or $Owned.Count -or $Listeners.Count -or (Test-Path -LiteralPath $Descriptor)){
    throw 'Existing test host/runtime/listener/descriptor blocks launch; never adopt a user console.'
}
$SpecPath=$OutputPath+'.host-spec.private.json'
$Spec=[ordered]@{
    runId=$Config.runId;cycleId=[guid]::NewGuid().ToString();idlePrompt=('HB-TEST['+[guid]::NewGuid().ToString('N').Substring(0,12)+']> ')
    exe=$Config.pwshPath;launcher=$Config.connectedLauncher
    launcherSha256=(Get-FileHash -LiteralPath $Config.connectedLauncher -Algorithm SHA256).Hash
    hostScript=$HostScript;hostScriptSha256=(Get-FileHash -LiteralPath $HostScript -Algorithm SHA256).Hash
    idlePath=$OutputPath+'.idle.private.json'
}
foreach($Path in @($SpecPath,$Spec.idlePath)){if(Test-Path -LiteralPath $Path){throw 'Host control path already exists.'}}
$Spec|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $SpecPath -Encoding utf8
$Launched=Start-Process -FilePath $Config.pwshPath -ArgumentList @('-NoLogo','-NoProfile','-NoExit','-File',('"'+$HostScript+'"'),'-SpecPath',('"'+$SpecPath+'"')) -WorkingDirectory $Config.evidenceRoot -WindowStyle Normal -PassThru
$HostRecord=@(Get-NwOwnedProcess -CommandLineToken $SpecPath|Where-Object {$_.ProcessId -eq $Launched.Id -and $_.ExecutablePath -eq $Config.pwshPath})
if($HostRecord.Count -ne 1){throw 'Fresh test host identity unavailable; preserve the spec for diagnosis.'}
[ordered]@{runId=$Config.runId;specPath=$SpecPath;host=$HostRecord[0];normalConsole=$true;descriptorManuallyRemoved=$false}|
    ConvertTo-Json -Depth 10|Set-Content -LiteralPath $OutputPath -Encoding utf8
