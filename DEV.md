# oh-my-oklch 开发文档

## 项目概述

`oh-my-oklch` 是一个面向桌面绘画软件场景的轻量悬浮取色器，当前定位已经收敛为：

- 只服务 `OKLCH` 工作流，不再把 `RGB / HEX / 历史 / 色板` 作为主界面核心
- 主界面以 `3 个滑块 + 当前颜色结果区 + 取色 / 复制` 为主
- 运行形态是窄竖版、无边框、可拖拽的小窗，方便悬浮在 `CSP / Photoshop / SAI` 上方

当前技术栈：

- 窗口容器：`pywebview`（Windows 下实际走 WinForms / WebView2）
- 后端：`Python`
- 前端：`HTML / CSS / 原生 JavaScript`
- 屏幕取色：`tkinter + Pillow` 常驻 helper 子进程

核心设计原则：

- 色彩数学全部放在前端 `JS` 执行，避免频繁 bridge 往返
- Python 只负责浏览器做不到的系统能力：窗口控制、剪贴板、屏幕取色、色板文件
- 主界面视觉优先强调“小而专注”，避免铺满屏幕的图表和冗余信息

---

## 当前目录结构

```text
oh-my-oklch/
├── app.py                # 入口，创建 pywebview 窗口，当前是竖版尺寸
├── bridge.py             # Python ↔ JS bridge，承接窗口控制/取色/剪贴板/色板
├── colorMath.py          # 旧 Python 色算模块，当前主界面不依赖
├── screengrab.py         # 屏幕取色器，当前为 tkinter + Pillow helper 子进程方案
├── requirements.txt      # numpy / pywebview / pyperclip / Pillow
└── web/
    ├── index.html        # 主界面结构，已收敛为 OKLCH-only
    ├── css/style.css     # 竖版轻量面板样式
    └── js/
        ├── color.js      # 核心色算：OKLCH ↔ sRGB、gamut 判断、gamut mapping
        ├── app.js        # 主逻辑：状态管理、滑块交互、渐变渲染、取色/复制
        ├── chart.js      # 旧图表模块，仍在仓库中，但已不是当前主界面核心
        └── harmony.js    # 旧配色模块，仍被引入，但当前页面无实际入口
```

---

## 架构分工

```text
┌── JS（前端）────────────────────────────┐
│ color.js                               │
│ ├─ OKLCH → sRGB / HEX                  │
│ ├─ HEX → OKLCH                         │
│ ├─ gamutCheck()                        │
│ ├─ mapToSrgbGamut()                    │
│ └─ batchPanelOklchToRgb()              │
│                                         │
│ app.js                                  │
│ ├─ 状态管理：L / C / H / hex / gamut    │
│ ├─ 3 个滑块输入、滚轮、拖拽、锁定       │
│ ├─ 滑块渐变绘制与超界留白               │
│ ├─ 白色边界吸附                         │
│ ├─ 当前颜色面板刷新                     │
│ └─ 触发 bridge：复制 / 取色 / 窗口控制   │
└─────────────────────────────────────────┘

┌── Python（系统层）─────────────────────┐
│ app.py                                 │
│ └─ 创建 pywebview 窗口                  │
│                                         │
│ bridge.py                               │
│ ├─ copy_to_clipboard()                 │
│ ├─ start_screen_pick()                 │
│ ├─ get_pending_pick()                  │
│ ├─ toggle_on_top() / get_on_top()      │
│ ├─ minimize_window() / close_window()  │
│ └─ 色板存取与 .ase 导出                 │
│                                         │
│ screengrab.py                           │
│ └─ 常驻 helper 子进程执行屏幕取色        │
└─────────────────────────────────────────┘
```

关键结论：

- 高频交互都在前端本地完成，滑块拖动不会受 Python 调用影响
- Python 仍然保留色板相关接口，但当前主界面已经不再暴露这些能力
- `chart.js` / `harmony.js` 目前属于遗留模块，可后续再决定是否清理

---

## 主界面现状

当前 `web/index.html` 的结构已经从早期“图表 + 色板 + 配色”收敛为以下三段：

