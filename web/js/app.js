"use strict";
/* oh-my-oklch — main application logic
 *
 * This file owns the OKLCH state, the three sliders, and all bridge-driven
 * system actions. Color math stays in the browser runtime through window.OKLCH.
 */
(() => {
    "use strict";
    const LAYOUT_MODES = ["layout-full", "layout-compact", "layout-bridge", "layout-minimal"];
    const VIEW_KEYS = ["minimal", "bridge", "regular"];
    const LAYOUT_FIT_SLOP = {
        "layout-full": 24,
        "layout-compact": 64,
        "layout-bridge": 32,
        "layout-minimal": 0,
    };
    const LAYOUT_SAFE_RESERVE = {
        "layout-full": 0,
        "layout-compact": 6,
        "layout-bridge": 14,
        "layout-minimal": 0,
    };
    const MINIMAL_BASE_HEIGHT = 240;
    const BRIDGE_ENTRY_HEIGHT = 312;
    const COMPACT_ENTRY_HEIGHT = 460;
    const FULL_ENTRY_HEIGHT = 580;
    const FULL_READY_HEIGHT = 760;
    const AXES = ["L", "C", "H"];
    const RANGES = { L: [0, 1], C: [0, 0.47], H: [0, 360] };
    const STEPS = { L: 0.001, C: 0.001, H: 0.01 };
    const PRECISIONS = { L: 3, C: 3, H: 2 };
    const LOCK_KEYS = {
        L: "lockL",
        C: "lockC",
        H: "lockH",
    };
    const SLIDER_SAMPLES = 160;
    const SNAP_THRESHOLD_PX = 6;
    const PICK_STATUS = {
        CANCELLED: "__CANCELLED__",
        ERROR: "__ERROR__",
    };
    let gradientRenderFrame = null;
    const sliderSnapPoints = { L: [], C: [], H: [] };
    const state = {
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
    function getColorMath() {
        if (!window.OKLCH) {
            throw new Error("OKLCH runtime is not loaded.");
        }
        return window.OKLCH;
    }
    function api(method, ...args) {
        const bridge = window.pywebview?.api;
        const handler = bridge?.[method];
        if (typeof handler === "function") {
            return handler(...args);
        }
        return Promise.resolve(null);
    }
    function query(selector, parent = document) {
        return parent.querySelector(selector);
    }
    function queryAll(selector, parent = document) {
        return Array.from(parent.querySelectorAll(selector));
    }
    function getSliderCards(axis) {
        return queryAll(`.slider-card[data-axis="${axis}"]`);
    }
    const topmostButton = document.getElementById("btn-toggle-topmost");
    const copyButton = document.getElementById("btn-copy");
    const copyLabel = copyButton?.querySelector(".btn-label") ?? null;
    const pickButton = document.getElementById("btn-pick");
    const settingsButton = document.getElementById("btn-settings");
    const closeButton = document.getElementById("btn-close");
    const minButton = document.getElementById("btn-min");
    const resizeHandle = document.getElementById("window-resize-handle");
    const appRoot = document.getElementById("app");
    const panelStage = query(".panel-stage");
    const panelViews = queryAll(".panel-view");
    let activeViewKey = "regular";
    let panelViewLeaveTimer = null;
    let panelViewEnterFrame = null;
    function roundToStep(value, step) {
        return Math.round(value / step) * step;
    }
    function clamp01(value) {
        return Math.max(0, Math.min(1, value));
    }
    function lerp(start, end, progress) {
        return start + (end - start) * progress;
    }
    function clampAxisValue(axis, value) {
        const range = RANGES[axis];
        return Math.max(range[0], Math.min(range[1], value));
    }
    function isAxisLocked(axis) {
        return state[LOCK_KEYS[axis]];
    }
    function setAxisLocked(axis, value) {
        state[LOCK_KEYS[axis]] = value;
    }
    function sanitizeAxisValue(axis, value) {
        const rounded = roundToStep(clampAxisValue(axis, value), STEPS[axis]);
        return Number(rounded.toFixed(PRECISIONS[axis]));
    }
    function formatAxisValue(axis, value) {
        const formatted = sanitizeAxisValue(axis, value).toFixed(PRECISIONS[axis]);
        if (axis === "H") {
            return formatted;
        }
        return formatted.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
    }
    function getLayoutMode() {
        for (const mode of LAYOUT_MODES) {
            if (document.body.classList.contains(mode)) {
                return mode;
            }
        }
        return "layout-full";
    }
    function isMinimalLayout() {
        return getLayoutMode() === "layout-minimal";
    }
    function getViewKeyForMode(mode) {
        if (mode === "layout-minimal") {
            return "minimal";
        }
        if (mode === "layout-bridge") {
            return "bridge";
        }
        return "regular";
    }
    function setActiveView(view, options) {
        const instant = Boolean(options?.instant) ||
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
    function setLayoutMode(mode) {
        LAYOUT_MODES.forEach((name) => {
            document.body.classList.toggle(name, name === mode);
        });
    }
    function updateMinimalTransitionState(height) {
        const progress = clamp01((height - MINIMAL_BASE_HEIGHT) / Math.max(1, BRIDGE_ENTRY_HEIGHT - MINIMAL_BASE_HEIGHT));
        const eased = 1 - Math.pow(1 - progress, 1.35);
        document.documentElement.style.setProperty("--minimal-grow-progress", eased.toFixed(3));
        document.documentElement.style.setProperty("--minimal-slider-min-height", `${lerp(38, 54, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-slider-padding-y", `${lerp(7, 10, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-slider-padding-x", `${lerp(10, 11, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-track-height", `${lerp(22, 24, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-input-width", `${lerp(42, 46, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-swatch-min-height", `${lerp(42, 66, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-swatch-padding", `${lerp(6, 8, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-preview-height", `${lerp(28, 46, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-preview-radius", `${lerp(10, 12, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-overlay-font-size", `${lerp(10, 11, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--minimal-panel-gap", `${lerp(8, 10, eased).toFixed(2)}px`);
        document.body.classList.remove("minimal-grow");
        document.body.classList.remove("minimal-restored");
    }
    function updateBridgeTransitionState(height) {
        const progress = clamp01((height - BRIDGE_ENTRY_HEIGHT) / Math.max(1, COMPACT_ENTRY_HEIGHT - BRIDGE_ENTRY_HEIGHT));
        const eased = 1 - Math.pow(1 - progress, 1.2);
        document.documentElement.style.setProperty("--bridge-grow-progress", eased.toFixed(3));
        document.documentElement.style.setProperty("--bridge-app-gap", `${lerp(6, 12, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-card-padding", `${lerp(8, 14, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-slider-gap", `${lerp(5, 12, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-slider-row-gap", `${lerp(5, 10, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-slider-min-height", `${lerp(72, 108, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-title-size", `${lerp(10, 12, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-lock-size", `${lerp(20, 24, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-input-width", `${lerp(54, 70, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-input-font-size", `${lerp(9, 11, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-track-height", `${lerp(22, 30, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-swatch-gap", `${lerp(5, 10, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-swatch-min-height", `${lerp(96, 132, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-swatch-padding", `${lerp(8, 14, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-preview-width", `${lerp(78, 108, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-preview-min-height", `${lerp(74, 98, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-preview-radius", `${lerp(12, 16, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-meta-gap", `${lerp(2, 5, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-hex-font-size", `${lerp(10, 12, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--bridge-meta-font-size", `${lerp(9, 10, eased).toFixed(2)}px`);
    }
    function updateFullTransitionState(height) {
        const isFull = getLayoutMode() === "layout-full";
        if (!isFull) {
            document.body.classList.remove("full-lean");
            document.documentElement.style.setProperty("--full-lean-progress", "0");
            document.documentElement.style.setProperty("--full-lean-app-padding", "10px");
            document.documentElement.style.setProperty("--full-lean-app-gap", "10px");
            document.documentElement.style.setProperty("--full-lean-card-padding", "12px");
            document.documentElement.style.setProperty("--full-lean-track-height", "30px");
            document.documentElement.style.setProperty("--full-lean-swatch-gap", "10px");
            document.documentElement.style.setProperty("--full-lean-preview-width", "92px");
            document.documentElement.style.setProperty("--full-lean-preview-min-height", "72px");
            document.documentElement.style.setProperty("--full-lean-preview-radius", "14px");
            document.documentElement.style.setProperty("--full-lean-meta-gap", "4px");
            return;
        }
        const progress = clamp01((height - FULL_ENTRY_HEIGHT) / Math.max(1, FULL_READY_HEIGHT - FULL_ENTRY_HEIGHT));
        const eased = 1 - Math.pow(1 - progress, 1.25);
        document.documentElement.style.setProperty("--full-lean-progress", eased.toFixed(3));
        document.documentElement.style.setProperty("--full-lean-app-padding", `${lerp(10, 11.5, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-app-gap", `${lerp(10, 11, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-card-padding", `${lerp(12, 13.5, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-track-height", `${lerp(30, 33, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-swatch-gap", `${lerp(10, 11, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-preview-width", `${lerp(92, 102, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-preview-min-height", `${lerp(72, 90, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-preview-radius", `${lerp(14, 16, eased).toFixed(2)}px`);
        document.documentElement.style.setProperty("--full-lean-meta-gap", `${lerp(4, 5, eased).toFixed(2)}px`);
        const canShowExpandedFull = height >= FULL_READY_HEIGHT && layoutModeFits("layout-full", height, { forceFullLean: false });
        document.body.classList.toggle("full-lean", !canShowExpandedFull);
    }
    function setAdaptiveFillVars(prefix, sliderExtra, swatchExtra, previewExtra) {
        document.documentElement.style.setProperty(`--${prefix}-slider-fill-extra`, `${Math.max(0, sliderExtra).toFixed(2)}px`);
        document.documentElement.style.setProperty(`--${prefix}-swatch-fill-extra`, `${Math.max(0, swatchExtra).toFixed(2)}px`);
        document.documentElement.style.setProperty(`--${prefix}-preview-fill-extra`, `${Math.max(0, previewExtra).toFixed(2)}px`);
    }
    function resetAdaptiveFillVars() {
        setAdaptiveFillVars("minimal", 0, 0, 0);
        setAdaptiveFillVars("bridge", 0, 0, 0);
    }
    function syncAdaptiveFillSpace() {
        resetAdaptiveFillVars();
        if (!panelStage) {
            return;
        }
        const activeView = panelViews.find((node) => node.dataset.view === activeViewKey);
        const activeGrid = activeView ? query(".panel-grid", activeView) : null;
        if (!activeGrid) {
            return;
        }
        const slack = Math.max(0, panelStage.clientHeight - activeGrid.scrollHeight - 2);
        if (slack <= 0) {
            return;
        }
        const mode = getLayoutMode();
        if (mode === "layout-minimal") {
            const sliderExtra = slack * 0.21;
            const swatchExtra = slack - sliderExtra * 3;
            const previewExtra = swatchExtra * 0.72;
            setAdaptiveFillVars("minimal", sliderExtra, swatchExtra, previewExtra);
            return;
        }
        if (mode === "layout-bridge") {
            const sliderExtra = slack * 0.2;
            const swatchExtra = slack - sliderExtra * 3;
            const previewExtra = swatchExtra * 0.6;
            setAdaptiveFillVars("bridge", sliderExtra, swatchExtra, previewExtra);
            return;
        }
    }
    function formatMinimalAxisValue(axis, value) {
        if (axis === "H") {
            return String(Math.round(sanitizeAxisValue(axis, value)));
        }
        return String(Math.round(sanitizeAxisValue(axis, value) * 100));
    }
    function parseDisplayedAxisValue(axis, text) {
        const numeric = evaluateExpr(text);
        if (!isMinimalLayout()) {
            return numeric;
        }
        if (axis === "H") {
            return numeric;
        }
        return numeric / 100;
    }
    function formatOklch() {
        return `oklch(${formatAxisValue("L", state.L)}, ${formatAxisValue("C", state.C)}, ${formatAxisValue("H", state.H)})`;
    }
    function formatOklchValueLine() {
        return `${formatAxisValue("L", state.L)}, ${formatAxisValue("C", state.C)}, ${formatAxisValue("H", state.H)}`;
    }
    function formatMinimalSwatchOverlay() {
        return `oklch(${Math.round(state.L * 100)}, ${Math.round(state.C * 100)}, ${Math.round(state.H)})`;
    }
    function formatPercent(value) {
        return `${Math.round(value * 100)}%`;
    }
    function rgbToHsv(rgb) {
        const [r, g, b] = rgb;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const delta = max - min;
        let h = 0;
        if (delta !== 0) {
            if (max === r) {
                h = ((g - b) / delta) % 6;
            }
            else if (max === g) {
                h = (b - r) / delta + 2;
            }
            else {
                h = (r - g) / delta + 4;
            }
            h *= 60;
            if (h < 0)
                h += 360;
        }
        const s = max === 0 ? 0 : delta / max;
        return { h: Math.round(h), s, v: max };
    }
    function rgbToHsl(rgb) {
        const [r, g, b] = rgb;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const delta = max - min;
        const l = (max + min) / 2;
        let h = 0;
        if (delta !== 0) {
            if (max === r) {
                h = ((g - b) / delta) % 6;
            }
            else if (max === g) {
                h = (b - r) / delta + 2;
            }
            else {
                h = (r - g) / delta + 4;
            }
            h *= 60;
            if (h < 0)
                h += 360;
        }
        const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
        return { h: Math.round(h), s, l };
    }
    function updateSwatch() {
        const colorMath = getColorMath();
        state.hex = colorMath.oklchToHex(state.L, state.C, state.H);
        state.gamut = colorMath.gamutCheck(state.L, state.C, state.H);
        const rgb = colorMath.oklchToSrgb(state.L, state.C, state.H);
        const hsv = rgbToHsv(rgb);
        const hsl = rgbToHsl(rgb);
        document.documentElement.style.setProperty("--slider-thumb-color", state.hex);
        queryAll(".current-preview").forEach((preview) => {
            preview.style.backgroundColor = state.hex;
            preview.dataset.oklchOverlay = formatMinimalSwatchOverlay();
        });
        queryAll(".swatch-oklch-value").forEach((node) => {
            node.textContent = formatOklchValueLine();
        });
        queryAll(".swatch-subhex").forEach((node) => {
            node.textContent = state.hex;
        });
        queryAll(".swatch-hsv").forEach((node) => {
            node.textContent = `HSV ${hsv.h} ${formatPercent(hsv.s)} ${formatPercent(hsv.v)}`;
        });
        queryAll(".swatch-hsl").forEach((node) => {
            node.textContent = `HSL ${hsl.h} ${formatPercent(hsl.s)} ${formatPercent(hsl.l)}`;
        });
        queryAll(".gamut-warning").forEach((node) => {
            node.classList.toggle("show", state.gamut !== "srgb");
            node.textContent = state.gamut === "p3" ? "超出 sRGB" : state.gamut === "out" ? "超出 P3" : "";
        });
    }
    function updateSliderUI(axis) {
        const range = RANGES[axis];
        const displayValue = isMinimalLayout() ? formatMinimalAxisValue(axis, state[axis]) : formatAxisValue(axis, state[axis]);
        getSliderCards(axis).forEach((row) => {
            const thumb = query(".slider-thumb", row);
            const input = query(".slider-input", row);
            if (!thumb || !input) {
                return;
            }
            thumb.style.left = `${((state[axis] - range[0]) / (range[1] - range[0])) * 100}%`;
            input.value = displayValue;
        });
    }
    function updateLockButtons() {
        AXES.forEach((axis) => {
            queryAll(`.slider-lock[data-axis="${axis}"]`).forEach((button) => {
                const isLocked = isAxisLocked(axis);
                const iconEl = button.querySelector(".icon");
                if (iconEl) {
                    iconEl.src = isLocked ? "icons/lock.svg" : "icons/unlock.svg";
                    iconEl.alt = isLocked ? "已锁定" : "解锁";
                }
                button.title = `${isLocked ? "取消锁定 " : "锁定 "}${axis}`;
                button.classList.toggle("active", isLocked);
            });
        });
    }
    function updateTopmostButton(isOnTop) {
        if (!topmostButton) {
            return;
        }
        topmostButton.classList.toggle("active", isOnTop);
        const iconEl = topmostButton.querySelector(".icon");
        if (iconEl) {
            iconEl.src = isOnTop ? "icons/pin.svg" : "icons/pin-off.svg";
        }
        topmostButton.title = isOnTop ? "当前已置顶，点击取消置顶" : "当前未置顶，点击开启置顶";
    }
    function syncTopmostState(retries = 5) {
        void api("get_on_top").then((isOnTop) => {
            if (isOnTop === null && retries > 0) {
                setTimeout(() => syncTopmostState(retries - 1), 200);
                return;
            }
            updateTopmostButton(Boolean(isOnTop));
        });
    }
    function refreshUI() {
        updateSwatch();
        AXES.forEach((axis) => {
            updateSliderUI(axis);
        });
        updateLockButtons();
        renderSliderGradients();
    }
    function scheduleGradientRender() {
        if (gradientRenderFrame !== null) {
            window.cancelAnimationFrame(gradientRenderFrame);
        }
        gradientRenderFrame = window.requestAnimationFrame(() => {
            gradientRenderFrame = null;
            renderSliderGradients();
        });
    }
    function updateSettingsButton(hotkey) {
        if (!settingsButton) {
            return;
        }
        const normalized = (hotkey || "").trim();
        currentPickHotkey = normalized || "";
        const label = normalized ? `设置（当前热键：${normalized}）` : "设置（当前未启用全局热键）";
        settingsButton.title = label;
        settingsButton.setAttribute("aria-label", label);
    }
    function syncPickHotkey() {
        void api("get_pick_hotkey").then((hotkey) => {
            updateSettingsButton(hotkey);
        });
    }
    function refreshUIDeferred() {
        updateSwatch();
        AXES.forEach((axis) => {
            updateSliderUI(axis);
        });
        updateLockButtons();
        scheduleGradientRender();
    }
    function layoutModeFits(mode, height = window.innerHeight, options) {
        if (!appRoot) {
            return true;
        }
        const previousMode = getLayoutMode();
        const previousView = activeViewKey;
        const previousFullLean = document.body.classList.contains("full-lean");
        document.body.classList.add("measuring-layout");
        setLayoutMode(mode);
        if (mode === "layout-full") {
            const useLean = options?.forceFullLean ?? height < FULL_READY_HEIGHT;
            document.body.classList.toggle("full-lean", useLean);
        }
        else {
            document.body.classList.remove("full-lean");
        }
        setActiveView(getViewKeyForMode(mode), { instant: true });
        const fits = appRoot.scrollHeight + LAYOUT_SAFE_RESERVE[mode] <= height + LAYOUT_FIT_SLOP[mode];
        setLayoutMode(previousMode);
        document.body.classList.toggle("full-lean", previousFullLean);
        setActiveView(previousView, { instant: true });
        document.body.classList.remove("measuring-layout");
        return fits;
    }
    function applyViewportSizing() {
        const height = window.innerHeight;
        const previousMode = getLayoutMode();
        let nextMode;
        updateMinimalTransitionState(height);
        updateBridgeTransitionState(height);
        if (height < BRIDGE_ENTRY_HEIGHT) {
            nextMode = "layout-minimal";
        }
        else if (height < COMPACT_ENTRY_HEIGHT) {
            nextMode = layoutModeFits("layout-bridge") ? "layout-bridge" : "layout-minimal";
        }
        else if (height < FULL_ENTRY_HEIGHT) {
            nextMode = layoutModeFits("layout-compact", height) ? "layout-compact" : "layout-bridge";
        }
        else if (layoutModeFits("layout-full", height, { forceFullLean: true })) {
            nextMode = "layout-full";
        }
        else if (layoutModeFits("layout-compact", height)) {
            nextMode = "layout-compact";
        }
        else if (layoutModeFits("layout-bridge", height)) {
            nextMode = "layout-bridge";
        }
        else {
            nextMode = "layout-minimal";
        }
        setLayoutMode(nextMode);
        updateFullTransitionState(height);
        setActiveView(getViewKeyForMode(nextMode));
        syncAdaptiveFillSpace();
        if (previousMode !== nextMode) {
            AXES.forEach((axis) => {
                updateSliderUI(axis);
            });
        }
    }
    function setOKLCH(L, C, H, options) {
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
    window.onScreenPick = (hex) => {
        if (!hex) {
            return;
        }
        const color = getColorMath().hexToOklch(hex);
        runPickTransition(() => {
            setOKLCH(color.L, color.C, color.H);
        });
    };
    function renderSliderGradients() {
        AXES.forEach((axis) => {
            getSliderCards(axis).forEach((row) => {
                renderSliderGradient(axis, row);
            });
        });
    }
    function renderSliderGradient(axis, row) {
        const canvas = query(".slider-track canvas", row);
        const track = query(".slider-track", row);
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
        const triples = [];
        const gamutStates = [];
        const colorMath = getColorMath();
        for (let i = 0; i <= SLIDER_SAMPLES; i += 1) {
            const value = range[0] + (i / SLIDER_SAMPLES) * (range[1] - range[0]);
            const triple = [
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
    function updateSliderSnapPoints(axis, gamutStates, range) {
        const snapPoints = [];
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
    function applyAxisValue(axis, value) {
        const sanitized = sanitizeAxisValue(axis, value);
        setOKLCH(axis === "L" ? sanitized : state.L, axis === "C" ? sanitized : state.C, axis === "H" ? sanitized : state.H);
    }
    function getSnappedAxisValue(axis, value, trackWidth) {
        const snapPoints = sliderSnapPoints[axis];
        const range = RANGES[axis];
        const pct = (value - range[0]) / (range[1] - range[0]);
        let best = null;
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
    function getAxisStepDelta(axis, direction, event) {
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
    function renderGamutOverlay(context, width, height, gamutStates) {
        const boundaries = [];
        let previousGamut = null;
        for (let x = 0; x < width; x += 1) {
            const index = Math.min(Math.round((x / width) * SLIDER_SAMPLES), gamutStates.length - 1);
            const gamut = gamutStates[index];
            const isOut = gamut !== "srgb";
            if (gamut !== previousGamut && previousGamut !== null) {
                const kind = gamut === "srgb" || previousGamut === "srgb" ? "srgb" : "p3";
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
    function bindSliderInteractions() {
        AXES.forEach((axis) => {
            getSliderCards(axis).forEach((row) => {
                const track = query(".slider-track", row);
                const input = query(".slider-input", row);
                if (!track || !input) {
                    return;
                }
                track.addEventListener("dragstart", (event) => {
                    event.preventDefault();
                });
                track.addEventListener("selectstart", (event) => {
                    event.preventDefault();
                });
                track.addEventListener("contextmenu", (event) => {
                    event.preventDefault();
                });
                track.addEventListener("pointerdown", (event) => {
                    if (event.pointerType === "mouse" && event.button !== 0) {
                        return;
                    }
                    event.stopPropagation();
                    event.preventDefault();
                    const getClientXPct = (clientX) => {
                        const rect = track.getBoundingClientRect();
                        return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                    };
                    const applyFromClientX = (clientX) => {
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
                    let jumpTimer = null;
                    const clearJumpAnimation = () => {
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
                    }
                    catch {
                        // Some environments may not support pointer capture reliably.
                    }
                    const onMove = (moveEvent) => {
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
                    const onFinish = (finishEvent) => {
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
                        }
                        catch {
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
                    }
                    catch {
                        input.value = isMinimalLayout()
                            ? formatMinimalAxisValue(axis, state[axis])
                            : formatAxisValue(axis, state[axis]);
                    }
                });
                input.addEventListener("keydown", (event) => {
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
                        return;
                    }
                    event.preventDefault();
                    const direction = event.key === "ArrowUp" ? 1 : -1;
                    const delta = getAxisStepDelta(axis, direction, event);
                    applyAxisValue(axis, state[axis] + delta);
                });
                input.addEventListener("wheel", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const direction = event.deltaY < 0 ? 1 : -1;
                    const delta = getAxisStepDelta(axis, direction, event);
                    applyAxisValue(axis, state[axis] + delta);
                }, { passive: false });
            });
        });
    }
    function evaluateExpr(expr) {
        const safe = expr.replace(/[^0-9+\-*/.() ]/g, "");
        const evaluator = Function(`"use strict"; return (${safe})`);
        const result = evaluator();
        if (typeof result !== "number" || Number.isNaN(result)) {
            throw new Error("invalid");
        }
        return result;
    }
    let pickPollTimer = null;
    let pickPollTimeout = null;
    let hotkeyPickWatchTimer = null;
    let pickAnimateTimer = null;
    let saveWindowSizeTimer = null;
    let windowResizeFrame = null;
    let layoutResizeClassTimer = null;
    function stopPickPolling() {
        if (pickPollTimer !== null) {
            window.clearInterval(pickPollTimer);
            pickPollTimer = null;
        }
        if (pickPollTimeout !== null) {
            window.clearTimeout(pickPollTimeout);
            pickPollTimeout = null;
        }
    }
    function runPickTransition(applyChange) {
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
    function persistWindowSize() {
        if (saveWindowSizeTimer !== null) {
            window.clearTimeout(saveWindowSizeTimer);
        }
        saveWindowSizeTimer = window.setTimeout(() => {
            saveWindowSizeTimer = null;
            void api("save_window_size", window.innerWidth, window.innerHeight);
        }, 180);
    }
    function handleViewportResize() {
        document.body.classList.add("resizing-layout");
        if (layoutResizeClassTimer !== null) {
            window.clearTimeout(layoutResizeClassTimer);
        }
        layoutResizeClassTimer = window.setTimeout(() => {
            document.body.classList.remove("resizing-layout");
            layoutResizeClassTimer = null;
        }, 140);
        applyViewportSizing();
        if (windowResizeFrame !== null) {
            window.cancelAnimationFrame(windowResizeFrame);
        }
        windowResizeFrame = window.requestAnimationFrame(() => {
            windowResizeFrame = null;
            syncAdaptiveFillSpace();
            scheduleGradientRender();
        });
        persistWindowSize();
    }
    function beginPickPolling() {
        stopPickPolling();
        pickPollTimer = window.setInterval(() => {
            void api("get_pending_pick").then((result) => {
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
    function startPick() {
        void api("start_screen_pick").then(() => {
            beginPickPolling();
        });
    }
    function startHotkeyPickWatcher() {
        if (hotkeyPickWatchTimer !== null) {
            window.clearInterval(hotkeyPickWatchTimer);
        }
        hotkeyPickWatchTimer = window.setInterval(() => {
            if (pickPollTimer !== null) {
                return;
            }
            void api("consume_pick_hotkey_request").then((requested) => {
                if (requested) {
                    beginPickPolling();
                }
            });
        }, 150);
    }
    function bindToolbarButtons() {
        if (copyButton) {
            copyButton.addEventListener("click", (event) => {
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
            pickButton.addEventListener("click", (event) => {
                event.stopPropagation();
                startPick();
            });
        }
        if (settingsButton) {
            settingsButton.addEventListener("click", (event) => {
                event.stopPropagation();
                const input = window.prompt("输入全局取色热键，例如 Ctrl+1、Ctrl+Shift+C。留空可关闭全局热键。", currentPickHotkey || "");
                if (input === null) {
                    return;
                }
                void api("set_pick_hotkey", input)
                    .then((hotkey) => {
                    updateSettingsButton(hotkey);
                })
                    .catch((error) => {
                    const message = error instanceof Error ? error.message : "热键设置失败。";
                    alert(message);
                });
            });
        }
        queryAll(".slider-lock[data-axis]").forEach((button) => {
            const axis = button.dataset.axis;
            if (!axis || !AXES.includes(axis)) {
                return;
            }
            button.addEventListener("click", (event) => {
                event.stopPropagation();
                setAxisLocked(axis, !isAxisLocked(axis));
                updateLockButtons();
            });
        });
    }
    function bindWindowControls() {
        if (closeButton) {
            closeButton.addEventListener("click", (event) => {
                event.stopPropagation();
                void api("close_window");
            });
        }
        if (minButton) {
            minButton.addEventListener("click", (event) => {
                event.stopPropagation();
                void api("minimize_window");
            });
        }
        if (topmostButton) {
            topmostButton.addEventListener("click", (event) => {
                event.stopPropagation();
                void api("toggle_on_top").then((isOnTop) => {
                    updateTopmostButton(Boolean(isOnTop));
                });
            });
        }
    }
    function bindResizeHandle() {
        if (!resizeHandle) {
            return;
        }
        resizeHandle.addEventListener("pointerdown", (event) => {
            if (event.pointerType === "mouse" && event.button !== 0) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            void api("start_window_resize");
        });
    }
    // inject help tooltip content from <template>
    const helpTmpl = document.getElementById("tmpl-help");
    const helpTooltip = document.querySelector(".help-tooltip");
    if (helpTmpl && helpTooltip) {
        helpTooltip.appendChild(helpTmpl.content.cloneNode(true));
    }
    bindSliderInteractions();
    bindToolbarButtons();
    bindWindowControls();
    bindResizeHandle();
    // title-bar drag
    const titleBar = document.querySelector(".title-bar");
    if (titleBar) {
        titleBar.addEventListener("mousedown", (event) => {
            // only start drag on left button, not on interactive elements
            if (event.button !== 0)
                return;
            const target = event.target;
            if (target.closest("button, input, .help-popover"))
                return;
            void api("start_window_drag");
        });
    }
    window.requestAnimationFrame(() => {
        applyViewportSizing();
        syncAdaptiveFillSpace();
        syncTopmostState();
        syncPickHotkey();
        startHotkeyPickWatcher();
        setOKLCH(state.L, state.C, state.H, { deferGradients: true });
        document.body.classList.add("app-ready");
    });
    window.addEventListener("resize", handleViewportResize);
    console.log("[oh-my-oklch] ready (TypeScript color runtime)");
})();
