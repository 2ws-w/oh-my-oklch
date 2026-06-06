"""Screen colour picker — pythonnet / WinForms frozen overlay + hook."""

import atexit
import colorsys
import os
import subprocess
import sys
import threading


PICK_CANCELLED = "__CANCELLED__"
PICK_ERROR = "__ERROR__"

_PICKER_SCRIPT = r'''
import clr
import sys
import math
import colorsys
import ctypes
import time
import pyperclip

clr.AddReference("System")
clr.AddReference("System.Windows.Forms")
clr.AddReference("System.Drawing")

from System import Enum
from System.Threading import Thread, ApartmentState
try:    Thread.CurrentThread.SetApartmentState(ApartmentState.STA)
except: pass

try:    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except: pass

from System.Windows.Forms import (
    Application, Form, Timer, FormBorderStyle, FormStartPosition, Screen, Control,
    Cursors,
    ControlStyles, Keys, MouseButtons,
)
from System.Drawing import (
    Bitmap, Graphics, Rectangle, RectangleF, Size, Point, PointF,
    Color, Pen, SolidBrush, Font, FontFamily, FontStyle,
    GraphicsUnit, StringFormat, StringAlignment,
)
from System.Drawing.Drawing2D import InterpolationMode, PixelOffsetMode

# ---------------------------------------------------------------------------
#  constants
# ---------------------------------------------------------------------------
CELL_SIZE       = 20
SAMPLE_RADIUS_X = 9
SAMPLE_RADIUS_Y = 5
LENS_WIDTH      = (SAMPLE_RADIUS_X * 2 + 1) * CELL_SIZE
LENS_HEIGHT     = (SAMPLE_RADIUS_Y * 2 + 1) * CELL_SIZE
INFO_HEIGHT     = 136
CURSOR_GAP      = 26

PICK_CANCELLED  = "__CANCELLED__"
MODES           = ["hls", "rgb", "hsv", "oklch"]
SAMPLE_MODES    = ["1x1", "3x3"]

# ---------------------------------------------------------------------------
#  colour math
# ---------------------------------------------------------------------------
M1 = ((0.4122214708, 0.5363325363, 0.0514459929),
      (0.2119034982, 0.6806995451, 0.1073969566),
      (0.0883024619, 0.2817188376, 0.6299787005))
M2 = ((0.2104542553,  0.793617785, -0.0040720468),
      (1.9779984951, -2.428592205,  0.4505937099),
      (0.0259040371,  0.7827717662, -0.808675766))

def _gamma_inv(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

def _mat_mul(m, v):
    return (m[0][0]*v[0]+m[0][1]*v[1]+m[0][2]*v[2],
            m[1][0]*v[0]+m[1][1]*v[1]+m[1][2]*v[2],
            m[2][0]*v[0]+m[2][1]*v[1]+m[2][2]*v[2])

def _srgb_to_oklch(r8, g8, b8):
    lin = tuple(_gamma_inv(c) for c in (r8/255.0, g8/255.0, b8/255.0))
    lms = _mat_mul(M1, lin)
    rt  = tuple(math.pow(max(v,0), 1/3) for v in lms)
    L,a,b = _mat_mul(M2, rt)
    C = math.sqrt(a*a + b*b)
    H = (math.degrees(math.atan2(b, a)) + 360) % 360
    return L, C, H

def _rgb_to_hsv(r8, g8, b8):
    rf,gf,bf = r8/255.0, g8/255.0, b8/255.0
    mx = max(rf,gf,bf); mn = min(rf,gf,bf); df = mx-mn
    v = mx; s = 0.0 if mx==0 else df/mx
    if df==0:     h=0.0
    elif mx==rf:  h=(60*((gf-bf)/df))%360
    elif mx==gf:  h=60*((bf-rf)/df+2)
    else:         h=60*((rf-gf)/df+4)
    return h, s, v

def _rgb_to_hls(r8, g8, b8):
    h, l, s = colorsys.rgb_to_hls(r8/255.0, g8/255.0, b8/255.0)
    return h * 360.0, l, s

def _display(mode, r, g, b):
    if   mode=="hls":
        h,l,s = _rgb_to_hls(r,g,b)
        return "HLS",   f"{round(h):>3}\u00b0, {round(l*100):>3}%, {round(s*100):>3}%"
    elif mode=="rgb":   return "RGB",   f"{r:>3}, {g:>3}, {b:>3}"
    elif mode=="hsv":
        h,s,v = _rgb_to_hsv(r,g,b)
        return "HSV",   f"{round(h):>3}\u00b0, {round(s*100):>3}%, {round(v*100):>3}%"
    elif mode=="oklch":
        L,C,H = _srgb_to_oklch(r,g,b)
        return "OKLCH", f"{L:>4.2f}, {C:>4.2f}, {round(H):>3}\u00b0"
    return "RGB", f"{r}, {g}, {b}"

def _virtual_bounds():
    sc = list(Screen.AllScreens)
    l = min(s.Bounds.X for s in sc)
    t = min(s.Bounds.Y for s in sc)
    r = max(s.Bounds.X + s.Bounds.Width  for s in sc)
    b = max(s.Bounds.Y + s.Bounds.Height for s in sc)
    return Rectangle(l, t, r-l, b-t)

# ---------------------------------------------------------------------------
#  picker entry point
# ---------------------------------------------------------------------------
def run():
    result   = [PICK_CANCELLED]
    mode     = [0]
    sample_mode = [0]
    pos = Control.MousePosition
    last_pos = [(pos.X, pos.Y)]
    overlay_forms = []
    snapshot = None
    bounds = _virtual_bounds()

    snapshot = Bitmap(bounds.Width, bounds.Height)
    sg = Graphics.FromImage(snapshot)
    sg.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, Size(bounds.Width, bounds.Height))
    sg.Dispose()

    def snapshot_point(sx, sy):
        px = min(max(int(sx - bounds.Left), 0), snapshot.Width  - 1)
        py = min(max(int(sy - bounds.Top),  0), snapshot.Height - 1)
        return px, py

    def get_rgb_at(sx, sy):
        px, py = snapshot_point(sx, sy)
        p = snapshot.GetPixel(px, py)
        return int(p.R), int(p.G), int(p.B)

    def get_sample_rgb(sx, sy):
        if sample_mode[0] == 0:
            return get_rgb_at(sx, sy)

        total_r = total_g = total_b = 0
        count = 0
        for oy in (-1, 0, 1):
            for ox in (-1, 0, 1):
                r, g, b = get_rgb_at(sx + ox, sy + oy)
                total_r += r
                total_g += g
                total_b += b
                count += 1
        return (
            int(round(total_r / count)),
            int(round(total_g / count)),
            int(round(total_b / count)),
        )

    last_rgb = [get_sample_rgb(*last_pos[0])]

    def crop_snapshot(sx, sy):
        sw = SAMPLE_RADIUS_X * 2 + 1
        sh = SAMPLE_RADIUS_Y * 2 + 1
        left = sx - SAMPLE_RADIUS_X
        top  = sy - SAMPLE_RADIUS_Y
        src_left   = max(left, bounds.Left)
        src_top    = max(top, bounds.Top)
        src_right  = min(left + sw, bounds.Right)
        src_bottom = min(top  + sh, bounds.Bottom)

        cap = Bitmap(sw, sh)
        cg = Graphics.FromImage(cap)
        cg.Clear(Color.Black)

        width  = max(0, src_right  - src_left)
        height = max(0, src_bottom - src_top)
        if width and height:
            dst_x = src_left - left
            dst_y = src_top  - top
            src_x = src_left - bounds.Left
            src_y = src_top  - bounds.Top
            cg.DrawImage(
                snapshot,
                Rectangle(dst_x, dst_y, width, height),
                Rectangle(src_x, src_y, width, height),
                GraphicsUnit.Pixel,
            )
        cg.Dispose()
        return cap

    # ---- magnifier form -----------------------------------------------
    mag = Form()
    mag.FormBorderStyle = Enum.ToObject(FormBorderStyle, 0)
    mag.StartPosition   = Enum.ToObject(FormStartPosition, 0)
    mag.TopMost         = True
    mag.ShowInTaskbar   = False
    mag.BackColor       = Color.FromArgb(31, 36, 41)
    mag.Cursor          = Cursors.Cross
    mag.ClientSize      = Size(LENS_WIDTH, LENS_HEIGHT + INFO_HEIGHT)
    mag.SetStyle(ControlStyles.OptimizedDoubleBuffer |
                  ControlStyles.AllPaintingInWmPaint |
                  ControlStyles.UserPaint |
                  ControlStyles.ResizeRedraw, True)

    def create_overlay(screen):
        ov = Form()
        ov.FormBorderStyle = Enum.ToObject(FormBorderStyle, 0)
        ov.TopMost         = True
        ov.ShowInTaskbar   = False
        ov.BackColor       = Color.Black
        ov.Cursor          = Cursors.Cross
        ov.StartPosition   = Enum.ToObject(FormStartPosition, 0)
        ov.Location        = Point(screen.Bounds.X, screen.Bounds.Y)
        ov.ClientSize      = Size(screen.Bounds.Width, screen.Bounds.Height)
        ov.SetStyle(ControlStyles.OptimizedDoubleBuffer |
                    ControlStyles.AllPaintingInWmPaint |
                    ControlStyles.UserPaint, True)

        src_x = screen.Bounds.X - bounds.Left
        src_y = screen.Bounds.Y - bounds.Top
        src_w = screen.Bounds.Width
        src_h = screen.Bounds.Height

        def on_overlay_paint(sender, e):
            e.Graphics.DrawImage(
                snapshot,
                Rectangle(0, 0, src_w, src_h),
                Rectangle(src_x, src_y, src_w, src_h),
                GraphicsUnit.Pixel,
            )

        ov.Paint += on_overlay_paint
        return ov

    def place_mag(cx, cy):
        lx = cx + CURSOR_GAP;  ly = cy + CURSOR_GAP
        th = LENS_HEIGHT + INFO_HEIGHT
        if lx + LENS_WIDTH > bounds.Right:   lx = cx - LENS_WIDTH - CURSOR_GAP
        if ly + th         > bounds.Bottom:  ly = cy - th         - CURSOR_GAP
        if lx < bounds.Left:  lx = bounds.Left
        if ly < bounds.Top:   ly = bounds.Top
        mag.Location = Point(lx, ly)

    def move_pick(dx, dy):
        pos = Control.MousePosition
        nx = min(max(pos.X + dx, bounds.Left), bounds.Right - 1)
        ny = min(max(pos.Y + dy, bounds.Top),  bounds.Bottom - 1)
        if nx == pos.X and ny == pos.Y:
            return
        ctypes.windll.user32.SetCursorPos(nx, ny)
        last_pos[0] = (nx, ny)
        place_mag(nx, ny)
        mag.Invalidate()

    # ---- magnifier paint handler -------------------------------------
    def on_mag_paint(sender, e):
        g  = e.Graphics
        cx, cy = last_pos[0]
        sw = SAMPLE_RADIUS_X * 2 + 1
        sh = SAMPLE_RADIUS_Y * 2 + 1

        cap = crop_snapshot(cx, cy)

        g.InterpolationMode = InterpolationMode.NearestNeighbor
        g.PixelOffsetMode   = PixelOffsetMode.HighQuality
        g.DrawImage(cap, Rectangle(0,0,LENS_WIDTH,LENS_HEIGHT),
                    Rectangle(0,0,sw,sh), GraphicsUnit.Pixel)

        cx0, cy0 = LENS_WIDTH//2, LENS_HEIGHT//2
        half = CELL_SIZE//2

        grid = Pen(Color.FromArgb(90, 96, 104))
        for p in range(0, LENS_WIDTH +1, CELL_SIZE): g.DrawLine(grid,p,0,p,LENS_HEIGHT)
        for p in range(0, LENS_HEIGHT+1, CELL_SIZE): g.DrawLine(grid,0,p,LENS_WIDTH,p)
        grid.Dispose()

        dim = Pen(Color.FromArgb(106, 112, 120))
        for col in range(sw):
            if col==SAMPLE_RADIUS_X: continue
            g.DrawRectangle(dim, col*CELL_SIZE+1, cy0-half+1, CELL_SIZE-2, CELL_SIZE-2)
        for row in range(sh):
            if row==SAMPLE_RADIUS_Y: continue
            g.DrawRectangle(dim, cx0-half+1, row*CELL_SIZE+1, CELL_SIZE-2, CELL_SIZE-2)
        dim.Dispose()

        out = Pen(Color.FromArgb(15,15,15), 3)
        g.DrawRectangle(out, cx0-half, cy0-half, CELL_SIZE, CELL_SIZE); out.Dispose()
        inn = Pen(Color.FromArgb(240,244,248))
        g.DrawRectangle(inn, cx0-half+2, cy0-half+2, CELL_SIZE-4, CELL_SIZE-4); inn.Dispose()

        r, gv, b = get_sample_rgb(cx, cy)
        cap.Dispose()
        last_rgb[0] = (r, gv, b)

        iy = LENS_HEIGHT
        bg = SolidBrush(Color.FromArgb(31,36,41))
        g.FillRectangle(bg,0,iy,LENS_WIDTH,INFO_HEIGHT); bg.Dispose()
        bp = Pen(Color.FromArgb(74,80,88),2)
        g.DrawLine(bp,0,iy,LENS_WIDTH,iy); bp.Dispose()

        sf = StringFormat(); sf.Alignment = StringAlignment.Center
        cf = Font(FontFamily.GenericMonospace, 9, FontStyle.Bold)
        cb = SolidBrush(Color.FromArgb(240,239,230))
        g.DrawString(f"({cx}, {cy})", cf, cb, RectangleF(0,iy+8,LENS_WIDTH,18), sf)
        cf.Dispose(); cb.Dispose()

        sp = Pen(Color.FromArgb(74,80,88))
        g.DrawLine(sp,16,iy+34,LENS_WIDTH-16,iy+34); sp.Dispose()

        label, value = _display(MODES[mode[0]], r, gv, b)
        lf = Font(FontFamily.GenericMonospace, 9, FontStyle.Bold)
        vf = Font(FontFamily.GenericMonospace, 10, FontStyle.Bold)
        lb = SolidBrush(Color.FromArgb(184,189,184))
        vb = SolidBrush(Color.FromArgb(240,239,230))
        swatch_size = 32
        swatch_gap = 14
        text_gap = 12
        group_y = iy + 49
        group_h = 32
        label_size = g.MeasureString(label, lf)
        value_size = g.MeasureString(value, vf)
        total_w = (
            swatch_size + swatch_gap +
            int(math.ceil(label_size.Width)) + text_gap +
            int(math.ceil(value_size.Width))
        )
        group_x = max(16, (LENS_WIDTH - total_w) // 2)

        sr = Rectangle(group_x, group_y, swatch_size, swatch_size)
        sb = SolidBrush(Color.FromArgb(r,gv,b)); g.FillRectangle(sb,sr); sb.Dispose()
        sp2 = Pen(Color.FromArgb(74,80,88))
        g.DrawRectangle(sp2, sr)
        sp2.Dispose()

        sfl = StringFormat(); sfl.Alignment = StringAlignment.Near; sfl.LineAlignment = StringAlignment.Center
        text_x = group_x + swatch_size + swatch_gap
        g.DrawString(label, lf, lb,
                     RectangleF(text_x, group_y, int(math.ceil(label_size.Width)) + 2, group_h), sfl)
        g.DrawString(value, vf, vb,
                     RectangleF(text_x + int(math.ceil(label_size.Width)) + text_gap, group_y,
                                int(math.ceil(value_size.Width)) + 2, group_h), sfl)
        lf.Dispose(); vf.Dispose(); lb.Dispose(); vb.Dispose(); sfl.Dispose()

        hf = Font("Segoe UI",8)
        hb = SolidBrush(Color.FromArgb(184,189,184))
        hint_sf = StringFormat(); hint_sf.Alignment = StringAlignment.Center; hint_sf.LineAlignment = StringAlignment.Center
        g.DrawString(f"Shift 切格式  |  C 复制  |  A 切采样区域 {SAMPLE_MODES[sample_mode[0]]}", hf, hb,
                     RectangleF(10,iy+92,LENS_WIDTH-20,24), hint_sf)
        hint_sf.Dispose()
        hf.Dispose(); hb.Dispose(); sf.Dispose()

    mag.Paint += on_mag_paint

    # ---- low-level hooks (blocks picker input from reaching apps) -----
    WH_KEYBOARD_LL = 13
    WH_MOUSE_LL    = 14
    WM_KEYDOWN     = 0x0100
    WM_KEYUP       = 0x0101
    WM_LBUTTONDOWN = 0x0201
    WM_RBUTTONDOWN = 0x0204
    WM_SYSKEYDOWN  = 0x0104
    WM_SYSKEYUP    = 0x0105
    PICKER_KEYS    = {0x1B, 0x10, 0x41, 0x43, 0x25, 0x26, 0x27, 0x28}
    key_state      = {vk: False for vk in PICKER_KEYS}

    def normalize_vk(vk):
        if vk in (0xA0, 0xA1):  # VK_LSHIFT / VK_RSHIFT
            return 0x10
        return vk

    class POINT(ctypes.Structure):
        _fields_ = [
            ("x", ctypes.c_long),
            ("y", ctypes.c_long),
        ]

    class MSLLHOOKSTRUCT(ctypes.Structure):
        _fields_ = [
            ("pt", POINT),
            ("mouseData", ctypes.c_uint32),
            ("flags", ctypes.c_uint32),
            ("time", ctypes.c_uint32),
            ("dwExtraInfo", ctypes.c_size_t),
        ]

    class KBDLLHOOKSTRUCT(ctypes.Structure):
        _fields_ = [
            ("vkCode", ctypes.c_uint32),
            ("scanCode", ctypes.c_uint32),
            ("flags", ctypes.c_uint32),
            ("time", ctypes.c_uint32),
            ("dwExtraInfo", ctypes.c_size_t),
        ]

    HookProc = ctypes.WINFUNCTYPE(ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)

    def mouse_hook(nCode, wParam, lParam):
        if nCode < 0:
            return ctypes.windll.user32.CallNextHookEx(0, nCode, wParam, lParam)

        msg = int(wParam)
        info = ctypes.cast(lParam, ctypes.POINTER(MSLLHOOKSTRUCT)).contents

        if msg == WM_LBUTTONDOWN:
            r, g, b = get_sample_rgb(info.pt.x, info.pt.y)
            result[0] = f"#{r:02X}{g:02X}{b:02X}"
            cleanup()
            return 1
        elif msg == WM_RBUTTONDOWN:
            cleanup()
            return 1
        return ctypes.windll.user32.CallNextHookEx(0, nCode, wParam, lParam)

    def keyboard_hook(nCode, wParam, lParam):
        if nCode < 0:
            return ctypes.windll.user32.CallNextHookEx(0, nCode, wParam, lParam)

        msg = int(wParam)
        if msg in (WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP):
            info = ctypes.cast(lParam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
            vk = normalize_vk(int(info.vkCode))
            if vk in PICKER_KEYS:
                key_state[vk] = msg in (WM_KEYDOWN, WM_SYSKEYDOWN)
                return 1
        return ctypes.windll.user32.CallNextHookEx(0, nCode, wParam, lParam)

    hook_cb = HookProc(mouse_hook)
    hook_handle = ctypes.windll.user32.SetWindowsHookExW(
        WH_MOUSE_LL, hook_cb, 0, 0)
    key_hook_cb = HookProc(keyboard_hook)
    key_hook_handle = ctypes.windll.user32.SetWindowsHookExW(
        WH_KEYBOARD_LL, key_hook_cb, 0, 0)

    # ---- timer: cursor tracking + keyboard polling -------------------
    timer = Timer()
    timer.Interval = 16
    key_repeat = {}
    KEY_REPEAT_DELAY = 0.22
    KEY_REPEAT_INTERVAL = 0.035

    def on_tick(sender, args):
        ESC = 0x1B; SHIFT = 0x10; CKEY = 0x43; AKEY = 0x41
        LEFT = 0x25; UP = 0x26; RIGHT = 0x27; DOWN = 0x28

        if key_state[ESC]:
            cleanup(); return
        if key_state[SHIFT]:
            if not getattr(on_tick, "_shift_dn", False):
                mode[0] = (mode[0] + 1) % len(MODES)
                mag.Invalidate()
            on_tick._shift_dn = True
        else:
            on_tick._shift_dn = False
        if key_state[CKEY]:
            if not getattr(on_tick, "_c_dn", False):
                r, g, b = last_rgb[0]
                pyperclip.copy(_display(MODES[mode[0]], r, g, b)[1])
                result[0] = PICK_CANCELLED
                cleanup()
                return
            on_tick._c_dn = True
        else:
            on_tick._c_dn = False
        if key_state[AKEY]:
            if not getattr(on_tick, "_a_dn", False):
                sample_mode[0] = (sample_mode[0] + 1) % len(SAMPLE_MODES)
                mag.Invalidate()
            on_tick._a_dn = True
        else:
            on_tick._a_dn = False

        now = time.monotonic()
        for key, attr, dx, dy in (
            (LEFT, "_left_dn", -1, 0),
            (RIGHT, "_right_dn", 1, 0),
            (UP, "_up_dn", 0, -1),
            (DOWN, "_down_dn", 0, 1),
        ):
            if key_state[key]:
                if not getattr(on_tick, attr, False):
                    move_pick(dx, dy)
                    key_repeat[attr] = now + KEY_REPEAT_DELAY
                elif now >= key_repeat.get(attr, now + KEY_REPEAT_DELAY):
                    move_pick(dx, dy)
                    key_repeat[attr] = now + KEY_REPEAT_INTERVAL
                setattr(on_tick, attr, True)
            else:
                setattr(on_tick, attr, False)
                key_repeat.pop(attr, None)

        pos = Control.MousePosition
        cx, cy = pos.X, pos.Y
        if (cx, cy) == last_pos[0]:
            return
        last_pos[0] = (cx, cy)
        place_mag(cx, cy)
        mag.Invalidate()

    timer.Tick += on_tick

    # ---- cleanup ------------------------------------------------------
    def cleanup():
        try: ctypes.windll.user32.UnhookWindowsHookEx(hook_handle)
        except: pass
        try: ctypes.windll.user32.UnhookWindowsHookEx(key_hook_handle)
        except: pass
        try: timer.Stop(); timer.Dispose()
        except: pass
        for ov in overlay_forms:
            try: ov.Close()
            except: pass
        overlay_forms[:] = []
        try: snapshot.Dispose()
        except: pass
        try: mag.Close()
        except: pass

    # ---- go -----------------------------------------------------------
    for screen in Screen.AllScreens:
        ov = create_overlay(screen)
        overlay_forms.append(ov)
        ov.Show()
    place_mag(*last_pos[0])
    mag.Invalidate()
    mag.Show()
    timer.Start()
    Application.Run(mag)
    return result[0]


# ---------------------------------------------------------------------------
#  subprocess entry point
# ---------------------------------------------------------------------------
def main():
    for line in sys.stdin:
        cmd = line.strip().upper()
        if cmd == "PICK":
            try:
                Application.EnableVisualStyles()
                print(run(), flush=True)
            except Exception:
                print(PICK_CANCELLED, flush=True)
        elif cmd == "EXIT":
            break

main()
'''