1. 顶部标题栏
   - 置顶切换
   - 最小化
   - 关闭
2. 中部 3 张滑块卡片
   - `Lightness / Chroma / Hue`
   - 每张卡片包含标题、锁定按钮、输入框、渐变滑块
3. 下方结果区与工具栏
   - 当前颜色预览
   - `oklch(...)` 文本
   - `#HEX`
   - `取色`
   - `复制 OKLCH`

这套布局是为桌面悬浮场景服务的，不再追求完整编辑器面板，而是追求快速、稳定、少占屏幕。

---

## app.py

`app.py` 只做一件事：创建主窗口并挂载 `Bridge`。

当前窗口参数：

- 宽高：`360 x 660`
- 最小尺寸：`320 x 520`
- `frameless=True`
- `on_top=True`
- `easy_drag=True`

这说明当前产品已经明确转向窄竖版悬浮窗，而不是横向面板。

---

## 规划中：窗口缩放能力（暂不实现）

当前已经确认，后续如果要增加“拖拽边角缩放显示区域和比例”的能力，推荐采用下面这套方案。该方案当前仅作为设计记录，暂不进入实现阶段。

### 目标

- 用户可通过窗口右下角的拖拽手柄调整悬浮窗大小
- 缩放时不仅改变外层窗口尺寸，也同步调整内部 UI 比例
- 默认保持当前竖版比例，避免面板被拉坏
- 后续可扩展为记忆上一次窗口尺寸

### 推荐实现方式

不要只做纯 CSS `transform: scale()`，也不要只修改外层窗口大小。

推荐方案是：

- 前端增加右下角缩放手柄
- 前端拖拽时实时计算新尺寸
- 通过 Python bridge 修改 `pywebview` 外层窗口大小
- 同时通过 CSS 变量同步调整内部 UI 比例

这样做的原因：

- 外层窗口是真实变大变小，交互边界不会错位
- 内部控件能跟着缩放，不会出现“窗口很大但控件很小”的割裂感
- 现有窄竖版布局可以继续保持一致的视觉语言

### 建议交互规则

- 默认从右下角拖拽缩放
- 默认锁定当前竖版比例
- 按住 `Shift` 时允许自由缩放
- 设置最小尺寸和最大尺寸，避免控件挤爆或拉得过空

建议仍以当前基准窗口为缩放参考：

- 基准宽度：`360`
- 基准高度：`660`

### 分层实现思路

#### 1. `web/index.html`

- 增加一个右下角缩放手柄，例如 `resize-handle`

#### 2. `web/css/style.css`

- 为缩放手柄提供视觉样式和 `nwse-resize` 光标
- 增加全局 CSS 变量，例如 `--ui-scale`
- 让关键 UI 尺寸跟随 `--ui-scale` 调整：
  - 面板 padding
  - 结果区预览高度
  - 滑块高度
  - 输入框字号
  - 间距与圆角

不建议直接对整个 `#app` 做整体 `transform`，因为这样会让视觉尺寸和真实点击区域脱节。

#### 3. `src/ts/app.ts`

- 监听缩放手柄的 `mousedown / mousemove / mouseup`
- 计算拖拽位移
- 根据位移生成新的窗口宽高
- 默认按固定比例同步另一边尺寸
- 调用 bridge，例如：
  - `resize_window(width, height)`
- 同时根据新尺寸更新 `--ui-scale`

建议这里加节流，避免拖拽时频繁 bridge 调用。

#### 4. `bridge.py`

- 新增 `resize_window(width, height)`
- 可选新增 `get_window_size()`

实现时需要：

- 在 UI 线程里修改 WinForms 原生窗口尺寸
- 做最小尺寸和最大尺寸限制
- 必要时走 `native.Invoke(...)`
- 如果 `pywebview` 默认链路不稳定，可参考当前置顶切换方案，直接操作原生窗口

#### 5. `app.py`

- 保留当前 `min_size`
- 可根据最终体验补充更合理的窗口最大尺寸约束

