"""Screen colour picker.

Uses a persistent tkinter + Pillow helper subprocess so the picker does not
share pywebview's UI thread and subsequent launches are much faster than
spawning a fresh Python process every time.
"""

import atexit
import subprocess
import sys
import threading


PICK_CANCELLED = "__CANCELLED__"
PICK_ERROR = "__ERROR__"

_PICKER_SCRIPT = r"""
import ctypes
import math
import sys
import tkinter as tk
import pyperclip
from PIL import Image, ImageGrab, ImageTk

CELL_SIZE = 14
SAMPLE_RADIUS_X = 9
SAMPLE_RADIUS_Y = 5
LENS_WIDTH = (SAMPLE_RADIUS_X * 2 + 1) * CELL_SIZE
LENS_HEIGHT = (SAMPLE_RADIUS_Y * 2 + 1) * CELL_SIZE
INFO_PANEL_HEIGHT = 84
CURSOR_GAP = 10
INFO_GAP = 0
GRID_COLOR = "#a8b0b8"
PANEL_BG = "#26343B"
PANEL_BORDER = "#DCE3E8"
GUIDE_COLOR = "#b7bec6"
TARGET_OUTLINE = "#111111"
TARGET_INNER = "#F6FAFD"
TEXT_MAIN = "#F6F4E8"
TEXT_DIM = "#D6D9D4"
MODE_HEX = "hex"
MODE_RGB = "rgb"
MODE_HSV = "hsv"
MODE_OKLCH = "oklch"
DISPLAY_MODES = [MODE_HEX, MODE_RGB, MODE_HSV, MODE_OKLCH]

M1 = (
    (0.4122214708, 0.5363325363, 0.0514459929),
    (0.2119034982, 0.6806995451, 0.1073969566),
    (0.0883024619, 0.2817188376, 0.6299787005),
)
M2 = (
    (0.2104542553, 0.7936177850, -0.0040720468),
    (1.9779984951, -2.4285922050, 0.4505937099),
    (0.0259040371, 0.7827717662, -0.8086757660),
)

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

PICK_CANCELLED = "__CANCELLED__"
PICK_ERROR = "__ERROR__"


def srgb_gamma_inv(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def mat_mul3(matrix, vector):
    return (
        matrix[0][0] * vector[0] + matrix[0][1] * vector[1] + matrix[0][2] * vector[2],
        matrix[1][0] * vector[0] + matrix[1][1] * vector[1] + matrix[1][2] * vector[2],
        matrix[2][0] * vector[0] + matrix[2][1] * vector[1] + matrix[2][2] * vector[2],
    )


def srgb_to_oklch(r8, g8, b8):
    rgb = (r8 / 255.0, g8 / 255.0, b8 / 255.0)
    linear = tuple(srgb_gamma_inv(c) for c in rgb)
    lms = mat_mul3(M1, linear)
    lms_root = tuple(math.pow(max(v, 0.0), 1.0 / 3.0) for v in lms)
    lab = mat_mul3(M2, lms_root)
    L, a, b = lab
    C = math.sqrt(a * a + b * b)
    H = (math.degrees(math.atan2(b, a)) + 360.0) % 360.0
    return L, C, H


def rgb_to_hsv(r8, g8, b8):
    rf, gf, bf = r8 / 255.0, g8 / 255.0, b8 / 255.0
    mx = max(rf, gf, bf)
    mn = min(rf, gf, bf)
    df = mx - mn
    v = mx
    s = 0.0 if mx == 0 else df / mx
    if df == 0:
        h = 0.0
    elif mx == rf:
        h = (60.0 * ((gf - bf) / df)) % 360.0
    elif mx == gf:
        h = 60.0 * (((bf - rf) / df) + 2.0)
    else:
        h = 60.0 * (((rf - gf) / df) + 4.0)
    return h, s, v


def run_pick():
    user32 = ctypes.windll.user32
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            user32.SetProcessDPIAware()
        except Exception:
            pass

    virtual_x = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    virtual_y = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    virtual_w = user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)
    virtual_h = user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)
    virtual_right = virtual_x + virtual_w
    virtual_bottom = virtual_y + virtual_h

    root = tk.Tk()
    root.overrideredirect(True)
    root.attributes("-topmost", True)
    root.attributes("-alpha", 0.01)
    root.configure(bg="black")
    root.config(cursor="cross")
    root.geometry(f"{virtual_w}x{virtual_h}{virtual_x:+d}{virtual_y:+d}")

    mag = tk.Toplevel(root)
    mag.overrideredirect(True)
    mag.attributes("-topmost", True)
    mag.configure(bg="#222")
    mag_canvas = tk.Canvas(
        mag,
        width=LENS_WIDTH,
        height=LENS_HEIGHT,
        highlightthickness=3,
        highlightbackground="#fff",
        bg="#000",
    )
    mag_canvas.pack()

    info = tk.Toplevel(root)
    info.overrideredirect(True)
    info.attributes("-topmost", True)
    info.configure(bg=PANEL_BG)
    info_canvas = tk.Canvas(
        info,
        width=LENS_WIDTH,
        height=INFO_PANEL_HEIGHT,
        highlightthickness=2,
        highlightbackground=PANEL_BORDER,
        bg=PANEL_BG,
    )
    info_canvas.pack()

    screenshot = ImageGrab.grab(all_screens=True)
    shot_w, shot_h = screenshot.size
    scale_x = (shot_w / virtual_w) if virtual_w else 1.0
    scale_y = (shot_h / virtual_h) if virtual_h else 1.0
    img_ref = [None]
    result = [PICK_CANCELLED]
    active_mode = [0]

    class POINT(ctypes.Structure):
        _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

    def get_cursor_pos():
        pt = POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        return int(pt.x), int(pt.y)

    def map_screen_to_shot(screen_x, screen_y):
        rel_x = int(round((screen_x - virtual_x) * scale_x))
        rel_y = int(round((screen_y - virtual_y) * scale_y))
        rel_x = min(max(rel_x, 0), shot_w - 1)
        rel_y = min(max(rel_y, 0), shot_h - 1)
        return rel_x, rel_y

    def get_rgb(screen_x, screen_y):
        rel_x, rel_y = map_screen_to_shot(screen_x, screen_y)
        pixel = screenshot.getpixel((rel_x, rel_y))
        return pixel[:3] if isinstance(pixel, tuple) else (pixel, pixel, pixel)

    def get_mode_display(r, g, b):
        mode = DISPLAY_MODES[active_mode[0]]
        if mode == MODE_RGB:
            return "RGB", f"{r},{g},{b}"
        if mode == MODE_HSV:
            h, s, v = rgb_to_hsv(r, g, b)
            return "HSV", f"{round(h)} {round(s * 100)}% {round(v * 100)}%"
        if mode == MODE_OKLCH:
            L, C, H = srgb_to_oklch(r, g, b)
            return "OKLCH", f"{L:.2f} {C:.2f} {round(H)}"
        return "HEX", f"#{r:02x}{g:02x}{b:02x}"

    def draw_info_panel(screen_x, screen_y, r, g, b):
        panel_center_x = LENS_WIDTH // 2
        label_text, value_text = get_mode_display(r, g, b)
        swatch_size = 16
        swatch_left = 16
        row_y = 46
        label_right = 78
        value_x = 90
        info_canvas.delete("all")
        info_canvas.create_text(
            panel_center_x,
            14,
            text=f"({screen_x}, {screen_y})",
            fill=TEXT_MAIN,
            font=("Consolas", 9, "bold"),
        )
        info_canvas.create_rectangle(0, 26, LENS_WIDTH, 27, fill=PANEL_BORDER, outline="")
        info_canvas.create_rectangle(
            swatch_left,
            row_y - swatch_size // 2,
            swatch_left + swatch_size,
            row_y + swatch_size // 2,
            fill=f"#{r:02x}{g:02x}{b:02x}",
            outline=PANEL_BORDER,
            width=1,
        )
        info_canvas.create_text(
            label_right,
            row_y,
            text=label_text,
            fill=TEXT_DIM,
            font=("Segoe UI", 8, "bold"),
            anchor="e",
        )
        info_canvas.create_text(
            value_x,
            row_y,
            text=value_text,
            fill=TEXT_MAIN,
            font=("Consolas", 9, "bold"),
            anchor="w",
        )
        info_canvas.create_text(
            panel_center_x,
            68,
            text="Shift format | C copy",
            fill=TEXT_DIM,
            font=("Segoe UI", 8),
        )

    def draw_cross_cells(center_x, center_y):
        half_cell = CELL_SIZE // 2
        center_col = SAMPLE_RADIUS_X
        center_row = SAMPLE_RADIUS_Y

        for col in range(SAMPLE_RADIUS_X * 2 + 1):
            if col == center_col:
                continue
            x0 = col * CELL_SIZE
            mag_canvas.create_rectangle(
                x0 + 1,
                center_y - half_cell + 1,
                x0 + CELL_SIZE - 1,
                center_y + half_cell - 1,
                outline=GUIDE_COLOR,
                width=1,
            )

        for row in range(SAMPLE_RADIUS_Y * 2 + 1):
            if row == center_row:
                continue
            y0 = row * CELL_SIZE
            mag_canvas.create_rectangle(
                center_x - half_cell + 1,
                y0 + 1,
                center_x + half_cell - 1,
                y0 + CELL_SIZE - 1,
                outline=GUIDE_COLOR,
                width=1,
            )

    def update_overlay(screen_x, screen_y):
        rel_x, rel_y = map_screen_to_shot(screen_x, screen_y)
        sample_width = SAMPLE_RADIUS_X * 2 + 1
        sample_height = SAMPLE_RADIUS_Y * 2 + 1
        left = max(0, rel_x - SAMPLE_RADIUS_X)
        top = max(0, rel_y - SAMPLE_RADIUS_Y)
        right = min(shot_w, rel_x + SAMPLE_RADIUS_X + 1)
        bottom = min(shot_h, rel_y + SAMPLE_RADIUS_Y + 1)

        crop = screenshot.crop((left, top, right, bottom))
        if crop.size != (sample_width, sample_height):
            padded = Image.new("RGB", (sample_width, sample_height), "black")
            paste_x = max(0, SAMPLE_RADIUS_X - rel_x)
            paste_y = max(0, SAMPLE_RADIUS_Y - rel_y)
            padded.paste(crop, (paste_x, paste_y))
            crop = padded

        zoomed = crop.resize((LENS_WIDTH, LENS_HEIGHT), Image.NEAREST)
        img_ref[0] = ImageTk.PhotoImage(zoomed)
        mag_canvas.delete("all")
        mag_canvas.create_image(0, 0, anchor="nw", image=img_ref[0])

        center_x = LENS_WIDTH // 2
        center_y = LENS_HEIGHT // 2
        half_cell = CELL_SIZE // 2

        for pos in range(0, LENS_WIDTH + 1, CELL_SIZE):
            mag_canvas.create_line(pos, 0, pos, LENS_HEIGHT, fill=GRID_COLOR, width=1)
        for pos in range(0, LENS_HEIGHT + 1, CELL_SIZE):
            mag_canvas.create_line(0, pos, LENS_WIDTH, pos, fill=GRID_COLOR, width=1)

        draw_cross_cells(center_x, center_y)

        mag_canvas.create_rectangle(
            center_x - half_cell,
            center_y - half_cell,
            center_x + half_cell,
            center_y + half_cell,
            outline=TARGET_OUTLINE,
            width=3,
        )
        mag_canvas.create_rectangle(
            center_x - half_cell + 2,
            center_y - half_cell + 2,
            center_x + half_cell - 2,
            center_y + half_cell - 2,
            outline=TARGET_INNER,
            width=1,
        )

        lens_x = screen_x + CURSOR_GAP
        lens_y = screen_y + CURSOR_GAP
        if lens_x + LENS_WIDTH > virtual_right:
            lens_x = screen_x - LENS_WIDTH - CURSOR_GAP
        if lens_y + LENS_HEIGHT + INFO_PANEL_HEIGHT + INFO_GAP > virtual_bottom:
            lens_y = screen_y - LENS_HEIGHT - INFO_PANEL_HEIGHT - CURSOR_GAP

        mag.geometry(f"+{lens_x}+{lens_y}")
        info.geometry(f"+{lens_x}+{lens_y + LENS_HEIGHT + INFO_GAP}")

        r, g, b = get_rgb(screen_x, screen_y)
        draw_info_panel(screen_x, screen_y, r, g, b)

    def on_move(event):
        cursor_x, cursor_y = get_cursor_pos()
        update_overlay(cursor_x, cursor_y)

    def on_click(event):
        cursor_x, cursor_y = get_cursor_pos()
        r, g, b = get_rgb(cursor_x, cursor_y)
        result[0] = f"#{r:02X}{g:02X}{b:02X}"
        root.destroy()

    def on_cancel(event=None):
        result[0] = PICK_CANCELLED
        root.destroy()

    def on_key(event):
        key = event.keysym
        if key in ("Shift_L", "Shift_R"):
            active_mode[0] = (active_mode[0] + 1) % len(DISPLAY_MODES)
            cursor_x, cursor_y = get_cursor_pos()
            update_overlay(cursor_x, cursor_y)
            return
        if key.lower() == "c":
            cursor_x, cursor_y = get_cursor_pos()
            r, g, b = get_rgb(cursor_x, cursor_y)
            pyperclip.copy(get_mode_display(r, g, b)[1])
            return
        if key == "Escape":
            on_cancel()

    root.bind("<Motion>", on_move)
    root.bind("<Button-1>", on_click)
    root.bind("<Button-3>", on_cancel)
    root.bind("<Key>", on_key)
    root.protocol("WM_DELETE_WINDOW", on_cancel)

    def seed_preview():
        cursor_x, cursor_y = get_cursor_pos()
        update_overlay(cursor_x, cursor_y)
        root.focus_force()

    root.after(1, seed_preview)
    root.mainloop()
    return result[0]


def main():
    for line in sys.stdin:
        command = line.strip().upper()
        if command == "PICK":
            try:
                print(run_pick(), flush=True)
            except Exception:
                print(PICK_ERROR, flush=True)
        elif command == "EXIT":
            break


main()
"""

