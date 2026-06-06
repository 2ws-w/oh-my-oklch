# REASONIX.md — oh-my-oklch

## Stack

- **Python 3** — entry point + system layer (pywebview, clipboard, screen pick, global hotkeys)
- **pywebview** — desktop window container (WinForms / WebView2 on Windows)
- **TypeScript 5** — frontend logic, compiled to plain JS via `tsc` (no bundler)
- **pythonnet** — .NET CLR bridge for WinForms screen picker + Win32 window control
- **tkinter** — no longer used (screen picker was migrated to WinForms)

## Layout

```
app.py                # entry point: creates pywebview window (dynamic size from settings)
bridge.py             # Python↔JS bridge: clipboard, screen pick, window control, global hotkeys, settings persistence
screengrab.py         # pythonnet/WinForms screen picker: per-monitor frozen overlays + WH_MOUSE_LL hook
requirements.txt      # Python deps: numpy, pywebview, pyperclip, Pillow, pythonnet
package.json          # npm deps: TypeScript only
tsconfig.json         # TS config: ES2020, strict, no modules, src/ts/ → web/js/
src/ts/               # TypeScript source (app.ts, color.ts, global.d.ts)
web/                  # static frontend: index.html, css/style.css, compiled js/, icons/
DEV.md                # developer documentation (partially outdated — describes old tkinter picker)
RESIZE_LAYOUT_NOTES.md # detailed record of adaptive layout and resize development
```

## Commands

```
npm run build       # tsc -p tsconfig.json  → compiles src/ts/* → web/js/*
npm run typecheck   # tsc -p tsconfig.json --noEmit
```

Run the app:
```
.venv\Scripts\python.exe app.py
```

## Conventions

- **Color math lives in frontend.** All OKLCH↔sRGB conversion runs in JS (`web/js/color.js` compiled from `src/ts/color.ts`). Python only handles system-level features.
- **No bundler, no ES modules.** Each `.ts` file is an IIFE (`"module": "none"` in tsconfig) that attaches to `window`. Load order matters in `index.html`.
- **`src/ts/` → `web/js/` is a build artifact.** Never edit `web/js/` by hand; edit `src/ts/` and run `npm run build`.
- **Bridge methods are public Python methods** on `Bridge` class — auto-exposed to JS as `pywebview.api.<method>()`.
- **`global.d.ts`** declares the shared types (`Axis`, `SliderState`, `OKLCHApi`, etc.) and the `window` augmentations used across TS files.
- **pythonnet for screen picking only.** The screen picker subprocess (`screengrab.py`) uses pythonnet to run WinForms. The main process uses pythonnet for window control (`bridge.py`).
- **Settings are persisted** to `%APPDATA%/oh-my-oklch/settings.json`. Managed by `Bridge._load_settings()` / `_save_settings()`.

## Screen Picker Architecture

The screen picker was completely rewritten from tkinter to pythonnet + WinForms:

```
Main process (pywebview)
  └─ bridge.py: start_screen_pick() → spawn background thread
       └─ screengrab.py: persistent helper subprocess
            └─ _PICKER_SCRIPT (inline Python, runs via `python -c`)
                 ├─ WinForms Form per monitor (frozen screenshot overlay)
                 ├─ WinForms magnifier Form (GDI+ pixel grid + info panel)
                 ├─ WH_MOUSE_LL hook: blocks WM_LBUTTONDOWN / WM_RBUTTONDOWN
                 ├─ WH_KEYBOARD_LL hook: intercepts Esc/Shift/C/A/arrow keys
                 ├─ Timer 16ms: cursor tracking + keyboard polling
                 └─ Graphics.CopyFromScreen → 1px or 3×3 averaged sample
```

Key differences from the old tkinter version:
- No `ImageGrab.grab()` — uses `Graphics.CopyFromScreen` via .NET
- No `GetCursorPos` DPI issues — WinForms `Screen.AllScreens` handles multi-monitor natively
- No fullscreen overlay form — each monitor gets its own frozen-screenshot overlay Form
- Clicks are intercepted globally via `WH_MOUSE_LL` hook, not overlay mouse events

## Frontend Layout System

The frontend has an adaptive multi-layout system driven by window height:

| Layout | Trigger | Characteristics |
|--------|---------|-----------------|
| `layout-minimal` | h < 312px | 3 compact sliders + swatch, no toolbar |
| `layout-bridge` | 312 ≤ h < 460 | Transitional: slightly larger sliders + compact swatch |
| `layout-compact` | 460 ≤ h < 580 | Full slider cards + swatch, toolbar appears |
| `layout-full` | h ≥ 580 | Expands to full-size preview + toolbar |

Three DOM views (`minimal`, `bridge`, `regular`) are swapped via CSS crossfade transitions. CSS custom properties (e.g. `--minimal-grow-progress`, `--bridge-grow-progress`) drive smooth intra-layout growth using `lerp()` math.

### Window Resize
- Bottom-right resize handle triggers native Windows resize via `bridge.start_window_resize()` (Win32 `HTBOTTOMRIGHT`)
- Minimum window size: 240 × 248 px (enforced in Python)
- Window size is persisted to settings and restored on next launch

## Global Hotkey

- `Ctrl+1` (configurable) triggers screen pick globally via `RegisterHotKey` Win32 API
- Managed by `GlobalHotkeyManager` class in `bridge.py` — runs a dedicated message pump thread
- Hotkey is persisted to `settings.json` as `pick_hotkey`
- Frontend settings panel allows reconfiguration via `set_pick_hotkey` bridge method

## Watch out for

- **Edit source, not output.** `web/js/` is generated by `tsc`. Changes there will be overwritten on next build.
- **No npm install step for JS deps.** TypeScript is the only npm dependency; the frontend has zero runtime npm deps.
- **Python `.venv` activation** is required before running `app.py`.
- **Bridge is instantiated before the window** in `app.py`; `bridge.set_window()` is called after `create_window` to wire the native handle.
- **pythonnet must be available** both in the main process AND the picker subprocess (same venv).
- **Screen picker subprocess** uses `Application.Run()` WinForms message loop — all UI operations must happen on the same STA thread.
- **DEV.md is outdated** in parts — the screen picker section describes the old tkinter implementation. Refer to `screengrab.py` source and this REASONIX.md for current architecture.
- **`global.d.ts`** declares the shared types used across TS files.
- **`RESIZE_LAYOUT_NOTES.md`** contains the development narrative for the adaptive layout + window resize feature.
