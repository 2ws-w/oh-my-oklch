"use strict";
/* oh-my-oklch — legacy harmony generator
 *
 * The main UI is now OKLCH-only and no longer exposes a harmony button, but we
 * keep this module typed and safe so it can be restored later without cleanup.
 */
(() => {
    "use strict";
    const schemes = {
        complementary: { label: "互补色", hues: [0, 180] },
        triadic: { label: "三角色", hues: [0, 120, 240] },
        analogous: { label: "邻近色", hues: [0, -30, 30] },
        tetradic: { label: "四角色", hues: [0, 90, 180, 270] },
    };
    let harmonyPanel = null;
    let isOpen = false;
    function createPanel() {
        if (harmonyPanel) {
            return harmonyPanel;
        }
        const panel = document.createElement("div");
        panel.id = "harmony-panel";
        panel.className = "harmony-panel";
        panel.style.display = "none";
        const header = document.createElement("div");
        header.className = "harmony-header";
        header.innerHTML = '<span>🎨 配色方案</span><button class="harmony-close">✕</button>';
        panel.appendChild(header);
        const closeButton = header.querySelector(".harmony-close");
        closeButton?.addEventListener("click", (event) => {
            event.stopPropagation();
            togglePanel();
        });
        const grid = document.createElement("div");
        grid.className = "harmony-grid";
        panel.appendChild(grid);
        document.getElementById("app")?.appendChild(panel);
        harmonyPanel = panel;
        return panel;
    }
    function togglePanel() {
        const panel = createPanel();
        isOpen = !isOpen;
        panel.style.display = isOpen ? "flex" : "none";
        if (isOpen) {
            generateAll();
        }
    }
    function getSliderInputValue(selector, fallback) {
        const input = document.querySelector(selector);
        return input ? parseFloat(input.value) || fallback : fallback;
    }
    function getCurrentState() {
        return {
            L: getSliderInputValue(".slider-l .slider-input", 0.63),
            C: getSliderInputValue(".slider-c .slider-input", 0.17),
            H: getSliderInputValue(".slider-h .slider-input", 280),
        };
    }
    function generateAll() {
        const colorMath = window.OKLCH;
        const panel = createPanel();
        const grid = panel.querySelector(".harmony-grid");
        if (!colorMath || !grid) {
            return;
        }
        grid.innerHTML = "";
        const current = getCurrentState();
        Object.keys(schemes).forEach((key) => {
            const scheme = schemes[key];
            const row = document.createElement("div");
            row.className = "harmony-row";
            const label = document.createElement("span");
            label.className = "harmony-label";
            label.textContent = scheme.label;
            row.appendChild(label);
            const swatches = document.createElement("div");
            swatches.className = "harmony-swatches";
            scheme.hues.forEach((offset) => {
                const hue = (current.H + offset + 360) % 360;
                const hex = colorMath.oklchToHex(current.L, current.C, hue);
                const dot = document.createElement("div");
                dot.className = "harmony-dot";
                dot.style.backgroundColor = hex;
                dot.title = hex;
                dot.addEventListener("click", (event) => {
                    event.stopPropagation();
                    window.setOKLCH?.(current.L, current.C, hue);
                    togglePanel();
                });
                swatches.appendChild(dot);
            });
            row.appendChild(swatches);
            grid.appendChild(row);
        });
    }
    const harmonyButton = document.getElementById("btn-harmony");
    if (harmonyButton) {
        harmonyButton.addEventListener("click", (event) => {
            event.stopPropagation();
            togglePanel();
        });
    }
    console.log("[oh-my-oklch] harmony loaded (TypeScript runtime)");
})();
