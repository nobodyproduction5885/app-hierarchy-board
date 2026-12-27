# NW-ScriptId: ps-hierarchy-native-ownership
# NW-Revision: 1
param([Parameter(Mandatory)][string]$ConfigPath,[Parameter(Mandatory)][ValidateSet('desktop','connected')][string]$Mode,[Parameter(Mandatory)][string]$OutputPath,[int]$ExpectedPort=0)
$ErrorActionPreference='Stop'
$Initial=Get-Content -LiteralPath $ConfigPath -Raw|ConvertFrom-Json
. $Initial.toolkitSessionScript
$Config=(Read-NwJson -Path $ConfigPath).Data
if(Test-Path -LiteralPath $OutputPath){throw 'Ownership receipt exists; refusing overwrite.'}
function Get-WindowsPathTokenVariants {
 param([Parameter(Mandatory)][string]$Path)
 $Resolved=[IO.Path]::GetFullPath($Path).TrimEnd([char[]]'\/')
 $Backslash=$Resolved.Replace('/','\')
 $Forward=$Backslash.Replace('\','/')
 @($Backslash,$Forward)|Select-Object -Unique
}
$DataPath=if($Mode -eq 'desktop'){$Config.desktopData}else{$Config.connectedData}
$DescriptorPath=Join-Path $DataPath 'mcp-connection.json'
$DescriptorPresent=Test-Path -LiteralPath $DescriptorPath
$Port=if($Mode -eq 'desktop'){$ExpectedPort}else{[int]$Config.connectedPort}
$Endpoint=$null;$Instance=$null
if($DescriptorPresent){
 $Descriptor=(Read-NwJson -Path $DescriptorPath -RequiredProperty endpoint,instanceId).Data
 $Endpoint=$Descriptor.endpoint;$Instance=$Descriptor.instanceId
 $Origin=[uri]$Endpoint
 if($Origin.Scheme -ne 'http' -or $Origin.Host -ne '127.0.0.1'){throw 'Unexpected runtime origin.'}
 $Port=$Origin.Port
}
$Owned=if($Mode -eq 'desktop'){
 @((Get-NwOwnedProcess -CommandLineToken (Split-Path -Parent $Config.appPath)|Where-Object {$_.ExecutablePath -in @($Config.appPath,$Config.companionPath)});(Get-NwOwnedProcess -CommandLineToken $Config.webViewData|Where-Object {$_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine.Contains('--webview-exe-name=hierarchy-board.exe')}))
}else{
 $Tokens=@(Get-WindowsPathTokenVariants -Path $DataPath)
 @($Tokens|ForEach-Object {Get-NwOwnedProcess -CommandLineToken $_}|Where-Object {$_.ExecutablePath -eq $Config.nodePath})
}
$Owned=@($Owned|Sort-Object ProcessId -Unique)
$Listeners=@(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue|Where-Object {$_.OwningProcess -in $Owned.ProcessId -or ($Port -gt 0 -and $_.LocalPort -eq $Port)}|Select-Object LocalAddress,LocalPort,OwningProcess)
$HostScript=Join-Path $PSScriptRoot 'Connected-Host.ps1'
$Hosts=@(Get-NwOwnedProcess -CommandLineToken $Config.evidenceRoot|Where-Object {
    $_.ExecutablePath -eq $Config.pwshPath -and $_.CommandLine.Contains($HostScript) -and $_.ProcessId -ne $PID
})
$Console=$null
if($Mode -eq 'connected' -and $Owned.Count -eq 1){
 $Parent=@(Get-NwOwnedProcess -ProcessId $Owned[0].ParentProcessId)
 if($Parent.Count -eq 1){
  # A PID lookup alone is diagnostic. Establish ownership using the launcher token.
  $Tokens=@($Config.connectedLauncher,$Config.connectedObservedLauncher,$HostScript)|Where-Object {$_}
  foreach($Token in $Tokens){
   $Matched=@(Get-NwOwnedProcess -CommandLineToken $Token|Where-Object {$_.ProcessId -eq $Parent[0].ProcessId -and $_.ExecutablePath -eq $Config.pwshPath})
   if($Matched.Count -eq 1){$Console=$Matched[0];break}
  }
 }
}
[ordered]@{capturedUtc=[DateTime]::UtcNow.ToString('o');mode=$Mode;descriptorPresent=$DescriptorPresent;endpoint=$Endpoint;instanceId=$Instance;port=$Port;owned=$Owned;listeners=$Listeners;console=$Console;hosts=$Hosts}|ConvertTo-Json -Depth 12|Set-Content -LiteralPath $OutputPath -Encoding utf8