_HELPER_LOCK = threading.Lock()
_HELPER_PROCESS = None


def _spawn_picker_process():
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if getattr(sys, "frozen", False):
        return subprocess.Popen(
            [sys.executable, "--picker-helper"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
            creationflags=creationflags,
        )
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
        process = _HELPER_PROCESS
        _HELPER_PROCESS = None
        if process is None:
            return
        stdin = getattr(process, "stdin", None)
        try:
            if stdin and not stdin.closed:
                stdin.write("EXIT\n")
                stdin.flush()
        except Exception:
            pass
        try:
            process.wait(timeout=0.2)
        except Exception:
            try:
                process.terminate()
            except Exception:
                pass
        for stream in (stdin, getattr(process, "stdout", None), getattr(process, "stderr", None)):
            try:
                if stream and not stream.closed:
                    stream.close()
            except Exception:
                pass


atexit.register(_stop_picker_process)


def prewarm_picker_process():
    _ensure_picker_process()


def cancel_screen_pick():
    _stop_picker_process()


def _request_pick() -> str:
    process = _ensure_picker_process()
    if process and process.stdin and process.stdout:
        try:
            process.stdin.write("PICK\n")
            process.stdin.flush()
            result = process.stdout.readline()
            if not result:
                return PICK_CANCELLED if process.poll() is not None else PICK_ERROR
            return result.strip()
        except Exception:
            _stop_picker_process()
            if not getattr(sys, "frozen", False):
                return PICK_ERROR

    if getattr(sys, "frozen", False):
        import tempfile
        tmp = tempfile.NamedTemporaryFile(mode="w", delete=False, suffix=".txt")
        tmp.close()
        env = os.environ.copy()
        env["OH_MY_OKLCH_RESULT_FILE"] = tmp.name
        p = subprocess.Popen(
            [sys.executable, "--picker-subprocess", tmp.name],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            p.wait(timeout=30)
            with open(tmp.name, "r") as f:
                result = f.read().strip()
            try:
                os.unlink(tmp.name)
            except Exception:
                pass
            return result if result else PICK_CANCELLED
        except Exception:
            try:
                os.unlink(tmp.name)
            except Exception:
                pass
            try:
                p.terminate()
            except Exception:
                pass
            return PICK_ERROR

    return PICK_ERROR


def pick_screen_color() -> str:
    result = _request_pick()
    if result.startswith("#"):
        return result
    if result == PICK_CANCELLED:
        return PICK_CANCELLED
    return PICK_ERROR
