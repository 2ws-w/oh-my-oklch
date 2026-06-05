"use strict";
/* oh-my-oklch — pure TypeScript OKLCH ↔ sRGB color math
 *
 * The UI calls this runtime directly so slider drags and swatch updates stay
 * local to the WebView. Python only handles system-level features.
 */
(() => {
    "use strict";
    const M1 = [
        [0.4122214708, 0.5363325363, 0.0514459929],
        [0.2119034982, 0.6806995451, 0.1073969566],
        [0.0883024619, 0.2817188376, 0.6299787005],
    ];
    const M2 = [
        [0.2104542553, 0.793617785, -0.0040720468],
        [1.9779984951, -2.428592205, 0.4505937099],
        [0.0259040371, 0.7827717662, -0.808675766],
    ];
    const GAMUT_EPSILON = 1e-6;
    const GAMUT_MAP_STEPS = 12;
    function invert3x3(matrix) {
        const det = matrix[0][0] * (matrix[1][1] * matrix[2][2] - matrix[1][2] * matrix[2][1]) -
            matrix[0][1] * (matrix[1][0] * matrix[2][2] - matrix[1][2] * matrix[2][0]) +
            matrix[0][2] * (matrix[1][0] * matrix[2][1] - matrix[1][1] * matrix[2][0]);
        const invDet = 1 / det;
        return [
            [
                (matrix[1][1] * matrix[2][2] - matrix[1][2] * matrix[2][1]) * invDet,
                (matrix[0][2] * matrix[2][1] - matrix[0][1] * matrix[2][2]) * invDet,
                (matrix[0][1] * matrix[1][2] - matrix[0][2] * matrix[1][1]) * invDet,
            ],
            [
                (matrix[1][2] * matrix[2][0] - matrix[1][0] * matrix[2][2]) * invDet,
                (matrix[0][0] * matrix[2][2] - matrix[0][2] * matrix[2][0]) * invDet,
                (matrix[0][2] * matrix[1][0] - matrix[0][0] * matrix[1][2]) * invDet,
            ],
            [
                (matrix[1][0] * matrix[2][1] - matrix[1][1] * matrix[2][0]) * invDet,
                (matrix[0][1] * matrix[2][0] - matrix[0][0] * matrix[2][1]) * invDet,
                (matrix[0][0] * matrix[1][1] - matrix[0][1] * matrix[1][0]) * invDet,
            ],
        ];
    }
    const M1_INV = invert3x3(M1);
    const M2_INV = invert3x3(M2);
    function srgbGamma(channel) {
        return channel <= 0.0031308
            ? 12.92 * channel
            : 1.055 * Math.pow(channel, 1 / 2.4) - 0.055;
    }
    function srgbGammaInv(channel) {
        return channel <= 0.04045
            ? channel / 12.92
            : Math.pow((channel + 0.055) / 1.055, 2.4);
    }
    function matMul3(matrix, vector) {
        return [
            matrix[0][0] * vector[0] + matrix[0][1] * vector[1] + matrix[0][2] * vector[2],
            matrix[1][0] * vector[0] + matrix[1][1] * vector[1] + matrix[1][2] * vector[2],
            matrix[2][0] * vector[0] + matrix[2][1] * vector[1] + matrix[2][2] * vector[2],
        ];
    }
    function clamp01(value) {
        return Math.max(0, Math.min(1, value));
    }
    function isLinearInSrgbGamut(linearRgb) {
        return (linearRgb[0] >= -GAMUT_EPSILON && linearRgb[0] <= 1 + GAMUT_EPSILON &&
            linearRgb[1] >= -GAMUT_EPSILON && linearRgb[1] <= 1 + GAMUT_EPSILON &&
            linearRgb[2] >= -GAMUT_EPSILON && linearRgb[2] <= 1 + GAMUT_EPSILON);
    }
    function linearToDisplaySrgb(linearRgb) {
        return [
            clamp01(srgbGamma(linearRgb[0])),
            clamp01(srgbGamma(linearRgb[1])),
            clamp01(srgbGamma(linearRgb[2])),
        ];
    }
    function softenPanelBlack(rgb, lightness) {
        const floor = [0.14, 0.12, 0.16];
        const lift = Math.max(0, (0.18 - lightness) / 0.18) * 0.32;
        if (lift <= 0) {
            return rgb;
        }
        return [
            rgb[0] * (1 - lift) + floor[0] * lift,
            rgb[1] * (1 - lift) + floor[1] * lift,
            rgb[2] * (1 - lift) + floor[2] * lift,
        ];
    }
    function oklchToLinear(L, C, H) {
        const hueRadians = (H * Math.PI) / 180;
        const a = C * Math.cos(hueRadians);
        const b = C * Math.sin(hueRadians);
        const oklab = [L, a, b];
        const lmsRoot = matMul3(M2_INV, oklab);
        const lms = [lmsRoot[0] ** 3, lmsRoot[1] ** 3, lmsRoot[2] ** 3];
        return matMul3(M1_INV, lms);
    }
    // When a color falls outside sRGB we back chroma down, instead of hard-clamping
    // each channel. This keeps the rendered result closer to the intended hue/lightness.
    function mapToSrgbGamut(L, C, H) {
        const original = oklchToLinear(L, C, H);
        if (isLinearInSrgbGamut(original)) {
            return { C, lin: original };
        }
        let low = 0;
        let high = C;
        let bestC = 0;
        let bestLinear = oklchToLinear(L, 0, H);
        for (let i = 0; i < GAMUT_MAP_STEPS; i += 1) {
            const mid = (low + high) / 2;
            const linear = oklchToLinear(L, mid, H);
            if (isLinearInSrgbGamut(linear)) {
                low = mid;
                bestC = mid;
                bestLinear = linear;
            }
            else {
                high = mid;
            }
        }
        return { C: bestC, lin: bestLinear };
    }
    function oklchToSrgb(L, C, H) {
        const mapped = mapToSrgbGamut(L, C, H);
        return linearToDisplaySrgb(mapped.lin);
    }
    function oklchToHex(L, C, H) {
        const srgb = oklchToSrgb(L, C, H);
        const r = Math.round(srgb[0] * 255);
        const g = Math.round(srgb[1] * 255);
        const b = Math.round(srgb[2] * 255);
        return `#${r.toString(16).toUpperCase().padStart(2, "0")}${g
            .toString(16)
            .toUpperCase()
            .padStart(2, "0")}${b.toString(16).toUpperCase().padStart(2, "0")}`;
    }
    function srgbToOklch(r, g, b) {
        const linear = [srgbGammaInv(r), srgbGammaInv(g), srgbGammaInv(b)];
        const lms = matMul3(M1, linear);
        const lmsRoot = [Math.cbrt(lms[0]), Math.cbrt(lms[1]), Math.cbrt(lms[2])];
        const oklab = matMul3(M2, lmsRoot);
        return {
            L: oklab[0],
            C: Math.sqrt(oklab[1] ** 2 + oklab[2] ** 2),
            H: ((Math.atan2(oklab[2], oklab[1]) * 180) / Math.PI + 360) % 360,
        };
    }
    function hexToOklch(hex) {
        const normalized = hex.replace("#", "");
        const r = parseInt(normalized.substring(0, 2), 16) / 255;
        const g = parseInt(normalized.substring(2, 4), 16) / 255;
        const b = parseInt(normalized.substring(4, 6), 16) / 255;
        return srgbToOklch(r, g, b);
    }
    function gamutCheck(L, C, H) {
        const linear = oklchToLinear(L, C, H);
        const [r, g, b] = linear;
        if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) {
            return "srgb";
        }
        if (r > -0.1 && r < 1.1 && g > -0.1 && g < 1.1 && b > -0.1 && b < 1.1) {
            return "p3";
        }
        return "out";
    }
    function batchOklchToRgb(triples) {
        const result = new Array(triples.length);
        for (let i = 0; i < triples.length; i += 1) {
            const triple = triples[i];
            const mapped = mapToSrgbGamut(triple[0], triple[1], triple[2]);
            result[i] = linearToDisplaySrgb(mapped.lin);
        }
        return result;
    }
    function batchPanelOklchToRgb(triples) {
        const result = new Array(triples.length);
        for (let i = 0; i < triples.length; i += 1) {
            const triple = triples[i];
            const mapped = mapToSrgbGamut(triple[0], triple[1], triple[2]);
            const rgb = linearToDisplaySrgb(mapped.lin);
            result[i] = softenPanelBlack(rgb, triple[0]);
        }
        return result;
    }
    window.OKLCH = {
        oklchToHex,
        oklchToSrgb,
        oklchToLinear,
        srgbToOklch,
        hexToOklch,
        gamutCheck,
        batchOklchToRgb,
        batchPanelOklchToRgb,
    };
})();