### UI 比例计算建议

建议把当前窗口视为基准尺寸：

```text
baseWidth = 360
baseHeight = 660
```

缩放比例可以取：

```text
scale = min(currentWidth / baseWidth, currentHeight / baseHeight)
```

然后写入：

```text
document.documentElement.style.setProperty("--ui-scale", String(scale))
```

这样可以保证：

- 缩放时整体观感一致
- 字体、间距、色块、滑块手柄同步变化
- 不需要重写整套布局

### 风险与注意事项

- 前端拿到的 `window.innerWidth` 不一定等于外层原生窗口尺寸
- 拖拽时 bridge 调用过密可能造成卡顿
- 帮助浮层、绝对定位提示、底部工具栏都要重新验证在不同尺寸下的表现
- 如果只做窗口缩放，不做内部 UI 比例联动，界面会显得空
- 如果只做 CSS 缩放，不改真实窗口大小，交互边界可能不自然

### 建议开发顺序

后续真正开始实现时，建议按下面顺序推进：

1. 先加右下角缩放手柄
2. 先实现“真实窗口尺寸变化”
3. 再加“固定纵横比”
4. 最后补 `--ui-scale` 驱动的内部控件联动缩放
5. 如果体验稳定，再追加“记忆上一次窗口尺寸”

---

## color.js

`color.js` 是当前最关键的数学核心，负责所有主界面颜色结果。

当前对外重点能力：

- `oklchToHex(L, C, H)`
- `hexToOklch(hex)`
- `gamutCheck(L, C, H)`
- `mapToSrgbGamut(L, C, H)`
- `batchPanelOklchToRgb(triples)`

和早期版本相比，当前最重要的变化是：

- 不再简单把超界结果直接 clamp 后显示
- 当前会先通过 `mapToSrgbGamut()` 回退 `C`，把颜色映射回 `sRGB` 可显示边界
- 滑块渐变和结果面板都基于这个策略输出，因此整体更稳定，不会像早期那样过度艳、过度黑

`gamutCheck()` 仍会返回：

- `srgb`
- `p3`
- `out`

这个结果用于主界面提示和滑块超界区域留白。

---

## app.js

`app.js` 是当前主界面的交互中枢。

### 状态模型

```js
state = {
  L: 0.92,
  C: 0.05,
  H: 320,
  hex: "#F3DCF7",
  gamut: "srgb",
  lockL: false,
  lockC: false,
  lockH: false,
}
```

### 当前参数

```js
RANGES = { L: [0, 1], C: [0, 0.47], H: [0, 360] }
STEPS = { L: 0.001, C: 0.001, H: 0.1 }
PRECISIONS = { L: 3, C: 3, H: 1 }
SLIDER_SAMPLES = 160
```

说明：

- `L / C` 已支持千分位精度
- `H` 使用 `0.1` 步长
- 滑块渐变渲染采样数为 `160`

### 主要职责

- `setOKLCH()`：写入状态并统一刷新 UI
- `updateSwatch()`：刷新当前颜色区，并同步滑块 thumb 当前色
- `updateSliderUI()`：同步输入框值与 thumb 位置
- `renderSliderGradient()`：绘制每一轴的渐变条
- `updateSliderSnapPoints()`：根据 `srgb` 边界生成吸附点
- `getSnappedAxisValue()`：拖动时对白色边界做轻吸附
- `startPick()`：触发 Python 屏幕取色并轮询结果

### 当前交互特性

- 输入框支持直接输入表达式
- 输入框支持鼠标滚轮调值
- `Shift` 微调，`Ctrl / Meta` 粗调
- 滑块超出 `sRGB` 的区段直接留白
- 接近 `sRGB` 白色边界时有轻吸附
- 3 个滑块 thumb 中心显示当前颜色，而不是固定灰色
- `超出 sRGB` 提示已改成绝对定位浮层，不再挤占正文布局

---

## bridge.py

`bridge.py` 当前负责三类事情：

### 1. 窗口控制

- `toggle_on_top()`
- `get_on_top()`
- `minimize_window()`
- `close_window()`

