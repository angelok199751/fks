"""Караоке-плеер — настольное приложение.

Открывает интерфейс плеера в собственном окне (pywebview + WebView2),
как редактор, а не во вкладке браузера. Внутри поднимается локальный
сервер на фиксированном порту 8765: он нужен, чтобы работал микрофон
(защищённый контекст http://127.0.0.1) и чтобы песни из библиотеки
оставались на месте между запусками.

Запуск с флагом --stop мягко останавливает уже работающий плеер
(используется установщиком и деинсталлятором).
"""
from __future__ import annotations

import ctypes
import os
import sys
import threading
import time
import traceback
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 8765
BASE_URL = f"http://127.0.0.1:{PORT}"
WINDOW_TITLE = "Караоке-плеер"

_shutdown = threading.Event()


def app_dir() -> Path:
    """Папка с файлами интерфейса: в сборке PyInstaller — _internal/app."""
    base = getattr(sys, "_MEIPASS", None)
    if base:
        return Path(base) / "app"
    return Path(__file__).resolve().parent / "app"


APP_DIR = app_dir()


def data_dir() -> Path:
    root = Path(os.environ.get("LOCALAPPDATA") or Path.home())
    path = root / "KaraokePlayer"
    path.mkdir(parents=True, exist_ok=True)
    return path


def log_error(message: str) -> None:
    try:
        with (data_dir() / "player.log").open("a", encoding="utf-8") as fh:
            fh.write(time.strftime("%Y-%m-%d %H:%M:%S ") + message + "\n")
    except Exception:
        pass


def message_box(text: str) -> None:
    try:
        ctypes.windll.user32.MessageBoxW(None, text, WINDOW_TITLE, 0x40)
    except Exception:
        pass


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def do_POST(self) -> None:  # noqa: N802 (так требует http.server)
        if self.path == "/__shutdown":
            self.send_response(204)
            self.end_headers()
            _shutdown.set()
        else:
            self.send_error(404)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        super().end_headers()

    def log_message(self, *args) -> None:
        pass  # тихий лог


def player_running() -> bool:
    try:
        with urllib.request.urlopen(f"{BASE_URL}/index.html", timeout=2) as resp:
            body = resp.read(6000).decode("utf-8", "ignore")
        return "Библиотека песен" in body
    except Exception:
        return False


def request_shutdown() -> bool:
    req = urllib.request.Request(f"{BASE_URL}/__shutdown", method="POST", data=b"")
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status not in (200, 204):
                return False
    except Exception:
        return False

    deadline = time.time() + 8
    while time.time() < deadline:
        try:
            urllib.request.urlopen(f"{BASE_URL}/index.html", timeout=0.5).close()
        except Exception:
            return True
        time.sleep(0.1)
    return False


def focus_existing_window() -> bool:
    """Поднять уже открытое окно плеера (второй запуск ярлыка)."""
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, WINDOW_TITLE)
        if hwnd:
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
            return True
    except Exception:
        pass
    return False


class _PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", ctypes.c_ulong),
        ("cntUsage", ctypes.c_ulong),
        ("th32ProcessID", ctypes.c_ulong),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", ctypes.c_ulong),
        ("cntThreads", ctypes.c_ulong),
        ("th32ParentProcessID", ctypes.c_ulong),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", ctypes.c_ulong),
        ("szExeFile", ctypes.c_wchar * 260),
    ]


def _process_exe_path(pid: int) -> str | None:
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None
    try:
        size = ctypes.c_ulong(32768)
        buffer = ctypes.create_unicode_buffer(size.value)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return buffer.value
        return None
    finally:
        kernel32.CloseHandle(handle)


def count_other_instances() -> int:
    """Сколько ещё запущено процессов с тем же exe, что и у нас."""
    TH32CS_SNAPPROCESS = 0x00000002
    kernel32 = ctypes.windll.kernel32
    own_pid = os.getpid()
    own_exe = os.path.normcase(os.path.abspath(sys.executable))
    count = 0
    snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snapshot == ctypes.c_void_p(-1).value:
        return 0
    entry = _PROCESSENTRY32W()
    entry.dwSize = ctypes.sizeof(entry)
    try:
        ok = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while ok:
            pid = int(entry.th32ProcessID)
            if pid != own_pid:
                path = _process_exe_path(pid)
                if path and os.path.normcase(os.path.abspath(path)) == own_exe:
                    count += 1
            ok = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snapshot)
    return count


