# oh-my-oklch

一个面向桌面绘画场景的悬浮式 `OKLCH` 取色器。

它的核心目标不是做一套大而全的配色面板，而是提供一个小、快、可长期悬浮在绘画软件上方的取色工具：

- 直接编辑 `L / C / H`
- 实时显示当前颜色与 `OKLCH / HEX / HSV / HSL`
- 支持屏幕取色
- 支持窗口置顶、拖拽、右下角缩放
- 根据窗口高度在多档布局之间自适应切换

## 当前技术栈

- 桌面容器：`pywebview`
- 后端：`Python`
- 前端：`TypeScript + HTML + CSS + 原生 DOM`
- 屏幕取色：`pythonnet + WinForms`
- 剪贴板：`pyperclip`

## 主要特性

- `OKLCH` 三滑块编辑：`Lightness / Chroma / Hue`
- 窗口自适应布局：`layout-low / layout-mid / layout-high`
- 多视图切换：`minimal / bridge / regular`
- 当前颜色信息区支持紧凑展示，长 `oklch(...)` 不再轻易挤爆布局
- 色域状态提示：区分 `sRGB` 与 `P3`
- 滑块轨道显示 `sRGB / P3` 边界虚线
- 右下角原生窗口缩放
- 屏幕取色支持预热 helper，减少打包后首次进入等待

## 项目结构

```text
oh-my-oklch/
├── app.py                 # 应用入口，同时处理 frozen picker helper / subprocess 分流
├── bridge.py              # Python ↔ WebView bridge，负责窗口控制、取色、设置与色板
├── screengrab.py          # 屏幕取色 helper，基于 pythonnet + WinForms
├── src/ts/
│   ├── app.ts             # 前端主逻辑、布局切换、滑块交互、取色轮询
│   └── color.ts           # OKLCH 与色域相关计算
├── web/
│   ├── index.html         # 主界面结构
│   ├── css/style.css      # UI 与多档布局样式
│   ├── js/app.js          # TypeScript 编译产物
│   └── icons/             # 窗口与界面图标
├── RESIZE_LAYOUT_NOTES.md # 本轮窗口拖拽与自适应布局记录
├── requirements.txt       # Python 依赖
├── package.json           # 前端构建脚本
└── tsconfig.json          # TypeScript 配置
```

## 本地开发

### 1. 安装 Python 依赖

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 2. 安装前端依赖

```powershell
npm install
```

### 3. 编译前端

```powershell
npm run build
```

如果你修改了 `src/ts/app.ts` 或 `src/ts/color.ts`，需要重新编译，生成最新的 `web/js/app.js`。

### 4. 启动应用

```powershell
.venv\Scripts\python.exe app.py
```

## 屏幕取色实现说明

当前屏幕取色链路与旧文档不同，真实实现如下：

1. 前端点击取色，调用 `bridge.py`
2. 主窗口临时隐藏
3. `bridge.py` 调用 `screengrab.py`
4. `screengrab.py` 优先复用常驻 picker helper
5. helper 使用 `pythonnet + WinForms` 接管屏幕交互
6. 用户点击后返回 `#RRGGBB`
7. 前端再将结果转换并刷新到当前 `OKLCH` 状态

为改善打包后的响应速度，当前版本还做了两件事：

- 主窗口创建后后台预热 picker helper
- frozen 模式下优先走 `--picker-helper` 常驻进程，而不是每次重新冷启动一个新进程

## 构建与打包注意

- 前端源码在 `src/ts/`，运行时页面实际加载的是 `web/js/`
- `screengrab.py` 顶层显式保留了 `colorsys` 导入，用于避免打包时漏收动态脚本依赖
- `app.py` 保留了 `--picker-helper` 与 `--picker-subprocess` 两个入口：
  - `--picker-helper`：常驻 helper 主路径
  - `--picker-subprocess`：兜底 fallback

如果后续增加打包脚本，建议把图标资源 `web/icons/app.ico` 一并纳入。

## 文档

- `DEV.md`：历史开发记录，部分内容已过时，只适合作为背景参考
- `RESIZE_LAYOUT_NOTES.md`：本轮窗口拖拽、自适应布局、遇到的问题与理想效果记录

## 当前状态

当前版本已经完成以下收敛：

- 主界面聚焦 `OKLCH` 工作流
- 多档布局与窗口缩放可用
- 色域提示与边界可视化可用
- 打包后的屏幕取色主链路可用，且性能已明显改善

仍然值得后续继续打磨的部分主要是：

- 低档到中档的切换手感
- 中档到高档的舒展体验
- 多档布局改动时的回归稳定性
