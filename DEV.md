# oh-my-oklch 开发文档

## 项目概述

OKLCH 颜色取色器，浮在绘画软件（CSP/PS/SAI）上方，用于二次元绘画选色。

- 窗口：pywebview（Edge WebView2），无边框、始终置顶、可拖拽
- 后端：Python（仅处理系统级操作：剪贴板、文件 I/O、屏幕取色）
- 前端：HTML/CSS/JS（所有颜色计算在浏览器端完成，不走 Python）

---

## 目录结构

```
oh-my-oklch/
├── app.py                # 入口：创建 pywebview 窗口
├── bridge.py             # Python ↔ JS API（15 个方法）
├── colorMath.py          # 旧 pixnex 遗留的纯 NumPy 色算（当前未使用）
├── screengrab.py         # 屏幕取色器（纯 Win32 GDI，有问题！）
├── requirements.txt      # numpy, pywebview, pyperclip
└── web/
    ├── index.html        # 主布局
    ├── css/style.css     # 浅色主题
    └── js/
        ├── color.js      # ★ 核心：纯 JS 的 OKLCH ↔ sRGB 全套色算
        ├── app.js        # ★ 主逻辑：状态管理、滑块、格式、色板
        ├── chart.js      # ★ 3 切片 Canvas 图 + 拖拽取色
        └── harmony.js    # 配色方案（互补/三角/邻近）
```

---

## 架构：JS/Python 分工

```
┌── JS 端（浏览器）──────────────┐    ┌── Python 端 ────────────┐
│                                │    │                         │
│  color.js                     │    │  bridge.py              │
│  ├─ OKLCH.oklchToHex(L,C,H)   │    │  ├─ copy_to_clipboard() │
│  ├─ OKLCH.hexToOklch(hex)     │    │  ├─ close_window()     │
│  ├─ OKLCH.gamutCheck(L,C,H)   │    │  ├─ minimize_window()  │
│  ├─ OKLCH.batchOklchToRgb()   │    │  ├─ list_palettes()    │
│  └─ 全部在浏览器主线程同步执行   │    │  ├─ save_palette()     │
│     零 bridge 调用 = 零延迟     │    │  ├─ load_palette()     │
│                                │    │  ├─ export_ase()       │
│  app.js                       │    │  ├─ start_screen_pick()│
│  ├─ 状态管理 (L/C/H/hex)       │    │  └─ get_pending_pick() │
│  ├─ 滑块交互 + 渐变条渲染       │    │                         │
│  ├─ 格式切换 (HEX/RGB/OKLCH)   │    │  screengrab.py         │
│  ├─ 颜色历史 (localStorage)    │    │  └─ pick_screen_color() │
│  └─ 色板管理 UI                │    │     (Win32 GDI 取色)    │
│                                │    │                         │
│  chart.js                     │    │                         │
│  ├─ 3 切片图渲染 (80×80→放大)  │    │                         │
│  ├─ sRGB 色域边界线             │    │                         │
│  └─ 拖拽取色 (mousedown→move)  │    │                         │
│                                │    │                         │
│  harmony.js                   │    │                         │
│  └─ 配色方案色块生成            │    │                         │
└────────────────────────────────┘    └─────────────────────────┘
```

**关键设计决策：** 色算全在 JS 端。Python 只做浏览器做不到的事（剪贴板、文件读写、Win32 取色）。这意味着滑块拖动、图表渲染、格式切换都是毫秒级——没有进程间通信延迟。

---

## 各模块详解

### color.js — 纯 JS 色算引擎

暴露全局对象 `OKLCH`，包含：

| 方法 | 参数 | 返回 |
|------|------|------|
| `oklchToHex(L, C, H)` | `0≤L≤1, 0≤C≤0.47, 0≤H≤360` | `"#RRGGBB"` |
| `oklchToSrgb(L, C, H)` | 同上 | `[r, g, b]` gamma-encoded |
| `hexToOklch(hex)` | `"#RRGGBB"` | `{L, C, H}` |
| `gamutCheck(L, C, H)` | 同上 | `"srgb"` / `"p3"` / `"out"` |
| `batchOklchToRgb(triples)` | `[[L,C,H], ...]` | `[[r,g,b], ...]` clamped |

内部流程：sRGB → gamma decode → LMS(M1) → cbrt → OKLab(M2) → LCH

