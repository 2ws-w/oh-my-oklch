/* oh-my-oklch — pure-JS OKLCH ↔ sRGB color math

   This module replicates the Python bridge pipeline entirely in
   JavaScript so that chart rendering and slider updates never
   cross the JS↔Python boundary.  Only system operations
   (clipboard, screen pick, file I/O) use the bridge.

   Pipeline:
     sRGB → linear sRGB → LMS (M1) → ∛ → OKLab (M2) → OKLCH
     OKLCH → OKLab → M2⁻¹ → ³ → LMS → M1⁻¹ → linear sRGB → sRGB
*/

var OKLCH = (function () {
  "use strict";

  // ---- matrices (standard OKLab) ----

  const M1 = [
    [0.4122214708, 0.5363325363, 0.0514459929],
    [0.2119034982, 0.6806995451, 0.1073969566],
    [0.0883024619, 0.2817188376, 0.6299787005],
  ];

  const M1_inv = (function () {
    // 3×3 inverse computed at module load
    const m = M1;
    const det =
      m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const invDet = 1 / det;
    return [
      [
        (m[1][1] * m[2][2] - m[1][2] * m[2][1]) * invDet,
        (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * invDet,
        (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * invDet,
      ],
      [
        (m[1][2] * m[2][0] - m[1][0] * m[2][2]) * invDet,
        (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * invDet,
        (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * invDet,
      ],
      [
        (m[1][0] * m[2][1] - m[1][1] * m[2][0]) * invDet,
        (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * invDet,
        (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * invDet,
      ],
    ];
  })();

  const M2 = [
    [0.2104542553, 0.793617785, -0.0040720468],
    [1.9779984951, -2.428592205, 0.4505937099],
    [0.0259040371, 0.7827717662, -0.808675766],
  ];

  const M2_inv = (function () {
    const m = M2;
    const det =
      m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const invDet = 1 / det;
    return [
      [
        (m[1][1] * m[2][2] - m[1][2] * m[2][1]) * invDet,
        (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * invDet,
        (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * invDet,
      ],
      [
        (m[1][2] * m[2][0] - m[1][0] * m[2][2]) * invDet,
        (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * invDet,
        (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * invDet,
      ],
      [
        (m[1][0] * m[2][1] - m[1][1] * m[2][0]) * invDet,
        (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * invDet,
        (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * invDet,
      ],
    ];
  })();

  // ---- sRGB gamma ----

  function srgbGamma(c) {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }

  function srgbGammaInv(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  // ---- mat-vec multiply ----

  function matMul3(M, v) {
    return [
      M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
      M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
      M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
    ];
  }

  // ---- oklch → linear sRGB ----

  function oklchToLinear(L, C, H) {
    const Hr = (H * Math.PI) / 180;
    const a = C * Math.cos(Hr);
    const b = C * Math.sin(Hr);
    const oklab = [L, a, b];
    const lmsRoot = matMul3(M2_inv, oklab);
    const lms = [lmsRoot[0] ** 3, lmsRoot[1] ** 3, lmsRoot[2] ** 3];
    return matMul3(M1_inv, lms);
  }

  // ---- oklch → gamma-encoded sRGB (clamped [0,1]) ----

  function oklchToSrgb(L, C, H) {
    const lin = oklchToLinear(L, C, H);
    return [srgbGamma(lin[0]), srgbGamma(lin[1]), srgbGamma(lin[2])];
  }

  // ---- oklch → hex ----

  function oklchToHex(L, C, H) {
    const srgb = oklchToSrgb(L, C, H);
    const clamp = function (v) { return Math.max(0, Math.min(1, v)); };
    const r = Math.round(clamp(srgb[0]) * 255);
    const g = Math.round(clamp(srgb[1]) * 255);
    const b = Math.round(clamp(srgb[2]) * 255);
    return "#" +
      r.toString(16).toUpperCase().padStart(2, "0") +
      g.toString(16).toUpperCase().padStart(2, "0") +
      b.toString(16).toUpperCase().padStart(2, "0");
  }

  // ---- sRGB → oklch ----

  function srgbToOklch(r, g, b) {
    const lin = [srgbGammaInv(r), srgbGammaInv(g), srgbGammaInv(b)];
    const lms = matMul3(M1, lin);
    const lmsRoot = [Math.cbrt(lms[0]), Math.cbrt(lms[1]), Math.cbrt(lms[2])];
    const oklab = matMul3(M2, lmsRoot);
    const L = oklab[0];
    const C = Math.sqrt(oklab[1] ** 2 + oklab[2] ** 2);
    const H = ((Math.atan2(oklab[2], oklab[1]) * 180) / Math.PI + 360) % 360;
    return { L, C, H };
  }

  // ---- hex → oklch ----

  function hexToOklch(hex) {
    const h = hex.replace("#", "");
    const r = parseInt(h.substring(0, 2), 16) / 255;
    const g = parseInt(h.substring(2, 4), 16) / 255;
    const b = parseInt(h.substring(4, 6), 16) / 255;
    return srgbToOklch(r, g, b);
  }

  // ---- gamut check ----

  function gamutCheck(L, C, H) {
    const lin = oklchToLinear(L, C, H);
    const r = lin[0], g = lin[1], b = lin[2];
    if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) {
      return "srgb";
    }
    if (r > -0.1 && r < 1.1 && g > -0.1 && g < 1.1 && b > -0.1 && b < 1.1) {
      return "p3";
    }
    return "out";
  }

  // ---- batch oklch → rgb (for chart rendering) ----

  function batchOklchToRgb(triples) {
    const result = new Array(triples.length);
    for (let i = 0; i < triples.length; i++) {
      const t = triples[i];
      const lin = oklchToLinear(t[0], t[1], t[2]);
      result[i] = [
        Math.max(0, Math.min(1, srgbGamma(lin[0]))),
        Math.max(0, Math.min(1, srgbGamma(lin[1]))),
        Math.max(0, Math.min(1, srgbGamma(lin[2]))),
      ];
    }
    return result;
  }

  // ---- public API ----

  return {
    oklchToHex: oklchToHex,
    oklchToSrgb: oklchToSrgb,
    oklchToLinear: oklchToLinear,
    srgbToOklch: srgbToOklch,
    hexToOklch: hexToOklch,
    gamutCheck: gamutCheck,
    batchOklchToRgb: batchOklchToRgb,
  };
})();
