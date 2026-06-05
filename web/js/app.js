"use strict";
/* oh-my-oklch — main application logic
 *
 * This file owns the OKLCH state, the three sliders, and all bridge-driven
 * system actions. Color math stays in the browser runtime through window.OKLCH.
 */
(() => {
    "use strict";
    const LAYOUT_MODES = ["layout-full", "layout-compact", "layout-minimal"];
    const LAYOUT_FIT_SLOP = {
        "layout-full": 24,
        "layout-compact": 64,
        "layout-minimal": 0,
    };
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
    function getSliderCard(axis) {
        return query(`.slider-${axis.toLowerCase()}`);
    }
    const currentPreview = query(".current-preview");
    const swatchHex = query(".swatch-hex");
    const swatchSubhex = query(".swatch-subhex");
    const swatchHsv = query(".swatch-hsv");
    const swatchHsl = query(".swatch-hsl");
    const gamutWarn = query(".gamut-warning");
    const topmostButton = document.getElementById("btn-toggle-topmost");
    const copyButton = document.getElementById("btn-copy");
    const copyLabel = copyButton?.querySelector(".btn-label") ?? null;
    const pickButton = document.getElementById("btn-pick");
    const settingsButton = document.getElementById("btn-settings");
    const closeButton = document.getElementById("btn-close");
    const minButton = document.getElementById("btn-min");
    const resizeHandle = document.getElementById("window-resize-handle");
    const appRoot = document.getElementById("app");
    function roundToStep(value, step) {
        return Math.round(value / step) * step;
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
    function setLayoutMode(mode) {
        LAYOUT_MODES.forEach((name) => {
            document.body.classList.toggle(name, name === mode);
        });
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
        if (currentPreview) {
            currentPreview.style.backgroundColor = state.hex;
            currentPreview.dataset.oklchOverlay = formatMinimalSwatchOverlay();
        }
        if (swatchHex) {
            swatchHex.textContent = formatOklch();
        }
        if (swatchSubhex) {
            swatchSubhex.textContent = state.hex;
        }
        if (swatchHsv) {
            swatchHsv.textContent = `HSV ${hsv.h} ${formatPercent(hsv.s)} ${formatPercent(hsv.v)}`;
        }
        if (swatchHsl) {
            swatchHsl.textContent = `HSL ${hsl.h} ${formatPercent(hsl.s)} ${formatPercent(hsl.l)}`;
        }
        if (gamutWarn) {
            gamutWarn.classList.toggle("show", state.gamut !== "srgb");
            gamutWarn.textContent =
                state.gamut === "p3" ? "超出 sRGB (P3)" : state.gamut === "out" ? "超出 P3" : "";
        }
    }
    function updateSliderUI(axis) {
        const row = getSliderCard(axis);
        if (!row) {
            return;
        }
        const thumb = query(".slider-thumb", row);
        const input = query(".slider-input", row);
        if (!thumb || !input) {
            return;
        }
        const range = RANGES[axis];
        thumb.style.left = `${((state[axis] - range[0]) / (range[1] - range[0])) * 100}%`;
        input.value = isMinimalLayout() ? formatMinimalAxisValue(axis, state[axis]) : formatAxisValue(axis, state[axis]);
    }
    function updateLockButtons() {
        AXES.forEach((axis) => {
            const button = document.getElementById(`btn-lock-${axis.toLowerCase()}`);
            if (!button) {
                return;
            }
            const isLocked = isAxisLocked(axis);
            const iconEl = button.querySelector(".icon");
            if (iconEl) {
                iconEl.src = isLocked ? "icons/lock.svg" : "icons/unlock.svg";
                iconEl.alt = isLocked ? "已锁定" : "解锁";
            }
            button.title = `${isLocked ? "取消锁定 " : "锁定 "}${axis}`;
            button.classList.toggle("active", isLocked);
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
    function layoutModeFits(mode) {
        if (!appRoot) {
            return true;
        }
        setLayoutMode(mode);
        document.body.classList.add("measuring-layout");
        const fits = appRoot.scrollHeight <= window.innerHeight + LAYOUT_FIT_SLOP[mode];
        document.body.classList.remove("measuring-layout");
        return fits;
    }
    function applyViewportSizing() {
        const previousMode = getLayoutMode();
        const nextMode = LAYOUT_MODES.find((mode) => layoutModeFits(mode)) ?? "layout-minimal";
        setLayoutMode(nextMode);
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
            renderSliderGradient(axis);
        });
    }
    function renderSliderGradient(axis) {
        const row = getSliderCard(axis);
        if (!row) {
            return;
        }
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
        const boundaryXs = [];
        let previousGamut = null;
        for (let x = 0; x < width; x += 1) {
            const index = Math.min(Math.round((x / width) * SLIDER_SAMPLES), gamutStates.length - 1);
            const gamut = gamutStates[index];
            const isOut = gamut !== "srgb";
            const previousIsOut = previousGamut !== null && previousGamut !== "srgb";
            if (gamut !== previousGamut && previousGamut !== null && isOut !== previousIsOut) {
                boundaryXs.push(x);
            }
            previousGamut = gamut;
            if (!isOut) {
                continue;
            }
            context.clearRect(x, 0, 1, height);
        }
        boundaryXs.forEach((x) => {
            context.beginPath();
            context.moveTo(x + 0.5, 1);
            context.lineTo(x + 0.5, height - 1);
            context.strokeStyle = "rgba(148, 115, 171, 0.72)";
            context.lineWidth = 1;
            context.setLineDash([3, 3]);
            context.stroke();
            context.setLineDash([]);
        });
    }
    function bindSliderInteractions() {
        AXES.forEach((axis) => {
            const row = getSliderCard(axis);
            if (!row) {
                return;
            }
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
        applyViewportSizing();
        if (windowResizeFrame !== null) {
            window.cancelAnimationFrame(windowResizeFrame);
        }
        windowResizeFrame = window.requestAnimationFrame(() => {
            windowResizeFrame = null;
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
        AXES.forEach((axis) => {
            const button = document.getElementById(`btn-lock-${axis.toLowerCase()}`);
            if (!button) {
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
        syncTopmostState();
        syncPickHotkey();
        startHotkeyPickWatcher();
        setOKLCH(state.L, state.C, state.H, { deferGradients: true });
        document.body.classList.add("app-ready");
    });
    window.addEventListener("resize", handleViewportResize);
    console.log("[oh-my-oklch] ready (TypeScript color runtime)");
})();