矩阵来自标准 Oklab 规范，与 colorMath.py 完全一致。

### app.js — 主逻辑

**状态对象：**
```js
state = { L: 0.63, C: 0.17, H: 280, hex: "#...", gamut: "srgb",
          lockL: false, lockC: false, lockH: false }
```

**核心函数：**
- `setOKLCH(L, C, H)` — 更新状态（锁定维度不更新），刷新全部 UI
- `refreshUI()` — 更新色样 + 滑块 + 锁定按钮 + 渐变条 + 格式显示
- `renderSliderGradients()` — 用 `OKLCH.batchOklchToRgb` 绘制每个滑块下方的渐变条
- `addToHistory(hex)` — 写入 localStorage，渲染历史色点

**bridge 调用（仅有这 5 处）：**
- `copy_to_clipboard` — 复制按钮
- `start_screen_pick` / `get_pending_pick` — 取色按钮
- `list_palettes` / `save_palette` / `load_palette` / `delete_palette` / `export_ase` — 色板管理
- `close_window` — 关闭按钮
- `minimize_window` — 最小化按钮

### chart.js — 3 切片图

三个 Canvas，每个对应一个固定维度的 2D 截面：

| chart | X 轴 | Y 轴 | 固定维度 |
|-------|------|------|---------|
| HC | Hue 0→360 | Chroma 0.47→0 | **L 固定** |
| HL | Hue 0→360 | Lightness 1→0 | **C 固定** |
| LC | Lightness 0→1 | Chroma 0.47→0 | **H 固定** |

**渲染流程：**
1. 以 80×80 分辨率计算 L/C/H 三元组
2. `OKLCH.batchOklchToRgb()` 批量转 RGB
3. 写入离屏 Canvas → `drawImage` 放大到显示尺寸（nearest-neighbour）
4. 画十字准星 + sRGB 色域边界虚线

**拖拽取色：** `mousedown` → 全局 `mousemove` 持续调用 `setOKLCH` → `mouseup` 停止。

### screengrab.py — 屏幕取色器（有问题！）

**当前实现：** 纯 Win32 API
1. `_capture_screen()` — GDI `BitBlt` 截取全屏到内存位图
2. 注册窗口类 → 创建全屏 `WS_EX_LAYERED` 窗口（30/255 透明度）
3. `WM_MOUSEMOVE` → 触发重绘放大镜
4. `WM_PAINT` → `StretchBlt` 绘制 8× 放大镜 + 十字准星 + 信息栏
5. `WM_LBUTTONDOWN` → `GetPixel` 取样 → 返回 hex

**已知问题：** 在 pywebview 的后台线程中运行 Win32 消息循环时，取色器窗口不响应或崩溃。

---

## 运行方式

```powershell
cd D:\Creative\colorSelectorOKLCH
.\oh-my-oklch\.venv\Scripts\python.exe oh-my-oklch\app.py
```

---

## 调试屏幕取色器

取色器是整个项目中最难调试的部分，因为它涉及线程 + Win32 API。

**方案 A：直接调试 screengrab.py**

```powershell
# 单独测试取色器（不经过 pywebview）
.\oh-my-oklch\.venv\Scripts\python.exe -c "
import sys; sys.path.insert(0,'oh-my-oklch')
from screengrab import pick_screen_color
print(pick_screen_color())
"
```

如果能正常弹出取色器并返回颜色 → 问题在 pywebview 线程交互
如果报错/卡死 → 问题在 Win32 API 本身

**方案 B：简化取色（无放大镜）**

如果方案 A 不通，可以替换为最简单的取色：隐藏窗口 → 等用户点击 → 取像素 → 恢复窗口。无放大镜，但稳定。

**方案 C：用外部工具取色**

在 bridge.py 的 `start_screen_pick` 中，改为调用系统取色器或第三方工具。

---

## 色板文件位置

色板以 JSON 格式保存在：
```
%APPDATA%\oh-my-oklch\palettes\<name>.json
```
导出 .ase 文件保存在同一目录。

---

## 依赖

```
numpy         # colorMath.py 需要（当前未使用，但保留供未来扩展）
pywebview     # 窗口容器
pyperclip     # 剪贴板
```

无 Pillow、无 tkinter、无 pyautogui——Python 端仅有上述 3 个依赖。
