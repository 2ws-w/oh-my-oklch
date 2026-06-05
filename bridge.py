"""Python ↔ JavaScript bridge for oh-my-oklch.

Every public method on Bridge is callable from JS as:

    pywebview.api.method_name(arg1, arg2, ...)
"""

import json
import ctypes
import os
import threading

import clr

clr.AddReference("System")
from System import Action


def _to_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False)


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

    def _show_window(self):
        if self._window:
            try:
                self._window.show()
            except Exception:
                pass

    def _hide_window(self):
        if self._window:
            try:
                self._window.hide()
            except Exception:
                pass

    def set_window(self, window):
        self._window = window
        self._on_top_state = getattr(window, "on_top", True)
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
        self._pending_pick = PICK_CANCELLED
        try:
            cancel_screen_pick()
        except Exception:
            pass
        self._show_window()
        return ""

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
        base = os.environ.get("APPDATA", os.path.expanduser("~"))
        d = os.path.join(base, "oh-my-oklch", "palettes")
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

    def close_window(self):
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