_HELPER_LOCK = threading.Lock()
_HELPER_PROCESS = None


def _spawn_picker_process():
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.Popen(
        [sys.executable, "-u", "-c", _PICKER_SCRIPT],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        bufsize=1,
        creationflags=creationflags,
    )


def _ensure_picker_process():
    global _HELPER_PROCESS
    with _HELPER_LOCK:
        if _HELPER_PROCESS is None or _HELPER_PROCESS.poll() is not None:
            _HELPER_PROCESS = _spawn_picker_process()
        return _HELPER_PROCESS


def _stop_picker_process():
    global _HELPER_PROCESS
    with _HELPER_LOCK:
        if _HELPER_PROCESS is None:
            return
        try:
            if _HELPER_PROCESS.stdin:
                _HELPER_PROCESS.stdin.write("EXIT\n")
                _HELPER_PROCESS.stdin.flush()
        except Exception:
            pass
        try:
            _HELPER_PROCESS.terminate()
        except Exception:
            pass
        _HELPER_PROCESS = None


atexit.register(_stop_picker_process)


def prewarm_picker_process():
    """Start the helper process in advance to reduce first-open latency."""
    _ensure_picker_process()


def _request_pick() -> str:
    process = _ensure_picker_process()
    if not process.stdin or not process.stdout:
        return PICK_ERROR

    try:
        process.stdin.write("PICK\n")
        process.stdin.flush()
        return process.stdout.readline().strip()
    except Exception:
        _stop_picker_process()
        return PICK_ERROR


def pick_screen_color() -> str:
    """Run the picker via the persistent helper process.

    Returns '#RRGGBB', '__CANCELLED__', or '__ERROR__'.
    """
    result = _request_pick()
    if result.startswith("#"):
        return result
    if result == PICK_CANCELLED:
        return PICK_CANCELLED
    return PICK_ERROR
