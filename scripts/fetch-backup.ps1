# Copies the server's newest database backup to this Windows computer, for the day the server itself is gone.
#   powershell -File scripts\fetch-backup.ps1 -Server azureuser@1.2.3.4 -Key C:\Users\you\.ssh\key.pem
# It holds people's accounts, transcripts and voices, so keep the folder private and out of the project.
param(
  [Parameter(Mandatory)][string]$Server,
  [Parameter(Mandatory)][string]$Key,
  [string]$Folder = "$HOME\OnCue backups",
  [int]$Keep = 30
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Folder | Out-Null
$log = Join-Path $Folder 'log.txt'
function Write-Line([string]$text) { Add-Content $log "$(Get-Date -Format 'yyyy-MM-dd HH:mm') $text"; Write-Output $text }
function Invoke-Server([string]$command) {
  $answer = ssh -i $Key -o BatchMode=yes -o ConnectTimeout=20 $Server $command
  if ($LASTEXITCODE -ne 0) { throw "The server did not answer ($LASTEXITCODE)." }
  $answer
}
try {
  $name = Invoke-Server 'sudo ls -1 /var/backups/oncue | grep "^oncue-.*[.]sql[.]gz$" | sort | tail -n 1'
  if ($name -notmatch '^oncue-[\d-]+\.sql\.gz$') { throw 'There is no backup on the server yet.' }
  $target = Join-Path $Folder $name
  if (Test-Path $target) { Write-Line "$name is here already."; exit 0 }
  $expected = Invoke-Server "sudo sha256sum /var/backups/oncue/$name"
  # As text, because PowerShell changes anything else on its way through.
  $bytes = [Convert]::FromBase64String((Invoke-Server "sudo base64 -w0 /var/backups/oncue/$name"))
  [IO.File]::WriteAllBytes("$target.part", $bytes)
  if ((Get-FileHash "$target.part" -Algorithm SHA256).Hash -ne $expected.Split(' ')[0]) {
    Remove-Item "$target.part"
    throw "$name arrived damaged."
  }
  Move-Item "$target.part" $target
  Get-ChildItem $Folder -Filter 'oncue-*.sql.gz' | Sort-Object Name -Descending | Select-Object -Skip $Keep | Remove-Item
  Write-Line "Saved $name ($([math]::Ceiling($bytes.Length / 1KB)) KB)."
} catch {
  Write-Line "FAILED: $($_.Exception.Message)"
  exit 1
}
