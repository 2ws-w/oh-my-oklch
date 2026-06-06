"""Python ↔ JavaScript bridge for oh-my-oklch.

Every public method on Bridge is callable from JS as:

    pywebview.api.method_name(arg1, arg2, ...)
"""

import atexit
import json
import ctypes
import os
import queue
import threading
import time
from ctypes import wintypes

import clr

clr.AddReference("System")
from System import Action

DEFAULT_WINDOW_WIDTH = 360
DEFAULT_WINDOW_HEIGHT = 550
MIN_WINDOW_WIDTH = 285
MIN_WINDOW_HEIGHT = 230
MAX_WINDOW_WIDTH = 500
MAX_WINDOW_HEIGHT = 750


def _to_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False)


def _parse_pick_hotkey(hotkey: str):
    text = (hotkey or "").strip()
    if not text:
        return "", 0, 0

    parts = [part.strip() for part in text.replace(" ", "").split("+") if part.strip()]
    if not parts:
        return "", 0, 0

    modifiers = 0
    key_token = None
    modifier_names = []
    for part in parts:
        lower = part.lower()
        if lower in ("ctrl", "control"):
            modifiers |= 0x0002
            if "Ctrl" not in modifier_names:
                modifier_names.append("Ctrl")
        elif lower == "alt":
            modifiers |= 0x0001
            if "Alt" not in modifier_names:
                modifier_names.append("Alt")
        elif lower == "shift":
            modifiers |= 0x0004
            if "Shift" not in modifier_names:
                modifier_names.append("Shift")
        else:
            if key_token is not None:
                raise ValueError("热键只能包含一个主按键。")
            key_token = part.upper()

    if not modifiers:
        raise ValueError("全局热键至少需要一个修饰键，例如 Ctrl+1。")
    if key_token is None:
        raise ValueError("请补充主按键，例如 Ctrl+1。")

    if len(key_token) == 1 and "A" <= key_token <= "Z":
        vk = ord(key_token)
    elif len(key_token) == 1 and "0" <= key_token <= "9":
        vk = ord(key_token)
    elif key_token.startswith("F") and key_token[1:].isdigit():
        fn = int(key_token[1:])
        if 1 <= fn <= 24:
            vk = 0x70 + fn - 1
        else:
            raise ValueError("功能键只支持 F1 到 F24。")
    else:
        raise ValueError("仅支持 A-Z、0-9、F1-F24 作为主按键。")

    return "+".join(modifier_names + [key_token]), modifiers, vk


class GlobalHotkeyManager:
    HOTKEY_ID = 1
    WM_HOTKEY = 0x0312
    PM_REMOVE = 0x0001

    def __init__(self, callback):
        self._callback = callback
        self._queue = queue.Queue()
        self._ready = threading.Event()
        self._current_hotkey = ""
        self._registered = False
        self._thread = threading.Thread(target=self._message_loop, daemon=True)
        self._thread.start()
        self._ready.wait(timeout=1.0)

    def _message_loop(self):
        user32 = ctypes.windll.user32
        msg = wintypes.MSG()
        self._ready.set()
        running = True
        while running:
            try:
                while True:
                    command, payload = self._queue.get_nowait()
                    if command == "set":
                        event = payload["event"]
                        result = payload["result"]
                        try:
                            if self._registered:
                                user32.UnregisterHotKey(None, self.HOTKEY_ID)
                                self._registered = False
                            hotkey = payload["hotkey"]
                            if hotkey[2]:
                                if not user32.RegisterHotKey(None, self.HOTKEY_ID, hotkey[1], hotkey[2]):
                                    raise RuntimeError("热键已被占用或当前系统不允许注册。")
                                self._registered = True
                            self._current_hotkey = hotkey[0]
                            result["value"] = self._current_hotkey
                        except Exception as exc:
                            result["error"] = str(exc)
                        finally:
                            event.set()
                    elif command == "stop":
                        if self._registered:
                            user32.UnregisterHotKey(None, self.HOTKEY_ID)
                            self._registered = False
                        self._current_hotkey = ""
                        running = False
                        break
            except queue.Empty:
                pass

            while running and user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, self.PM_REMOVE):
                if msg.message == self.WM_HOTKEY and msg.wParam == self.HOTKEY_ID:
                    try:
                        self._callback()
                    except Exception:
                        pass
            time.sleep(0.01)

    def set_hotkey(self, hotkey: str) -> str:
        parsed = _parse_pick_hotkey(hotkey)
        event = threading.Event()
        result = {}
        self._queue.put(("set", {"hotkey": parsed, "event": event, "result": result}))
        event.wait(timeout=1.5)
        if "error" in result:
            raise RuntimeError(result["error"])
        return result.get("value", "")

    def get_hotkey(self) -> str:
        return self._current_hotkey

    def stop(self):
        self._queue.put(("stop", {}))
        self._thread.join(timeout=0.5)


