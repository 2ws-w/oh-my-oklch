"use strict";
/* oh-my-oklch — legacy chart renderer
 *
 * The current UI no longer renders these charts, but the file is kept typed and
 * buildable so the dormant module does not become a syntax sinkhole.
 */
(() => {
    "use strict";
    const C_MAX = 0.37;
    const C_MAX_P3 = 0.47;
    const L_MAX = 1;
    const H_MAX = 360;
    const RENDER_SIZE = 80;
    const charts = {
        hc: document.querySelector("#chart-hc canvas"),
        hl: document.querySelector("#chart-hl canvas"),
        lc: document.querySelector("#chart-lc canvas"),
    };
    const current = { L: 0.63, C: 0.17, H: 280 };
    function getColorMath() {
        return window.OKLCH ?? null;
    }
    function resizeCanvases() {
        Object.keys(charts).forEach((key) => {
            const canvas = charts[key];
            if (!canvas || !canvas.parentElement) {
                return;
            }
            const parent = canvas.parentElement;
            const width = parent.clientWidth;
            const height = parent.clientHeight;
            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
            }
        });
    }
    function renderChart(chartType, fixedValue) {
        const canvas = charts[chartType];
        const colorMath = getColorMath();
        if (!canvas || !colorMath) {
            return;
        }
        const width = canvas.width;
        const height = canvas.height;
        if (width === 0 || height === 0) {
            return;
        }
        const triples = [];
        const isHueChroma = chartType === "hc";
        const isHueLightness = chartType === "hl";
        for (let py = 0; py < RENDER_SIZE; py += 1) {
            for (let px = 0; px < RENDER_SIZE; px += 1) {
                if (isHueChroma) {
                    triples.push([fixedValue, (1 - py / RENDER_SIZE) * C_MAX_P3, (px / RENDER_SIZE) * H_MAX]);
                }
                else if (isHueLightness) {
                    triples.push([(1 - py / RENDER_SIZE) * L_MAX, fixedValue, (px / RENDER_SIZE) * H_MAX]);
                }
                else {
                    triples.push([(px / RENDER_SIZE) * L_MAX, (1 - py / RENDER_SIZE) * C_MAX_P3, fixedValue]);
                }
            }
        }
        const rgbRows = colorMath.batchPanelOklchToRgb(triples);
        const offscreen = document.createElement("canvas");
        offscreen.width = RENDER_SIZE;
        offscreen.height = RENDER_SIZE;
        const offscreenContext = offscreen.getContext("2d");
        if (!offscreenContext) {
            return;
        }
        const imageData = offscreenContext.createImageData(RENDER_SIZE, RENDER_SIZE);
        const { data } = imageData;
        for (let i = 0; i < triples.length; i += 1) {
            const rgb = rgbRows[i];
            const offset = i * 4;
            data[offset] = Math.round(rgb[0] * 255);
            data[offset + 1] = Math.round(rgb[1] * 255);
            data[offset + 2] = Math.round(rgb[2] * 255);
            data[offset + 3] = 255;
        }
        offscreenContext.putImageData(imageData, 0, 0);
        const context = canvas.getContext("2d");
        if (!context) {
            return;
        }
        context.imageSmoothingEnabled = false;
        context.drawImage(offscreen, 0, 0, width, height);
        drawCrosshair(context, width, height, chartType);
        if (isHueChroma || chartType === "lc") {
            const y = Math.round((1 - C_MAX / C_MAX_P3) * height);
            context.beginPath();
            context.moveTo(0, y);
            context.lineTo(width, y);
            context.strokeStyle = "rgba(255,100,100,0.4)";
            context.lineWidth = 1;
            context.setLineDash([4, 4]);
            context.stroke();
            context.setLineDash([]);
        }
    }
    function drawCrosshair(context, width, height, chartType) {
        let cx = 0;
        let cy = 0;
        if (chartType === "hc") {
            cx = (current.H / H_MAX) * width;
            cy = (1 - current.C / C_MAX_P3) * height;
        }
        else if (chartType === "hl") {
            cx = (current.H / H_MAX) * width;
            cy = (1 - current.L / L_MAX) * height;
        }
        else {
            cx = (current.L / L_MAX) * width;
            cy = (1 - current.C / C_MAX_P3) * height;
        }
        context.beginPath();
        context.arc(cx, cy, 4, 0, Math.PI * 2);
        context.strokeStyle = "rgba(248, 244, 251, 0.95)";
        context.lineWidth = 1.5;
        context.stroke();
        context.beginPath();
        context.arc(cx, cy, 5, 0, Math.PI * 2);
        context.strokeStyle = "rgba(112, 98, 126, 0.82)";
        context.lineWidth = 1;
        context.stroke();
    }
    function redrawAll() {
        resizeCanvases();
        renderChart("hc", current.L);
        renderChart("hl", current.C);
        renderChart("lc", current.H);
    }
    window.onColorChanged = (L, C, H) => {
        resizeCanvases();
        current.L = L;
        current.C = C;
        current.H = H;
        renderChart("hc", L);
        renderChart("hl", C);
        renderChart("lc", H);
    };
    function pickFromChart(chartType, px, py) {
        const x = Math.max(0, Math.min(1, px));
        const y = Math.max(0, Math.min(1, py));
        let L = current.L;
        let C = current.C;
        let H = current.H;
        if (chartType === "hc") {
            H = x * H_MAX;
            C = (1 - y) * C_MAX_P3;
        }
        else if (chartType === "hl") {
            H = x * H_MAX;
            L = (1 - y) * L_MAX;
        }
        else {
            L = x * L_MAX;
            C = (1 - y) * C_MAX_P3;
        }
        if (C > C_MAX) {
            C = C_MAX;
        }
        window.setOKLCH?.(L, C, H);
    }
    function bindChartPicking() {
        Object.keys(charts).forEach((key) => {
            const canvas = charts[key];
            if (!canvas) {
                return;
            }
            canvas.addEventListener("mousedown", (event) => {
                event.stopPropagation();
                event.preventDefault();
                const rect = canvas.getBoundingClientRect();
                const onMove = (moveEvent) => {
                    const px = (moveEvent.clientX - rect.left) / rect.width;
                    const py = (moveEvent.clientY - rect.top) / rect.height;
                    pickFromChart(key, px, py);
                };
                const onUp = () => {
                    document.removeEventListener("mousemove", onMove);
                    document.removeEventListener("mouseup", onUp);
                };
                onMove(event);
                document.addEventListener("mousemove", onMove);
                document.addEventListener("mouseup", onUp);
            });
        });
    }
    function init() {
        resizeCanvases();
        redrawAll();
    }
    bindChartPicking();
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    }
    else {
        init();
    }
    window.addEventListener("resize", () => {
        resizeCanvases();
        redrawAll();
    });
    window.redrawCharts = redrawAll;
})();
