# Собирает настольное приложение караоке-плеера, установщик и портативный архив.
# Запуск: правый клик по файлу -> «Выполнить с помощью PowerShell».
# Нужны: виртуальное окружение редактора (PyInstaller + pywebview) и Inno Setup 6.

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
$site = Split-Path (Split-Path $here -Parent) -Parent
$repo = Split-Path $site -Parent
$app = Join-Path $repo 'каравока - браузер'
$venvPy = Join-Path $repo 'каравока - утилита\karaokesystem1\.venv\Scripts\python.exe'
$downloads = Join-Path $site 'downloads'
$work = Join-Path $env:TEMP 'opencode\karaoke-player-build'
$dist = Join-Path $work 'desktop-dist\KaraokePlayer'
$desktop = Join-Path $here 'desktop'
$appFiles = Join-Path $desktop 'app'

if (-not (Test-Path $app)) { throw "Не найдена папка плеера: $app" }
if (-not (Test-Path $venvPy)) { throw "Не найдено окружение редактора: $venvPy" }
New-Item -ItemType Directory -Force -Path $work, $downloads | Out-Null

# 1. Копируем интерфейс плеера рядом со спекой.
New-Item -ItemType Directory -Force -Path $appFiles, (Join-Path $appFiles 'vendor') | Out-Null
foreach ($f in 'index.html', 'script.js', 'style.css') {
    Copy-Item (Join-Path $app $f) $appFiles -Force
}
Copy-Item (Join-Path $app 'vendor\jszip.min.js') (Join-Path $appFiles 'vendor') -Force

# 2. PyInstaller: KaraokePlayer.exe + _internal (Python и WebView2 внутри).
Write-Host 'Собираю приложение (PyInstaller)...'
& $venvPy -m PyInstaller --noconfirm --clean `
    --distpath (Join-Path $work 'desktop-dist') `
    --workpath (Join-Path $work 'desktop-build') `
    (Join-Path $desktop 'KaraokePlayer.spec')
if ($LASTEXITCODE -ne 0) { throw "PyInstaller завершился с кодом $LASTEXITCODE" }
if (-not (Test-Path (Join-Path $dist 'KaraokePlayer.exe'))) {
    throw 'Не найден KaraokePlayer.exe после сборки'
}

# 3. Портативный архив — папка приложения целиком.
$zip = Join-Path $downloads 'KaraokePlayer.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $dist '*') -DestinationPath $zip -CompressionLevel Optimal
Write-Host "Готово: $zip"

# 4. Установщик.
$iscc = @(
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $iscc) {
    Write-Warning 'Inno Setup 6 не найден — установщик не собран, но приложение и архив готовы.'
    return
}

Write-Host 'Собираю установщик...'
& $iscc "/DSourceDir=$dist" "/DOutDir=$downloads" (Join-Path $here 'KaraokePlayer.iss')
if ($LASTEXITCODE -ne 0) { throw "ISCC завершился с кодом $LASTEXITCODE" }
Write-Host "Готово: $(Join-Path $downloads 'KaraokePlayerSetup.exe')"
