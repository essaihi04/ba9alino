# Ba9alino — coffre local : télécharge chaque nuit la dernière sauvegarde de la
# base depuis le serveur et la garde sur ce PC (30 nuits + 12 mois).
# Lancé par la tâche planifiée « Ba9alino Coffre ». Journal : coffre.log
param(
  [string]$Coffre = "$env:USERPROFILE\Ba9alino-Coffre",
  [string]$Key = "$env:USERPROFILE\.ssh\ba9alino_vps_deploy",
  [string]$Server = 'root@87.106.246.77'
)
$ErrorActionPreference = 'Stop'
$daily = Join-Path $Coffre 'nuits'
$monthly = Join-Path $Coffre 'mois'
New-Item -ItemType Directory -Force $daily, $monthly | Out-Null
$log = Join-Path $Coffre 'coffre.log'
function Write-Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m" | Out-File -Append -Encoding utf8 $log }

$ssh = @('-i', $Key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=30', '-o', 'StrictHostKeyChecking=accept-new')
try {
  # Nom réel de la dernière copie (ex. ba9alino_20261212.dump)
  $remote = (& ssh @ssh $Server 'readlink -f /root/backups/nightly/latest.dump').Trim()
  if ($LASTEXITCODE -ne 0 -or -not $remote) { throw "serveur injoignable" }
  $name = Split-Path $remote -Leaf
  $dest = Join-Path $daily $name
  $expected = (& ssh @ssh $Server "cat '$remote.sha256'").Trim()

  if ((Test-Path $dest) -and ((Get-FileHash $dest -Algorithm SHA256).Hash -ieq $expected)) {
    Write-Log "déjà présent : $name"
  } else {
    $part = "$dest.part"
    $ok = $false
    for ($i = 1; $i -le 3 -and -not $ok; $i++) {
      & scp @ssh "${Server}:$remote" $part
      if ($LASTEXITCODE -eq 0 -and (Get-FileHash $part -Algorithm SHA256).Hash -ieq $expected) { $ok = $true }
      else { Write-Log "essai $i échoué pour $name"; Start-Sleep -Seconds 60 }
    }
    if (-not $ok) { Remove-Item -Force $part -ErrorAction SilentlyContinue; throw "téléchargement non vérifié" }
    Move-Item -Force $part $dest
    Write-Log "OK $name ($([math]::Round((Get-Item $dest).Length / 1MB, 1)) Mo, empreinte vérifiée)"
  }

  # Copie du mois (première copie de chaque mois)
  $month = $name -replace '^ba9alino_(\d{6})\d{2}\.dump$', '$1'
  if (-not (Get-ChildItem $monthly -Filter "ba9alino_$month*.dump" -ErrorAction SilentlyContinue)) {
    Copy-Item $dest $monthly
  }

  # Rotation : 30 nuits, 12 mois
  Get-ChildItem $daily -Filter 'ba9alino_*.dump' | Sort-Object Name -Descending | Select-Object -Skip 30 | Remove-Item -Force
  Get-ChildItem $monthly -Filter 'ba9alino_*.dump' | Sort-Object Name -Descending | Select-Object -Skip 12 | Remove-Item -Force
} catch {
  Write-Log "ERREUR : $($_.Exception.Message)"
  exit 1
}