这里已经绕开了单纯依赖 `pywebview` 的 `on_top` setter，改成：

- 同步 `native.TopMost`
- 调用 `SetWindowPos`
- 手动维护 `_on_top_state`

这么做是因为 Windows 下反复切换置顶时，原始链路曾出现卡死问题。

### 2. 屏幕取色

- `start_screen_pick()`
- `get_pending_pick()`

当前流程：

1. 隐藏主窗口
2. 后台线程调用 `pick_screen_color()`
3. 前端轮询 `get_pending_pick()`
4. 成功后恢复主窗口，并把 hex 回传前端

`set_window()` 里还会预热屏幕取色 helper，降低首次启动等待。

### 3. 遗留色板能力

虽然当前主界面已经不再强调色板，但 bridge 仍保留：

- `list_palettes()`
- `save_palette()`
- `load_palette()`
- `delete_palette()`
- `export_ase()`

这些接口暂时不影响现有主界面，可视为保留能力。

---

## screengrab.py

`screengrab.py` 的实现已经不是早期文档里的“纯 Win32 GDI 窗口消息循环”。

当前真实方案是：

- 启动一个常驻 Python helper 子进程
- helper 内部使用 `tkinter + Pillow`
- 用 `ImageGrab.grab(all_screens=True)` 获取全屏截图
- 用独立顶层窗口绘制放大镜与信息面板
- 通过标准输出把结果回传主进程

### 当前重点能力

- DPI aware，降低缩放导致的坐标偏移
- 兼容多显示器虚拟桌面坐标
- 放大镜使用像素格，而不是单纯十字线
- 下方信息面板支持：
  - `HEX`
  - `RGB`
  - `HSV`
  - `OKLCH`
- 键盘交互：
  - `Shift` 切换显示格式
  - `C` 复制当前颜色

### 当前链路

1. 主进程预热 helper
2. 用户点击“取色”
3. 主窗口隐藏
4. helper 接管屏幕交互
5. 用户点击采样
6. 返回 `#RRGGBB`
7. 前端转回 `OKLCH` 并刷新主界面

---

## chart.js 与 harmony.js

这两个文件当前都还在仓库中，但已经不是主界面主路径：

- `chart.js`：旧 3 切片色彩图模块，当前页面结构已不再使用
- `harmony.js`：旧配色模块，代码里有空节点保护，因此当前不会报错

后续如果继续做产品收敛，可以考虑：

- 删除未使用 UI
- 或保留文件但明确标记为实验/备用模块

---

## 运行方式

```powershell
cd D:\Creative\colorSelectorOKLCH
.\oh-my-oklch\.venv\Scripts\python.exe oh-my-oklch\app.py
```

---

## 调试建议

### 调试主界面

重点关注：

- `web/js/app.js`
- `web/js/color.js`
- `web/css/style.css`
- `web/index.html`

这四个文件决定当前大部分产品体验。

### 调试屏幕取色

可以直接单独调用：

```powershell
.\oh-my-oklch\.venv\Scripts\python.exe -c "
import sys; sys.path.insert(0, 'oh-my-oklch')
from screengrab import pick_screen_color
print(pick_screen_color())
"
```

如果单独运行正常，但嵌回主程序异常，优先检查：

- 主窗口隐藏/恢复时机
- helper 预热状态
- 多显示器和 DPI 映射
- `get_pending_pick()` 轮询链路

---

## 色板文件位置

色板仍然保存在：

```text
%APPDATA%\oh-my-oklch\palettes\<name>.json
```

`.ase` 导出文件也在同一目录。

这部分目前属于保留能力，不是当前主界面重点。

---

## 依赖

```text
numpy         # 旧 Python 色算和矩阵工具
pywebview     # 桌面窗口容器
pyperclip     # 剪贴板
Pillow        # 屏幕抓取与取色 helper
```

说明：

- 当前实际依赖已经包含 `Pillow`
- 屏幕取色会使用系统自带的 `tkinter`
- 文档中不应再描述为“无 Pillow、无 tkinter”
