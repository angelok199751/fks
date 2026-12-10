# -*- mode: python ; coding: utf-8 -*-
# PyInstaller onedir: караоке-плеер в собственном окне (pywebview + WebView2).
# Собирается скриптом build-player.ps1. Папка с интерфейсом — «каравока - браузер».
from pathlib import Path
from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH).resolve()
APP = ROOT / "app"

datas, binaries, hiddenimports = [], [], []
for pkg in ("webview", "pythonnet", "clr_loader"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

datas += [(str(APP), "app")]

hiddenimports += [
    "webview.platforms.winforms",
    "webview.platforms.edgechromium",
    "clr",
]

a = Analysis(
    [str(ROOT / "player_app.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "matplotlib", "IPython", "pytest", "PySide6"],
)

pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="KaraokePlayer",
    console=False,
    upx=False,
    icon=str(ROOT.parent / "player.ico"),
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="KaraokePlayer",
)