def _hex_to_rgb(hex_str: str):
    h = hex_str.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) < 6:
        raise ValueError(f"Invalid hex: {hex_str}")
    return (
        int(h[0:2], 16) / 255.0,
        int(h[2:4], 16) / 255.0,
        int(h[4:6], 16) / 255.0,
    )


# ====================================================================
#  Bridge
# ====================================================================


class Bridge:
    """API surface exposed to the WebView frontend."""

    def __init__(self):
        self._window = None
        self._pending_pick = None
        self._on_top_state = True
        self._picker_prewarmed = False
        self._pick_token = 0
        self._pick_in_progress = False
        self._hotkey_pick_requested = False
        self._settings = self._load_settings()
        self._hotkey_manager = GlobalHotkeyManager(self._on_pick_hotkey)
        configured_hotkey = self._settings.get("pick_hotkey", "Ctrl+1")
        try:
            applied_hotkey = self._hotkey_manager.set_hotkey(configured_hotkey)
        except Exception:
            applied_hotkey = ""
        self._settings["pick_hotkey"] = applied_hotkey
        self._save_settings()
        atexit.register(self._hotkey_manager.stop)

    def _on_pick_hotkey(self):
        if self._pick_in_progress:
            return
        self._hotkey_pick_requested = True
        self.start_screen_pick()

    def _app_dir(self):
        base = os.environ.get("APPDATA", os.path.expanduser("~"))
        path = os.path.join(base, "oh-my-oklch")
        os.makedirs(path, exist_ok=True)
        return path

    def _settings_path(self):
        return os.path.join(self._app_dir(), "settings.json")

    def _load_settings(self):
        path = self._settings_path()
        if not os.path.exists(path):
            return {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _save_settings(self):
        with open(self._settings_path(), "w", encoding="utf-8") as f:
            json.dump(self._settings, f, ensure_ascii=False, indent=2)

    def _sanitize_window_size(self, width, height):
        try:
            width = int(width)
            height = int(height)
        except Exception:
            width = DEFAULT_WINDOW_WIDTH
            height = DEFAULT_WINDOW_HEIGHT

        width = max(MIN_WINDOW_WIDTH, min(MAX_WINDOW_WIDTH, width))
        height = max(MIN_WINDOW_HEIGHT, min(MAX_WINDOW_HEIGHT, height))
        return width, height

    def _invoke_window_action(self, callback):
        if not self._window:
            return
        native = getattr(self._window, "native", None)
        try:
            if native is not None and native.InvokeRequired:
                native.Invoke(Action(callback))
            else:
                callback()
        except Exception:
            pass

    def _show_window(self):
        self._invoke_window_action(lambda: self._window and self._window.show())

    def _hide_window(self):
        self._invoke_window_action(lambda: self._window and self._window.hide())

    def set_window(self, window):
        self._window = window
        self._on_top_state = getattr(window, "on_top", True)
        # Set app icon
        try:
            icon_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web", "icons", "app.ico")
            if os.path.exists(icon_path) and window and getattr(window, "native", None):
                native = window.native
                hwnd = int(native.Handle.ToInt64())
                WM_SETICON = 0x0080
                ICON_SMALL = 0
                ICON_BIG = 1
                hicon = ctypes.windll.user32.LoadImageW(None, icon_path, 1, 32, 32, 0x00000010)
                if hicon:
                    ctypes.windll.user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, hicon)
                    ctypes.windll.user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, hicon)
        except Exception:
            pass

        if self._picker_prewarmed:
            return
        self._picker_prewarmed = True

        def _prewarm_picker():
            try:
                from screengrab import prewarm_picker_process

                prewarm_picker_process()
            except Exception:
                pass

        threading.Thread(target=_prewarm_picker, daemon=True).start()

    def _apply_on_top(self, on_top: bool) -> bool:
        hwnd = None
        native = None
        if self._window and getattr(self._window, "native", None):
            try:
                native = self._window.native
                hwnd = int(native.Handle.ToInt64())
            except Exception:
                native = None
                hwnd = None

        if not hwnd:
            if self._window:
                self._window.on_top = on_top
                self._on_top_state = self._window.on_top
            return self._on_top_state

        HWND_TOPMOST = -1
        HWND_NOTOPMOST = -2
        SWP_NOSIZE = 0x0001
        SWP_NOMOVE = 0x0002
        SWP_NOACTIVATE = 0x0010
        SWP_SHOWWINDOW = 0x0040

        def _set_native_topmost():
            native.TopMost = on_top

        if native is not None:
            if native.InvokeRequired:
                native.Invoke(Action(_set_native_topmost))
            else:
                _set_native_topmost()

        ctypes.windll.user32.SetWindowPos(
            hwnd,
            HWND_TOPMOST if on_top else HWND_NOTOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        setattr(self._window, "_Window__on_top", on_top)
        self._on_top_state = on_top
        return self._on_top_state

    # ---- clipboard ----------------------------

    def copy_to_clipboard(self, text: str):
        import pyperclip
        pyperclip.copy(text)

    # ---- screen pick --------------------------

    def start_screen_pick(self) -> str:
        """Hide window, wait for click, capture colour, restore.

        Runs the blocking wait in a background thread.  JS polls
        get_pending_pick() to retrieve the result.
        """
        from screengrab import PICK_CANCELLED, PICK_ERROR, pick_screen_color

        if self._pick_in_progress:
            return ""

        self._pick_in_progress = True
        self._pick_token += 1
        pick_token = self._pick_token
        self._pending_pick = None

        # Hide the window so the user can click through to their app
        self._hide_window()

        def _pick():
            import time
            time.sleep(0.03)  # keep the hide transition short now that picker is prewarmed
            try:
                pick_result = pick_screen_color()
            except Exception:
                pick_result = PICK_ERROR

            if pick_token == self._pick_token:
                self._pending_pick = pick_result
                self._pick_in_progress = False
                if pick_result and pick_result.startswith("#"):
                    hex_str = pick_result
                    self.copy_to_clipboard(hex_str)
                self._show_window()

        t = threading.Thread(target=_pick, daemon=True)
        t.start()
        return ""

    def cancel_screen_pick(self) -> str:
        from screengrab import PICK_CANCELLED, cancel_screen_pick

        self._pick_token += 1
        self._pick_in_progress = False
        self._pending_pick = PICK_CANCELLED
        try:
            cancel_screen_pick()
        except Exception:
            pass
        self._show_window()
        return ""

    def get_pick_hotkey(self) -> str:
        return self._settings.get("pick_hotkey", "")

    def get_setting(self, key: str, default: str = "") -> str:
        return self._settings.get(key, default)

    def set_setting(self, key: str, value: str):
        self._settings[key] = value
        self._save_settings()

    def get_all_settings(self) -> str:
        import json
        return json.dumps(self._settings, ensure_ascii=False)

    def get_initial_window_size(self):
        width, height = self._sanitize_window_size(
            self._settings.get("window_width", DEFAULT_WINDOW_WIDTH),
            self._settings.get("window_height", DEFAULT_WINDOW_HEIGHT),
        )
        return {
            "width": width,
            "height": height,
            "min_width": MIN_WINDOW_WIDTH,
            "min_height": MIN_WINDOW_HEIGHT,
        }

    def save_window_size(self, width: int, height: int):
        width, height = self._sanitize_window_size(width, height)
        self._settings["window_width"] = width
        self._settings["window_height"] = height
        self._save_settings()
        return {"width": width, "height": height}

    def consume_pick_hotkey_request(self) -> bool:
        requested = self._hotkey_pick_requested
        self._hotkey_pick_requested = False
        return requested

    def set_pick_hotkey(self, hotkey: str) -> str:
        try:
            applied = self._hotkey_manager.set_hotkey(hotkey)
        except Exception as exc:
            raise ValueError(str(exc))
        self._settings["pick_hotkey"] = applied
        self._save_settings()
        return applied

    def get_pending_pick(self) -> str:
        """Poll for completed screen pick.

        Returns:
          ''               -> still waiting
          '#RRGGBB'        -> success
          '__CANCELLED__'  -> user cancelled
          '__ERROR__'      -> picker failed
        """
        result = getattr(self, "_pending_pick", None)
        if result is None:
            return ""
        self._pending_pick = None
        return result

    # ---- palette ------------------------------

    def _palette_dir(self):
        import os
        d = os.path.join(self._app_dir(), "palettes")
        os.makedirs(d, exist_ok=True)
        return d

    def list_palettes(self):
        import os
        d = self._palette_dir()
        names = []
        for f in sorted(os.listdir(d)):
            if f.endswith(".json"):
                names.append(f[:-5])
        return _to_json(names)

    def save_palette(self, name: str, colors_json: str):
        import os
        safe = "".join(c for c in name if c.isalnum() or c in " _-")
        if not safe:
            return
        path = os.path.join(self._palette_dir(), safe + ".json")
        with open(path, "w", encoding="utf-8") as f:
            f.write(colors_json)

    def load_palette(self, name: str):
        import os
        path = os.path.join(self._palette_dir(), name + ".json")
        if not os.path.exists(path):
            return _to_json([])
        with open(path, "r", encoding="utf-8") as f:
            return f.read()

    def delete_palette(self, name: str):
        import os
        path = os.path.join(self._palette_dir(), name + ".json")
        if os.path.exists(path):
            os.remove(path)

    def _ase_encode(self, colors):
        """Encode a list of [hex, name] pairs as .ase (Adobe Swatch Exchange) bytes."""
        import struct
        header = b"ASEF\x00\x01\x00\x00"  # ASEF, version 1.0
        num_colors = struct.pack(">I", len(colors))
        buf = header + num_colors
        for hex_str, name in colors:
            r, g, b = _hex_to_rgb(hex_str)
            title = (name or hex_str).encode("utf-16-be") + b"\x00\x00"
            block = (
                b"\x00\x01"  # color entry
                + struct.pack(">I", len(title) + 16)
                + title
                + b"RGB "  # color model
                + struct.pack(">fff", r, g, b)
                + b"\x00\x02"  # type: global
            )
            buf += block
        return buf

    def export_ase(self, palette_name: str) -> str:
        """Export a saved palette as .ase file. Returns the file path."""
        import os
        colors_json = self.load_palette(palette_name)
        colors = json.loads(colors_json) if colors_json else []
        if not colors:
            return ""

        data = self._ase_encode(colors)
        path = os.path.join(self._palette_dir(), palette_name + ".ase")
        with open(path, "wb") as f:
            f.write(data)

        # Copy path to clipboard
        self.copy_to_clipboard(path)
        return path

    # ---- window control ------------------------

    def minimize_window(self):
        if self._window:
            self._window.minimize()

    def set_window_size(self, width: int, height: int):
        """Resize the window to (width, height) in CSS pixels."""
        w, h = self._sanitize_window_size(width, height)
        if not self._window:
            return
        native = getattr(self._window, "native", None)
        try:
            hwnd = int(native.Handle.ToInt64()) if native else None
        except Exception:
            hwnd = None
        if hwnd:
            # Compensate DPI: SetWindowPos uses physical pixels, JS uses CSS pixels
            try:
                dpi = ctypes.windll.user32.GetDpiForWindow(hwnd)
                scale = dpi / 96.0
                w = int(w * scale)
                h = int(h * scale)
            except Exception:
                pass

            SWP_NOACTIVATE = 0x0010
            SWP_NOMOVE = 0x0002
            ctypes.windll.user32.SetWindowPos(
                hwnd, 0, 0, 0, w, h, SWP_NOACTIVATE | SWP_NOMOVE)
        else:
            self._window.resize(w, h)
        self.save_window_size(width, height)

    def start_window_drag(self):
        """Begin a window drag from a custom title bar (mousedown).
        Must be dispatched on the native UI thread."""
        native = None
        hwnd = None
        if self._window and getattr(self._window, "native", None):
            try:
                native = self._window.native
                hwnd = int(native.Handle.ToInt64())
            except Exception:
                pass
        if not hwnd:
            return

        WM_NCLBUTTONDOWN = 0x00A1
        HTCAPTION = 2

        def _drag():
            ctypes.windll.user32.ReleaseCapture()
            ctypes.windll.user32.SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0)

        if native is not None and native.InvokeRequired:
            native.Invoke(Action(_drag))
        else:
            _drag()

    def start_window_resize(self):
        """Begin a bottom-right window resize from a custom resize handle."""
        native = None
        hwnd = None
        if self._window and getattr(self._window, "native", None):
            try:
                native = self._window.native
                hwnd = int(native.Handle.ToInt64())
            except Exception:
                pass
        if not hwnd:
            return

        WM_NCLBUTTONDOWN = 0x00A1
        HTBOTTOMRIGHT = 17

        def _resize():
            ctypes.windll.user32.ReleaseCapture()
            ctypes.windll.user32.SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTBOTTOMRIGHT, 0)

        if native is not None and native.InvokeRequired:
            native.Invoke(Action(_resize))
        else:
            _resize()

    def start_window_resize_width(self):
        """Begin a right-edge (width-only) window resize from a custom handle."""
        native = None
        hwnd = None
        if self._window and getattr(self._window, "native", None):
            try:
                native = self._window.native
                hwnd = int(native.Handle.ToInt64())
            except Exception:
                pass
        if not hwnd:
            return

        WM_NCLBUTTONDOWN = 0x00A1
        HTRIGHT = 11

        def _resize():
            ctypes.windll.user32.ReleaseCapture()
            ctypes.windll.user32.SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTRIGHT, 0)

        if native is not None and native.InvokeRequired:
            native.Invoke(Action(_resize))
        else:
            _resize()

    def close_window(self):
        try:
            self._hotkey_manager.stop()
        except Exception:
            pass
        if self._window:
            self._window.destroy()

    def toggle_on_top(self) -> bool:
        if self._window:
            target_state = not self._on_top_state
            current_state = self._apply_on_top(target_state)
            return current_state
        return True

    def get_on_top(self) -> bool:
        return self._on_top_state

    # ---- echo ---------------------------------

    def echo(self, msg: str) -> str:
        return f"oh-my-oklch bridge: {msg}"
