/* oh-my-oklch — main application logic
 *
 * This file owns the OKLCH state, the three sliders, and all bridge-driven
 * system actions. Color math stays in the browser runtime through window.OKLCH.
 */

((): void => {
  "use strict";

  const LAYOUT_MODES = ["layout-high", "layout-mid", "layout-low"] as const;
  type LayoutMode = (typeof LAYOUT_MODES)[number];
  const VIEW_KEYS = ["minimal", "bridge", "regular"] as const;
  type ViewKey = (typeof VIEW_KEYS)[number];
  const LAYOUT_HEIGHTS: Record<LayoutMode, number> = {
    "layout-high": 590,
    "layout-mid": 408,
    "layout-low": 236,
  };
  const LAYOUT_VIEWS: Record<LayoutMode, ViewKey> = {
    "layout-high": "regular",
    "layout-mid": "bridge",
    "layout-low": "minimal",
  };
  const AXES: Axis[] = ["L", "C", "H"];
  const RANGES: Record<Axis, [number, number]> = { L: [0, 1], C: [0, 0.47], H: [0, 360] };
  const STEPS: Record<Axis, number> = { L: 0.001, C: 0.001, H: 0.01 };
  const PRECISIONS: Record<Axis, number> = { L: 3, C: 3, H: 2 };
  const LOCK_KEYS: Record<Axis, "lockL" | "lockC" | "lockH"> = {
    L: "lockL",
    C: "lockC",
    H: "lockH",
  };
  const SLIDER_SAMPLES = 160;
  const SNAP_THRESHOLD_PX = 6;
  const PICK_STATUS = {
    CANCELLED: "__CANCELLED__",
    ERROR: "__ERROR__",
  } as const;
  let gradientRenderFrame: number | null = null;

  const sliderSnapPoints: Record<Axis, SliderSnapPoint[]> = { L: [], C: [], H: [] };

  const state: SliderState = {
    L: 0.92,
    C: 0.05,
    H: 320,
    hex: "#F3DCF7",
    gamut: "srgb",
    lockL: false,
    lockC: false,
    lockH: false,
  };
  let currentPickHotkey = "Ctrl+1";
  let currentAccentColor = "#ae5fd2";
  let currentDefaultLayout = "high";

  function getColorMath(): OKLCHApi {
    if (!window.OKLCH) {
      throw new Error("OKLCH runtime is not loaded.");
    }

    return window.OKLCH;
  }

  function api<T = unknown>(method: string, ...args: unknown[]): Promise<T | null> {
    const bridge = window.pywebview?.api;
    const handler = bridge?.[method];

    if (typeof handler === "function") {
      return handler(...args) as Promise<T>;
    }

    return Promise.resolve(null);
  }

  function query<T extends Element>(selector: string, parent: ParentNode = document): T | null {
    return parent.querySelector<T>(selector);
  }

  function queryAll<T extends Element>(selector: string, parent: ParentNode = document): T[] {
    return Array.from(parent.querySelectorAll<T>(selector));
  }

  function getSliderCards(axis: Axis): HTMLElement[] {
    return queryAll<HTMLElement>(`.slider-card[data-axis="${axis}"]`);
  }

  const topmostButton = document.getElementById("btn-toggle-topmost") as HTMLButtonElement | null;
  const copyButton = document.getElementById("btn-copy") as HTMLButtonElement | null;
  const copyLabel = copyButton?.querySelector<HTMLElement>(".btn-label") ?? null;
  const pickButton = document.getElementById("btn-pick") as HTMLButtonElement | null;
  const settingsButton = document.getElementById("btn-settings") as HTMLButtonElement | null;
  const closeButton = document.getElementById("btn-close") as HTMLButtonElement | null;
  const minButton = document.getElementById("btn-min") as HTMLButtonElement | null;
  const resizeHandle = document.getElementById("window-resize-handle") as HTMLElement | null;
  const appRoot = document.getElementById("app") as HTMLElement | null;
  const panelStage = query<HTMLElement>(".panel-stage");
  const panelViews = queryAll<HTMLElement>(".panel-view");
  let activeViewKey: ViewKey = "regular";
  let panelViewLeaveTimer: number | null = null;
  let panelViewEnterFrame: number | null = null;

  function roundToStep(value: number, step: number): number {
    return Math.round(value / step) * step;
  }

  function clamp01(value: number): number {
    return Math.max(0, Math.min(1, value));
  }

  function lerp(start: number, end: number, progress: number): number {
    return start + (end - start) * progress;
  }

  function clampAxisValue(axis: Axis, value: number): number {
    const range = RANGES[axis];
    return Math.max(range[0], Math.min(range[1], value));
  }

  function isAxisLocked(axis: Axis): boolean {
    return state[LOCK_KEYS[axis]];
  }

  function setAxisLocked(axis: Axis, value: boolean): void {
    state[LOCK_KEYS[axis]] = value;
  }

  function sanitizeAxisValue(axis: Axis, value: number): number {
    const rounded = roundToStep(clampAxisValue(axis, value), STEPS[axis]);
    return Number(rounded.toFixed(PRECISIONS[axis]));
  }

  function formatAxisValue(axis: Axis, value: number): string {
    const formatted = sanitizeAxisValue(axis, value).toFixed(PRECISIONS[axis]);

    if (axis === "H") {
      return formatted;
    }

    return formatted.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
  }

  function getLayoutMode(): LayoutMode {
    for (const mode of LAYOUT_MODES) {
      if (document.body.classList.contains(mode)) {
        return mode;
      }
    }
    return "layout-high";
  }

  function isMinimalLayout(): boolean {
    return getLayoutMode() === "layout-low";
  }

  function getViewKeyForMode(mode: LayoutMode): ViewKey {
    return LAYOUT_VIEWS[mode];
  }

  function setActiveView(view: ViewKey, options?: { instant?: boolean }): void {
    const instant =
      Boolean(options?.instant) ||
      document.body.classList.contains("measuring-layout");
    const nextView = panelViews.find((node) => node.dataset.view === view);
    const previousView = panelViews.find((node) => node.dataset.view === activeViewKey);

    if (!nextView || view === activeViewKey) {
      panelViews.forEach((node) => {
        const isActive = node.dataset.view === activeViewKey;
        node.classList.toggle("is-active", isActive);
        node.classList.remove("is-leaving");
        node.setAttribute("aria-hidden", String(!isActive));
      });
      return;
    }

    if (panelViewLeaveTimer !== null) {
      window.clearTimeout(panelViewLeaveTimer);
      panelViewLeaveTimer = null;
    }
    if (panelViewEnterFrame !== null) {
      window.cancelAnimationFrame(panelViewEnterFrame);
      panelViewEnterFrame = null;
    }

    if (instant) {
      activeViewKey = view;
      panelViews.forEach((node) => {
        const isActive = node.dataset.view === activeViewKey;
        node.classList.toggle("is-active", isActive);
        node.classList.remove("is-entering");
        node.classList.remove("is-leaving");
        node.setAttribute("aria-hidden", String(!isActive));
      });
      return;
    }

    if (previousView) {
      previousView.classList.remove("is-active");
      previousView.classList.remove("is-entering");
      previousView.classList.add("is-leaving");
      previousView.setAttribute("aria-hidden", "true");
    }

    nextView.classList.remove("is-active");
    nextView.classList.remove("is-leaving");
    nextView.classList.add("is-entering");
    nextView.setAttribute("aria-hidden", "false");
    activeViewKey = view;

    panelViewEnterFrame = window.requestAnimationFrame(() => {
      panelViewEnterFrame = null;
      nextView.classList.remove("is-entering");
      nextView.classList.add("is-active");
    });

    panelViewLeaveTimer = window.setTimeout(() => {
      panelViews.forEach((node) => {
        const isActive = node.dataset.view === activeViewKey;
        node.classList.toggle("is-active", isActive);
        node.classList.remove("is-entering");
        node.classList.remove("is-leaving");
        node.setAttribute("aria-hidden", String(!isActive));
      });
      panelViewLeaveTimer = null;
    }, 180);
  }

  function setLayoutMode(mode: LayoutMode): void {
    LAYOUT_MODES.forEach((name) => {
      document.body.classList.toggle(name, name === mode);
    });
  }

  function formatMinimalAxisValue(axis: Axis, value: number): string {
    if (axis === "H") {
      return String(Math.round(sanitizeAxisValue(axis, value)));
    }

    return sanitizeAxisValue(axis, value).toFixed(2);
  }

  function parseDisplayedAxisValue(axis: Axis, text: string): number {
    return evaluateExpr(text);
  }

  function formatOklch(): string {
    return `oklch(${formatAxisValue("L", state.L)}, ${formatAxisValue("C", state.C)}, ${formatAxisValue(
      "H",
      state.H,
    )})`;
  }

  function formatOklchValueLine(): string {
    return `${formatAxisValue("L", state.L)}, ${formatAxisValue("C", state.C)}, ${formatAxisValue("H", state.H)}`;
  }

  function formatMinimalSwatchOverlay(): string {
    return `oklch(${state.L.toFixed(2)}, ${state.C.toFixed(2)}, ${Math.round(state.H)})`;
  }

  function formatPercent(value: number): string {
    return `${Math.round(value * 100)}%`;
  }

  function rgbToHsv(rgb: Vec3): { h: number; s: number; v: number } {
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;

    let h = 0;
    if (delta !== 0) {
      if (max === r) {
        h = ((g - b) / delta) % 6;
      } else if (max === g) {
        h = (b - r) / delta + 2;
      } else {
        h = (r - g) / delta + 4;
      }
      h *= 60;
      if (h < 0) h += 360;
    }

    const s = max === 0 ? 0 : delta / max;
    return { h: Math.round(h), s, v: max };
  }

  function rgbToHsl(rgb: Vec3): { h: number; s: number; l: number } {
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const l = (max + min) / 2;

    let h = 0;
    if (delta !== 0) {
      if (max === r) {
        h = ((g - b) / delta) % 6;
      } else if (max === g) {
        h = (b - r) / delta + 2;
      } else {
        h = (r - g) / delta + 4;
      }
      h *= 60;
      if (h < 0) h += 360;
    }

    const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
    return { h: Math.round(h), s, l };
  }

  function updateSwatch(): void {
    const colorMath = getColorMath();
    state.hex = colorMath.oklchToHex(state.L, state.C, state.H);
    state.gamut = colorMath.gamutCheck(state.L, state.C, state.H);
    const rgb = colorMath.oklchToSrgb(state.L, state.C, state.H);
    const hsv = rgbToHsv(rgb);
    const hsl = rgbToHsl(rgb);

    document.documentElement.style.setProperty("--slider-thumb-color", state.hex);

    queryAll<HTMLElement>(".current-preview").forEach((preview) => {
      preview.style.backgroundColor = state.hex;
      preview.dataset.oklchOverlay = formatMinimalSwatchOverlay();
      // Adaptive overlay color based on lightness
      const isDark = state.L <= 0.55;
      preview.style.setProperty("--overlay-color", isDark ? "rgba(255,255,255,0.9)" : "rgba(32,27,39,0.9)");
      preview.style.setProperty("--overlay-shadow", isDark
        ? "0 1px 0 rgba(0,0,0,0.3), 0 0 10px rgba(0,0,0,0.2)"
        : "0 1px 0 rgba(255,255,255,0.45), 0 0 10px rgba(255,255,255,0.25)");
    });

    queryAll<HTMLElement>(".swatch-oklch-value").forEach((node) => {
      node.textContent = formatOklchValueLine();
    });

    queryAll<HTMLElement>(".swatch-subhex").forEach((node) => {
      node.textContent = state.hex;
    });

    queryAll<HTMLElement>(".swatch-hsv").forEach((node) => {
      node.textContent = `HSV ${hsv.h} ${formatPercent(hsv.s)} ${formatPercent(hsv.v)}`;
    });

    queryAll<HTMLElement>(".swatch-hsl").forEach((node) => {
      node.textContent = `HSL ${hsl.h} ${formatPercent(hsl.s)} ${formatPercent(hsl.l)}`;
    });

    queryAll<HTMLElement>(".gamut-warning").forEach((node) => {
      node.classList.toggle("show", state.gamut !== "srgb");
      node.textContent = state.gamut === "p3" ? "超出 sRGB" : state.gamut === "out" ? "超出 P3" : "";
    });
  }

  function updateSliderUI(axis: Axis): void {
    const range = RANGES[axis];
    const displayValue = isMinimalLayout() ? formatMinimalAxisValue(axis, state[axis]) : formatAxisValue(axis, state[axis]);

    getSliderCards(axis).forEach((row) => {
      const thumb = query<HTMLElement>(".slider-thumb", row);
      const input = query<HTMLInputElement>(".slider-input", row);

      if (!thumb || !input) {
        return;
      }

      thumb.style.left = `${((state[axis] - range[0]) / (range[1] - range[0])) * 100}%`;
      input.value = displayValue;
    });
  }

  function updateLockButtons(): void {
    AXES.forEach((axis) => {
      queryAll<HTMLButtonElement>(`.slider-lock[data-axis="${axis}"]`).forEach((button) => {
        const isLocked = isAxisLocked(axis);
        const iconEl = button.querySelector<HTMLImageElement>(".icon");
        if (iconEl) {
          iconEl.src = isLocked ? "icons/lock.svg" : "icons/unlock.svg";
          iconEl.alt = isLocked ? "已锁定" : "解锁";
        }
        button.title = `${isLocked ? "取消锁定 " : "锁定 "}${axis}`;
        button.classList.toggle("active", isLocked);
      });
    });
  }

  function updateTopmostButton(isOnTop: boolean): void {
    if (!topmostButton) {
      return;
    }

    topmostButton.classList.toggle("active", isOnTop);
    const iconEl = topmostButton.querySelector<HTMLImageElement>(".icon");
    if (iconEl) {
      iconEl.src = isOnTop ? "icons/pin.svg" : "icons/pin-off.svg";
    }
    topmostButton.title = isOnTop ? "当前已置顶，点击取消置顶" : "当前未置顶，点击开启置顶";
  }

  function syncTopmostState(retries = 5): void {
    void api<boolean>("get_on_top").then((isOnTop) => {
      if (isOnTop === null && retries > 0) {
        setTimeout(() => syncTopmostState(retries - 1), 200);
        return;
      }
      updateTopmostButton(Boolean(isOnTop));
    });
  }

  function refreshUI(): void {
    updateSwatch();

    AXES.forEach((axis) => {
      updateSliderUI(axis);
    });

    updateLockButtons();
    renderSliderGradients();
  }

  function scheduleGradientRender(): void {
    if (gradientRenderFrame !== null) {
      window.cancelAnimationFrame(gradientRenderFrame);
    }

    gradientRenderFrame = window.requestAnimationFrame(() => {
      gradientRenderFrame = null;
      renderSliderGradients();
    });
  }

  function updateSettingsButton(hotkey: string | null | undefined): void {
    if (!settingsButton) {
      return;
    }
    const normalized = (hotkey || "").trim();
    currentPickHotkey = normalized || "";
    const label = normalized ? `设置（当前热键：${normalized}）` : "设置（当前未启用全局热键）";
    settingsButton.title = label;
    settingsButton.setAttribute("aria-label", label);
  }

  function syncPickHotkey(): void {
    void api<string>("get_pick_hotkey").then((hotkey) => {
      updateSettingsButton(hotkey);
    });
  }

  function applyAccentColor(hex: string): void {
    currentAccentColor = hex;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    document.documentElement.style.setProperty("--accent", hex);
    document.documentElement.style.setProperty("--accent-r", String(r));
    document.documentElement.style.setProperty("--accent-g", String(g));
    document.documentElement.style.setProperty("--accent-b", String(b));
    // Adaptive text color based on perceived brightness
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const isLight = lum > 140;
    const textColor = isLight ? "#201b27" : "#ffffff";
    document.documentElement.style.setProperty("--accent-text", textColor);
    document.documentElement.style.setProperty("--accent-icon-filter", isLight ? "none" : "brightness(0) invert(1)");
    // Title color: darken accent if too light against bg
    const titleR = isLight ? Math.round(r * 0.55) : r;
    const titleG = isLight ? Math.round(g * 0.55) : g;
    const titleB = isLight ? Math.round(b * 0.55) : b;
    const titleColor = `#${titleR.toString(16).padStart(2, "0")}${titleG.toString(16).padStart(2, "0")}${titleB.toString(16).padStart(2, "0")}`;
    document.documentElement.style.setProperty("--accent-title", titleColor);
    // Lighter variant
    const lr = Math.min(255, r + 28);
    const lg2 = Math.min(255, g + 27);
    const lb = Math.min(255, b + 4);
    const accent2 = `#${lr.toString(16).padStart(2, "0")}${lg2.toString(16).padStart(2, "0")}${lb.toString(16).padStart(2, "0")}`;
    document.documentElement.style.setProperty("--accent-2", accent2);
    document.documentElement.style.setProperty("--accent-2-r", String(lr));
    document.documentElement.style.setProperty("--accent-2-g", String(lg2));
    document.documentElement.style.setProperty("--accent-2-b", String(lb));
  }

  function applyDefaultLayout(layoutName: string): void {
    const mode = LAYOUT_MODES.find((m) => m === `layout-${layoutName}`);
    if (!mode) return;
    LAYOUT_MODES.forEach((m) => document.body.classList.toggle(m, m === mode));
    setActiveView(getViewKeyForMode(mode), { instant: true });
    layoutCycleIndex = LAYOUT_CYCLE.indexOf(mode);
    if (layoutNum) {
      layoutNum.textContent = LAYOUT_NUMERALS[mode];
    }
    if (layoutBtn) layoutBtn.classList.add("active");
  }

  function refreshUIDeferred(): void {
    updateSwatch();

    AXES.forEach((axis) => {
      updateSliderUI(axis);
    });

    updateLockButtons();
    scheduleGradientRender();
  }

  function setOKLCH(
    L: number,
    C: number,
    H: number,
    options?: {
      deferGradients?: boolean;
    },
  ): void {
    const deferGradients = Boolean(options?.deferGradients);

    if (!isAxisLocked("L")) {
      state.L = sanitizeAxisValue("L", L);
    }

    if (!isAxisLocked("C")) {
      state.C = sanitizeAxisValue("C", C);
    }

    if (!isAxisLocked("H")) {
      state.H = sanitizeAxisValue("H", H);
    }

    if (deferGradients) {
      refreshUIDeferred();
      return;
    }

    refreshUI();
  }

  window.setOKLCH = setOKLCH;

  window.onScreenPick = (hex: string): void => {
    if (!hex) {
      return;
    }

    const color = getColorMath().hexToOklch(hex);
    runPickTransition(() => {
      setOKLCH(color.L, color.C, color.H);
    });
  };

  function renderSliderGradients(): void {
    AXES.forEach((axis) => {
      getSliderCards(axis).forEach((row) => {
        renderSliderGradient(axis, row);
      });
    });
  }

  function renderSliderGradient(axis: Axis, row: HTMLElement): void {
    const canvas = query<HTMLCanvasElement>(".slider-track canvas", row);
    const track = query<HTMLElement>(".slider-track", row);

    if (!canvas || !track) {
      return;
    }

    const width = track.clientWidth;
    const height = track.clientHeight;

    if (width === 0 || height === 0) {
      return;
    }

    canvas.width = width;
    canvas.height = height;

    const range = RANGES[axis];
    const triples: Vec3[] = [];
    const gamutStates: GamutState[] = [];
    const colorMath = getColorMath();

    for (let i = 0; i <= SLIDER_SAMPLES; i += 1) {
      const value = range[0] + (i / SLIDER_SAMPLES) * (range[1] - range[0]);
      const triple: Vec3 = [
        axis === "L" ? value : state.L,
        axis === "C" ? value : state.C,
        axis === "H" ? value : state.H,
      ];

      triples.push(triple);
      gamutStates.push(colorMath.gamutCheck(triple[0], triple[1], triple[2]));
    }

    updateSliderSnapPoints(axis, gamutStates, range);

    const rgbRows = colorMath.batchPanelOklchToRgb(triples);
    const context = canvas.getContext("2d");

    if (!context) {
      return;
    }

    const imageData = context.createImageData(width, height);
    const { data } = imageData;

    for (let x = 0; x < width; x += 1) {
      const index = Math.min(Math.round((x / width) * SLIDER_SAMPLES), rgbRows.length - 1);
      const rgb = rgbRows[index];

      for (let y = 0; y < height; y += 1) {
        const offset = (y * width + x) * 4;
        data[offset] = Math.round(rgb[0] * 255);
        data[offset + 1] = Math.round(rgb[1] * 255);
        data[offset + 2] = Math.round(rgb[2] * 255);
        data[offset + 3] = 255;
      }
    }

    context.putImageData(imageData, 0, 0);
    renderGamutOverlay(context, width, height, gamutStates);
  }

  // We snap only to transitions between sRGB and non-sRGB segments so users can
  // feel the usable boundary without getting a heavy magnetic drag everywhere.
  function updateSliderSnapPoints(axis: Axis, gamutStates: GamutState[], range: [number, number]): void {
    const snapPoints: SliderSnapPoint[] = [];
    let previousIsSrgb = gamutStates[0] === "srgb";

    for (let i = 1; i < gamutStates.length; i += 1) {
      const isSrgb = gamutStates[i] === "srgb";

      if (isSrgb !== previousIsSrgb) {
        const pct = i / SLIDER_SAMPLES;
        snapPoints.push({
          pct,
          value: sanitizeAxisValue(axis, range[0] + pct * (range[1] - range[0])),
        });
      }

      previousIsSrgb = isSrgb;
    }

    sliderSnapPoints[axis] = snapPoints;
  }

  function applyAxisValue(axis: Axis, value: number): void {
    const sanitized = sanitizeAxisValue(axis, value);
    setOKLCH(
      axis === "L" ? sanitized : state.L,
      axis === "C" ? sanitized : state.C,
      axis === "H" ? sanitized : state.H,
    );
  }

  function getSnappedAxisValue(axis: Axis, value: number, trackWidth: number): number {
    const snapPoints = sliderSnapPoints[axis];
    const range = RANGES[axis];
    const pct = (value - range[0]) / (range[1] - range[0]);
    let best: { distance: number; value: number } | null = null;

    for (const point of snapPoints) {
      const pxDistance = Math.abs(point.pct - pct) * trackWidth;

      if (pxDistance <= SNAP_THRESHOLD_PX && (!best || pxDistance < best.distance)) {
        best = { distance: pxDistance, value: point.value };
      }
    }

    if (best === null) {
      return value;
    }

    return best.value;
  }

  function getAxisStepDelta(axis: Axis, direction: number, event?: KeyboardEvent | WheelEvent): number {
    let step = STEPS[axis];

    if (event?.shiftKey) {
      step *= 0.1;
    }

    if (event?.ctrlKey || event?.metaKey) {
      step *= 10;
    }

    return direction * step;
  }

  // Out-of-gamut pixels are cleared so the slider keeps the same "white gap"
  // language as the reference picker instead of showing mapped colors there.
  function renderGamutOverlay(
    context: CanvasRenderingContext2D,
    width: number,
    height: number,
    gamutStates: GamutState[],
  ): void {
    const boundaries: Array<{ x: number; kind: "srgb" | "p3" }> = [];
    let previousGamut: GamutState | null = null;

    for (let x = 0; x < width; x += 1) {
      const index = Math.min(Math.round((x / width) * SLIDER_SAMPLES), gamutStates.length - 1);
      const gamut = gamutStates[index];
      const isOut = gamut !== "srgb";

      if (gamut !== previousGamut && previousGamut !== null) {
        const kind: "srgb" | "p3" =
          gamut === "srgb" || previousGamut === "srgb" ? "srgb" : "p3";
        boundaries.push({ x, kind });
      }

      previousGamut = gamut;

      if (!isOut) {
        continue;
      }

      context.clearRect(x, 0, 1, height);
    }

    boundaries.forEach(({ x, kind }) => {
      context.beginPath();
      context.moveTo(x + 0.5, 1);
      context.lineTo(x + 0.5, height - 1);
      context.strokeStyle =
        kind === "srgb" ? "rgba(148, 115, 171, 0.72)" : "rgba(215, 124, 152, 0.72)";
      context.lineWidth = 1;
      context.setLineDash([3, 3]);
      context.stroke();
      context.setLineDash([]);
    });
  }

  function bindSliderInteractions(): void {
    AXES.forEach((axis) => {
      getSliderCards(axis).forEach((row) => {
        const track = query<HTMLElement>(".slider-track", row);
        const input = query<HTMLInputElement>(".slider-input", row);

        if (!track || !input) {
          return;
        }

        track.addEventListener("dragstart", (event: DragEvent) => {
          event.preventDefault();
        });

        track.addEventListener("selectstart", (event: Event) => {
          event.preventDefault();
        });

        track.addEventListener("contextmenu", (event: MouseEvent) => {
          event.preventDefault();
        });

        track.addEventListener("pointerdown", (event: PointerEvent) => {
          if (event.pointerType === "mouse" && event.button !== 0) {
            return;
          }

          event.stopPropagation();
          event.preventDefault();

          const getClientXPct = (clientX: number): number => {
            const rect = track.getBoundingClientRect();
            return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          };

          const applyFromClientX = (clientX: number): void => {
            const rect = track.getBoundingClientRect();
            const pct = getClientXPct(clientX);
            const range = RANGES[axis];
            const rawValue = range[0] + pct * (range[1] - range[0]);
            const snappedValue = getSnappedAxisValue(axis, rawValue, rect.width);
            applyAxisValue(axis, snappedValue);
          };

          const rect = track.getBoundingClientRect();
          const range = RANGES[axis];
          const currentPct = (state[axis] - range[0]) / (range[1] - range[0]);
          const currentThumbX = currentPct * rect.width;
          const downX = event.clientX - rect.left;
          let isDragging = Math.abs(downX - currentThumbX) <= 16;
          let jumpTimer: number | null = null;

          const clearJumpAnimation = (): void => {
            track.classList.remove("is-jumping");
            if (jumpTimer !== null) {
              window.clearTimeout(jumpTimer);
              jumpTimer = null;
            }
          };

          if (!isDragging) {
            track.classList.add("is-jumping");
            jumpTimer = window.setTimeout(() => {
              track.classList.remove("is-jumping");
              jumpTimer = null;
            }, 220);
          }

          applyFromClientX(event.clientX);

          try {
            track.setPointerCapture(event.pointerId);
          } catch {
            // Some environments may not support pointer capture reliably.
          }

          const onMove = (moveEvent: PointerEvent): void => {
            if (moveEvent.pointerId !== event.pointerId) {
              return;
            }
            const moveX = moveEvent.clientX - rect.left;
            if (!isDragging && Math.abs(moveX - downX) > 3) {
              isDragging = true;
            }
            if (isDragging) {
              clearJumpAnimation();
            }
            applyFromClientX(moveEvent.clientX);
          };

          const onFinish = (finishEvent: PointerEvent): void => {
            if (finishEvent.pointerId !== event.pointerId) {
              return;
            }
            track.removeEventListener("pointermove", onMove);
            track.removeEventListener("pointerup", onFinish);
            track.removeEventListener("pointercancel", onFinish);
            track.removeEventListener("lostpointercapture", onFinish);
            clearJumpAnimation();
            try {
              if (track.hasPointerCapture(event.pointerId)) {
                track.releasePointerCapture(event.pointerId);
              }
            } catch {
              // Ignore environments that do not expose pointer capture state consistently.
            }
          };

          track.addEventListener("pointermove", onMove);
          track.addEventListener("pointerup", onFinish);
          track.addEventListener("pointercancel", onFinish);
          track.addEventListener("lostpointercapture", onFinish);
        });

        input.addEventListener("change", () => {
          try {
            const value = parseDisplayedAxisValue(axis, input.value);
            applyAxisValue(axis, value);
          } catch {
            input.value = isMinimalLayout()
              ? formatMinimalAxisValue(axis, state[axis])
              : formatAxisValue(axis, state[axis]);
          }
        });

        input.addEventListener("keydown", (event: KeyboardEvent) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
            return;
          }

          event.preventDefault();
          const direction = event.key === "ArrowUp" ? 1 : -1;
          const delta = getAxisStepDelta(axis, direction, event);
          applyAxisValue(axis, state[axis] + delta);
        });

        input.addEventListener(
          "wheel",
          (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();

            const direction = event.deltaY < 0 ? 1 : -1;
            const delta = getAxisStepDelta(axis, direction, event);
            applyAxisValue(axis, state[axis] + delta);
          },
          { passive: false },
        );
      });
    });
  }

  function evaluateExpr(expr: string): number {
    const safe = expr.replace(/[^0-9+\-*/.() ]/g, "");
    const evaluator = Function(`"use strict"; return (${safe})`) as () => unknown;
    const result = evaluator();

    if (typeof result !== "number" || Number.isNaN(result)) {
      throw new Error("invalid");
    }

    return result;
  }

  let pickPollTimer: number | null = null;
  let pickPollTimeout: number | null = null;
  let hotkeyPickWatchTimer: number | null = null;
  let pickAnimateTimer: number | null = null;
  let saveWindowSizeTimer: number | null = null;

  function stopPickPolling(): void {
    if (pickPollTimer !== null) {
      window.clearInterval(pickPollTimer);
      pickPollTimer = null;
    }

    if (pickPollTimeout !== null) {
      window.clearTimeout(pickPollTimeout);
      pickPollTimeout = null;
    }
  }

  function runPickTransition(applyChange: () => void): void {
    document.body.classList.add("pick-animating");
    if (pickAnimateTimer !== null) {
      window.clearTimeout(pickAnimateTimer);
      pickAnimateTimer = null;
    }
    applyChange();
    pickAnimateTimer = window.setTimeout(() => {
      document.body.classList.remove("pick-animating");
      pickAnimateTimer = null;
    }, 260);
  }

  function persistWindowSize(): void {
    if (saveWindowSizeTimer !== null) {
      window.clearTimeout(saveWindowSizeTimer);
    }
    saveWindowSizeTimer = window.setTimeout(() => {
      saveWindowSizeTimer = null;
      void api("save_window_size", window.innerWidth, window.innerHeight);
    }, 180);
  }

  function handleViewportResize(): void {
    document.body.classList.toggle("narrow", window.innerWidth <= 265);
    scheduleGradientRender();
    persistWindowSize();
  }

  function beginPickPolling(): void {
    stopPickPolling();
    pickPollTimer = window.setInterval(() => {
      void api<string>("get_pending_pick").then((result) => {
        if (!result) {
          return;
        }

        stopPickPolling();

        if (result === PICK_STATUS.CANCELLED) {
          return;
        }

        if (result === PICK_STATUS.ERROR) {
          alert("屏幕取色启动失败。建议先检查 Pillow、tkinter 与多显示器取色环境。");
          return;
        }

        window.onScreenPick?.(result);
      });
    }, 200);

    pickPollTimeout = window.setTimeout(() => {
      stopPickPolling();
      void api("cancel_screen_pick");
    }, 30000);
  }

  function startPick(): void {
    void api("start_screen_pick").then(() => {
      beginPickPolling();
    });
  }

  function startHotkeyPickWatcher(): void {
    if (hotkeyPickWatchTimer !== null) {
      window.clearInterval(hotkeyPickWatchTimer);
    }
    hotkeyPickWatchTimer = window.setInterval(() => {
      if (pickPollTimer !== null) {
        return;
      }
      void api<boolean>("consume_pick_hotkey_request").then((requested) => {
        if (requested) {
          beginPickPolling();
        }
      });
    }, 150);
  }

  function bindToolbarButtons(): void {
    if (copyButton) {
      copyButton.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();

        const text = formatOklch();
        void api("copy_to_clipboard", text);

        if (copyLabel) {
          copyLabel.textContent = "已复制";
        }

        window.setTimeout(() => {
          if (copyLabel) {
            copyLabel.textContent = "复制 OKLCH";
          }
        }, 1500);
      });
    }

    if (pickButton) {
      pickButton.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();
        startPick();
      });
    }

    // ── settings modal ──────────────────────────────────
    const settingsOverlay = document.getElementById("settings-overlay") as HTMLElement | null;
    const settingsInput = document.getElementById("settings-input") as HTMLInputElement | null;
    const settingsLayout = document.getElementById("settings-layout") as HTMLSelectElement | null;
    const settingsAccent = document.getElementById("settings-accent") as HTMLInputElement | null;
    const settingsSave = document.getElementById("settings-save") as HTMLButtonElement | null;
    const settingsCancel = document.getElementById("settings-cancel") as HTMLButtonElement | null;

    function openSettings(): void {
      if (!settingsOverlay) return;
      if (settingsInput) settingsInput.value = currentPickHotkey || "";
      if (settingsLayout) settingsLayout.value = currentDefaultLayout;
      if (settingsAccent) settingsAccent.value = currentAccentColor;
      settingsOverlay.hidden = false;
      if (settingsInput) settingsInput.focus();
    }

    function closeSettings(): void {
      if (settingsOverlay) settingsOverlay.hidden = true;
    }

    function saveSettings(): void {
      const hotkey = settingsInput?.value.trim() ?? "";
      const layout = settingsLayout?.value ?? "high";
      const accent = settingsAccent?.value ?? currentAccentColor;

      // Save hotkey
      void api<string>("set_pick_hotkey", hotkey)
        .then((applied) => {
          updateSettingsButton(applied);
        })
        .catch((error: unknown) => {
          alert(error instanceof Error ? error.message : "热键设置失败。");
        });

      // Save layout & accent via set_setting
      currentDefaultLayout = layout;
      void api("set_setting", "default_layout", layout);
      void api("set_setting", "accent_color", accent);

      // Apply immediately
      applyAccentColor(accent);

      closeSettings();
    }

    if (settingsButton) {
      settingsButton.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();
        openSettings();
      });
    }
    if (settingsSave) settingsSave.addEventListener("click", saveSettings);
    if (settingsCancel) settingsCancel.addEventListener("click", closeSettings);
    if (settingsOverlay) {
      settingsOverlay.addEventListener("click", (event: MouseEvent) => {
        if (event.target === settingsOverlay) closeSettings();
      });
    }
    if (settingsInput) {
      settingsInput.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Enter") saveSettings();
        if (event.key === "Escape") closeSettings();
      });
    }

    queryAll<HTMLButtonElement>(".slider-lock[data-axis]").forEach((button) => {
      const axis = button.dataset.axis as Axis | undefined;
      if (!axis || !AXES.includes(axis)) {
        return;
      }

      button.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();
        setAxisLocked(axis, !isAxisLocked(axis));
        updateLockButtons();
      });
    });
  }

  function bindWindowControls(): void {
    if (closeButton) {
      closeButton.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();
        void api("close_window");
      });
    }

    if (minButton) {
      minButton.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();
        void api("minimize_window");
      });
    }

    if (topmostButton) {
      topmostButton.addEventListener("click", (event: MouseEvent) => {
        event.stopPropagation();

        void api<boolean>("toggle_on_top").then((isOnTop) => {
          updateTopmostButton(Boolean(isOnTop));
        });
      });
    }
  }

  function bindResizeHandle(): void {
    if (!resizeHandle) {
      return;
    }

    let dragging = false;
    let startX = 0;
    let startW = 0;

    resizeHandle.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      startW = window.innerWidth;
      resizeHandle.setPointerCapture(event.pointerId);
    });

    window.addEventListener("pointermove", (event: PointerEvent) => {
      if (!dragging) return;
      const delta = event.clientX - startX;
      let newW = Math.round(startW + delta);
      newW = Math.max(200, Math.min(500, newW));
      void api("set_window_size", newW, window.innerHeight);
    });

    window.addEventListener("pointerup", () => {
      if (dragging) {
        dragging = false;
        persistWindowSize();
      }
    });
  }

  // inject help tooltip content from <template>
  const helpTmpl = document.getElementById("tmpl-help") as HTMLTemplateElement | null;
  const helpTooltip = document.querySelector(".help-tooltip");
  if (helpTmpl && helpTooltip) {
    helpTooltip.appendChild(helpTmpl.content.cloneNode(true));
  }

  bindSliderInteractions();
  bindToolbarButtons();
  bindWindowControls();
  bindResizeHandle();

  // title-bar drag
  const titleBar = document.querySelector(".title-bar") as HTMLElement | null;
  if (titleBar) {
    titleBar.addEventListener("mousedown", (event: MouseEvent) => {
      // only start drag on left button, not on interactive elements
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (target.closest("button, input, .help-popover")) return;
      void api("start_window_drag");
    });
  }

  window.requestAnimationFrame(() => {
    // Default to high, then load saved preferences
    setLayoutMode("layout-high");
    setActiveView("regular", { instant: true });
    syncTopmostState();
    syncPickHotkey();
    startHotkeyPickWatcher();
    setOKLCH(state.L, state.C, state.H, { deferGradients: true });

    // Load settings; reveal only after layout + accent applied
    void api<string>("get_all_settings").then((raw) => {
      if (raw) {
        try {
          const settings = JSON.parse(raw) as Record<string, string>;
          if (settings["default_layout"]) {
            currentDefaultLayout = settings["default_layout"];
            applyDefaultLayout(settings["default_layout"]);
          }
          if (settings["accent_color"]) {
            applyAccentColor(settings["accent_color"]);
          }
        } catch { /* ignore */ }
      }
      // Now that layout is settled, set correct size
      const mode = getLayoutMode();
      void api("set_window_size", window.innerWidth, LAYOUT_HEIGHTS[mode]);
      // Reveal
      setTimeout(() => {
        document.body.classList.add("app-ready");
      }, 60);
    }).catch(() => {
      // Fallback: reveal with high layout
      void api("set_window_size", window.innerWidth, LAYOUT_HEIGHTS["layout-high"]);
      setTimeout(() => {
        document.body.classList.add("app-ready");
      }, 60);
    });
  });

  // Initial narrow check
  document.body.classList.toggle("narrow", window.innerWidth <= 265);

  // Double-click swatch to toggle title bar; drag window when title hidden
  queryAll<HTMLElement>(".swatch-card").forEach((card) => {
    card.addEventListener("dblclick", (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const titleBar = document.querySelector(".title-bar") as HTMLElement | null;
      if (!titleBar) return;
      const wasCollapsed = titleBar.classList.contains("is-collapsed");
      const titleH = wasCollapsed ? 24 : titleBar.getBoundingClientRect().height;
      titleBar.classList.toggle("is-collapsed");
      document.body.classList.toggle("title-hidden", !wasCollapsed);
      const mode = getLayoutMode();
      setTimeout(() => {
        if (!wasCollapsed) {
          const extra = mode === "layout-low" ? 10 : 0;
          void api("set_window_size", window.innerWidth, window.innerHeight - titleH - extra);
        } else {
          void api("set_window_size", window.innerWidth, LAYOUT_HEIGHTS[mode]);
        }
      }, 150);
    });

  });

  // Drag handle at top (visible when title hidden)
  const dragHandle = document.getElementById("window-drag-handle");
  if (dragHandle) {
    dragHandle.addEventListener("mousedown", (event: MouseEvent) => {
      if (event.button === 0) void api("start_window_drag");
    });
  }

  window.addEventListener("resize", handleViewportResize);

  // ── layout toggle button ──────────────────────────────────
  const LAYOUT_CYCLE: LayoutMode[] = ["layout-low", "layout-mid", "layout-high"];
  const LAYOUT_NUMERALS: Record<string, string> = { "layout-low": "Ⅰ", "layout-mid": "Ⅱ", "layout-high": "Ⅲ" };
  let layoutCycleIndex = 2;
  const layoutBtn = document.getElementById("btn-layout");
  const layoutNum = layoutBtn?.querySelector<HTMLElement>(".layout-num") ?? null;
  if (layoutBtn) {
    layoutBtn.addEventListener("click", () => {
      layoutCycleIndex = (layoutCycleIndex + 1) % LAYOUT_CYCLE.length;
      const mode = LAYOUT_CYCLE[layoutCycleIndex];
      const height = LAYOUT_HEIGHTS[mode];
      LAYOUT_MODES.forEach((m) => document.body.classList.toggle(m, m === mode));
      setActiveView(getViewKeyForMode(mode), { instant: true });
      AXES.forEach((axis) => updateSliderUI(axis));
      scheduleGradientRender();
      if (layoutNum) {
        layoutNum.textContent = LAYOUT_NUMERALS[mode];
      }
      if (layoutBtn) layoutBtn.classList.add("active");
      // Delay resize to avoid jank with CSS transitions
      window.requestAnimationFrame(() => {
        void api("set_window_size", window.innerWidth, height);
      });
    });
  }

  console.log("[oh-my-oklch] ready (TypeScript color runtime)");
})();
