# Publica release do RotaSuite a partir da main. Chamado em background pelo hook pre-push.
# Roda inteiro em prioridade baixa (herdada do processo pai) para nao travar maquinas fracas.
# Arquivo deliberadamente sem acentos: PowerShell 5.1 le .ps1 sem BOM como ANSI.
param(
    [Parameter(Mandatory=$true)][string]$Versao,
    [Parameter(Mandatory=$true)][string]$Commit,
    [switch]$DryRun
)
# PS 5.1: stderr de comando nativo (qualquer linha do git, ex. "Preparing
# worktree") vira ErrorRecord e com 'Stop' mata o script na 1a linha de
# progresso. 'Continue' + checagens explicitas abaixo.
$ErrorActionPreference = 'Continue'
$Log = "$env:USERPROFILE\publicar-rotasuite.log"
$MainDir = 'C:\Rota Smart'
$ReleaseDir = 'C:\worktree-release'
function Log($m) { ("{0} [v{1}] {2}" -f (Get-Date -Format s), $Versao, $m) | Out-File -Append -Encoding utf8 $Log }

try {
    Log "=== inicio (commit $Commit) ==="
    $tmp = Join-Path $env:TEMP ("rotasuite-build-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))

    # 1. worktree temporaria no commit exato da main empurrada
    # --force: o commit empurrado costuma ser o HEAD da main worktree
    git -C $MainDir worktree add --force --detach $tmp $Commit 2>&1 | Out-Null
    if (-not (Test-Path $tmp)) { throw "worktree temporaria nao criou ($tmp)" }
    Log "worktree temporaria: $tmp"

    # 2. exe rodando bloqueia o build
    Start-Process taskkill -ArgumentList '/T','/F','/IM','rotasuite.exe' -WindowStyle Hidden -ErrorAction SilentlyContinue
    Log "taskkill rotasuite enviado"

    # 3. build (pesado, mas em prioridade baixa herdada)
    if (-not $DryRun) {
        # worktree novo nao tem node_modules (gitignored): sem isso o wails
        # falha e o exe VELHO commitado fica na arvore (regressao de release)
        Push-Location (Join-Path $tmp 'frontend')
        & npm install --no-audit --no-fund 2>&1 | ForEach-Object { Log "npm: $_" }
        $npmOk = ($LASTEXITCODE -eq 0)
        Pop-Location
        if (-not $npmOk) { throw "npm install falhou" }

        Remove-Item (Join-Path $tmp 'build\bin\rotasuite.exe') -Force -ErrorAction SilentlyContinue
        Push-Location $tmp
        & wails build -clean -trimpath 2>&1 | ForEach-Object { Log "build: $_" }
        $buildOk = ($LASTEXITCODE -eq 0)
        Pop-Location
        if (-not $buildOk) { throw "wails build falhou" }
        $exe = Join-Path $tmp 'build\bin\rotasuite.exe'
        if (-not (Test-Path $exe)) { throw "build nao gerou o exe" }
        Log ("exe gerado: " + (Get-Item $exe).Length + " bytes")
    } else {
        $exe = Join-Path $tmp 'build\bin\rotasuite.exe'
        Log "DRY-RUN: build pulado"
    }

    # 4. zip (exe + LEIA-ME) via python; zip nao existe no Git Bash
    $zip = Join-Path $tmp 'rota-suite.zip'
    $leia = Join-Path $tmp 'LEIA-ME.txt'
    if (-not $DryRun) {
        $py = @"
import zipfile, hashlib, sys
exe, leia, destino = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(destino, 'w', zipfile.ZIP_DEFLATED) as z:
    z.write(exe, 'rotasuite.exe')
    z.write(leia, 'LEIA-ME.txt')
with zipfile.ZipFile(destino) as z:
    dentro = hashlib.md5(z.read('rotasuite.exe')).hexdigest()
fora = hashlib.md5(open(exe,'rb').read()).hexdigest()
assert dentro == fora, 'zip corrompido'
print('zip ok', dentro)
"@
        $pyFile = Join-Path $tmp 'fazzip.py'
        Set-Content -Encoding ascii $pyFile $py
        $out = & python $pyFile $exe $leia $zip
        Log "zip: $out"
    } else { Log "DRY-RUN: zip pulado" }

    # 5. release worktree precisa estar limpa (outra sessao pode estar nela)
    $st = git -C $ReleaseDir status --porcelain --untracked-files=no
    if ($st) { throw ("worktree release suja (" + $ReleaseDir + "): " + ($st -join "; ")) }

    if (-not $DryRun) {
        Copy-Item $exe (Join-Path $ReleaseDir 'rotasuite.exe') -Force
        Copy-Item $exe (Join-Path $ReleaseDir ("rotasuite-" + $Versao + ".exe")) -Force
        Copy-Item $zip (Join-Path $ReleaseDir 'rota-suite.zip') -Force
        # Set-Content com -NoNewline falha em silencio no PS 5.1 (nao grava nada);
        # WriteAllText grava sem BOM e sem quebra de linha.
        [IO.File]::WriteAllText((Join-Path $ReleaseDir 'versao.txt'), $Versao)
        # So UM exe versionado na pasta: os exes de releases anteriores saem
        # (acumulavam ~20 MB por release). O update do app prefere o nome com
        # versao (anti-cache do CDN) e cai para rotasuite.exe se faltar — com
        # o ULTIMO sempre presente, nada quebra.
        Get-ChildItem (Join-Path $ReleaseDir 'rotasuite-*.exe') |
            Where-Object { $_.Name -ne ('rotasuite-' + $Versao + '.exe') } |
            ForEach-Object { git -C $ReleaseDir rm -q -f -- $_.Name 2>$null | Out-Null }
        git -C $ReleaseDir add -f rotasuite.exe ("rotasuite-" + $Versao + ".exe") rota-suite.zip versao.txt
        git -C $ReleaseDir commit -m ("v" + $Versao + ": publicacao automatica (main " + $Commit.Substring(0,7) + ")")
        Log "commit release feito"
    } else { Log "DRY-RUN: copia/commit pulados" }

    # 6. push da release
    if (-not $DryRun) {
        git -C $ReleaseDir push origin release 2>&1 | ForEach-Object { Log "push: $_" }
        Log "=== publicada v$Versao ==="
    }
}
catch {
    Log ("ERRO: " + ($_ | Out-String))
    exit 1
}
finally {
    if (Test-Path $tmp) { git -C $MainDir worktree remove --force $tmp 2>$null; Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
    Log "worktree temporaria removida"
}