def wait_other_instances_exit(timeout: float = 15.0) -> None:
    """Дождаться выхода уже запущенного плеера.

    Нужно установщику и деинсталлятору: пока процесс жив, его DLL заняты
    и файлы нельзя заменить или удалить.
    """
    deadline = time.time() + timeout
    while time.time() < deadline:
        if count_other_instances() == 0:
            return
        time.sleep(0.2)


def allow_microphone() -> None:
    """Разрешить микрофон в окне WebView2 без лишнего вопроса.

    Сайт на 127.0.0.1 и так защищённый, но WebView2 по умолчанию показывает
    диалог разрешения. Для локального плеера он не нужен: доступ включает
    только сам пользователь, когда нажимает песню.
    """
    try:
        from webview.platforms import edgechromium
        from Microsoft.Web.WebView2.Core import (
            CoreWebView2PermissionKind,
            CoreWebView2PermissionState,
        )
    except Exception as exc:  # например, не Windows — просто без автодоступа
        log_error(f"mic permission hook unavailable: {exc}")
        return

    def on_permission(sender, args):
        try:
            if args.PermissionKind == CoreWebView2PermissionKind.Microphone:
                args.State = CoreWebView2PermissionState.Allow
                args.Handled = True
        except Exception:
            pass

    original = edgechromium.EdgeChrome.on_webview_ready

    def patched(self, sender, args):
        original(self, sender, args)
        try:
            sender.CoreWebView2.PermissionRequested += on_permission
        except Exception as exc:
            log_error(f"mic permission hook failed: {exc}")

    edgechromium.EdgeChrome.on_webview_ready = patched


def run_window() -> int:
    try:
        import webview
    except Exception as exc:
        log_error("pywebview import failed:\n" + traceback.format_exc())
        message_box(
            "Не удалось открыть окно плеера: не найден компонент WebView2.\n\n"
            "Установите «Microsoft Edge WebView2 Runtime» с сайта Microsoft "
            "и запустите плеер снова."
        )
        return 1

    allow_microphone()

    window = webview.create_window(
        WINDOW_TITLE,
        f"{BASE_URL}/index.html",
        width=1280,
        height=840,
        min_size=(1000, 680),
        background_color="#0a0c12",
    )

    def watch_shutdown() -> None:
        # Команда --stop (установщик/деинсталлятор) или запрос /__shutdown
        # должны закрыть окно, иначе процесс останется висеть.
        _shutdown.wait()
        try:
            window.destroy()
        except Exception:
            pass

    threading.Thread(target=watch_shutdown, daemon=True).start()

    storage = data_dir() / "webview"
    try:
        storage.mkdir(parents=True, exist_ok=True)
        # private_mode=False + storage_path: библиотека песен переживает перезапуск.
        webview.start(private_mode=False, storage_path=str(storage))
    except Exception:
        log_error("webview.start failed:\n" + traceback.format_exc())
        message_box(
            "Не удалось открыть окно плеера.\n\n"
            "Похоже, не установлен компонент «Microsoft Edge WebView2 Runtime». "
            "Установите его с сайта Microsoft и попробуйте снова."
        )
        return 1
    return 0


def main() -> int:
    if "--stop" in sys.argv:
        request_shutdown()
        wait_other_instances_exit()
        return 0

    if player_running():
        focus_existing_window()
        return 0

    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        # Сервер мог только что подняться в другом экземпляре.
        if player_running() or focus_existing_window():
            return 0
        message_box(
            "Не удалось запустить плеер: порт 8765 занят другой программой.\n"
            "Закройте её и попробуйте снова."
        )
        return 1

    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        return run_window()
    finally:
        server.shutdown()


if __name__ == "__main__":
    sys.exit(main())
