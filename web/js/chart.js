/* oh-my-oklch — 4-slice canvas charts (optimised)

   Only the chart whose fixed axis changed is re-rendered.
   Renders at ~80 px per chart for speed, scales via nearest-neighbour.
*/

(function () {
  "use strict";

  var C_MAX = 0.37, C_MAX_P3 = 0.47, L_MAX = 1, H_MAX = 360;
  var RENDER_SIZE = 80; // internal render resolution

  var charts = {
    hc: document.querySelector("#chart-hc canvas"),
    hl: document.querySelector("#chart-hl canvas"),
    lc: document.querySelector("#chart-lc canvas"),
  };

  var current = { L: 0.63, C: 0.17, H: 280 };

  // ---- resize ----

  function resizeCanvases() {
    Object.keys(charts).forEach(function (key) {
      var c = charts[key];
      if (!c) return;
      var p = c.parentElement;
      var w = p.clientWidth, h = p.clientHeight;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    });
  }

  // ---- render one chart at low resolution, then scale up ----

  function renderChart(chartType, fixedVal) {
    var canvas = charts[chartType];
    if (!canvas) return;
    var W = canvas.width, H = canvas.height;
    if (W === 0 || H === 0) return;

    var rw = RENDER_SIZE, rh = RENDER_SIZE;

    // Build triples at render resolution
    var triples = [];
    var hc = chartType === "hc", hl = chartType === "hl";

    for (var py = 0; py < rh; py++) {
      for (var px = 0; px < rw; px++) {
        if (hc) {
          triples.push([fixedVal, (1 - py / rh) * C_MAX_P3, (px / rw) * H_MAX]);
        } else if (hl) {
          triples.push([(1 - py / rh) * L_MAX, fixedVal, (px / rw) * H_MAX]);
        } else {
          triples.push([(px / rw) * L_MAX, (1 - py / rh) * C_MAX_P3, fixedVal]);
        }
      }
    }

    var rgbs = OKLCH.batchPanelOklchToRgb(triples);

    // Draw into offscreen canvas at render size
    var off = document.createElement("canvas");
    off.width = rw; off.height = rh;
    var octx = off.getContext("2d");
    var img = octx.createImageData(rw, rh);
    var d = img.data;

    for (var i = 0; i < triples.length; i++) {
      var rgb = rgbs[i];
      var off4 = i * 4;
      d[off4] = Math.round(rgb[0] * 255);
      d[off4 + 1] = Math.round(rgb[1] * 255);
      d[off4 + 2] = Math.round(rgb[2] * 255);
      d[off4 + 3] = 255;
    }
    octx.putImageData(img, 0, 0);

    // Scale up to canvas size (nearest-neighbour for crisp pixels)
    var ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, W, H);

    // Crosshair
    drawCrosshair(ctx, W, H, chartType, fixedVal);

    // Gamut line
    if (hc || chartType === "lc") {
      var y = Math.round((1 - C_MAX / C_MAX_P3) * H);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y);
      ctx.strokeStyle = "rgba(255,100,100,0.4)";
      ctx.lineWidth = 1; ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  function drawCrosshair(ctx, W, H, chartType, fixedVal) {
    var cx, cy;
    if (chartType === "hc") {
      cx = (current.H / H_MAX) * W;
      cy = (1 - current.C / C_MAX_P3) * H;
    } else if (chartType === "hl") {
      cx = (current.H / H_MAX) * W;
      cy = (1 - current.L / L_MAX) * H;
    } else {
      cx = (current.L / L_MAX) * W;
      cy = (1 - current.C / C_MAX_P3) * H;
    }
    ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(248, 244, 251, 0.95)"; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(112, 98, 126, 0.82)"; ctx.lineWidth = 1; ctx.stroke();
  }

  // ---- smart redraw: only the changed chart ----

  function redrawAll() {
    resizeCanvases();
    renderChart("hc", current.L);
    renderChart("hl", current.C);
    renderChart("lc", current.H);
  }

  window.onColorChanged = function (L, C, H) {
    resizeCanvases();
    var lChanged = L !== current.L;
    var cChanged = C !== current.C;
    var hChanged = H !== current.H;
    current.L = L; current.C = C; current.H = H;
    // Re-render chart whose FIXED axis changed, OR re-render
    // the chart being dragged so its crosshair moves (lightweight).
    // We always re-render all 3 — at 80×80 px it's cheap enough.
    renderChart("hc", L);
    renderChart("hl", C);
    renderChart("lc", H);
  };

  // ---- drag → select colour continuously ----

  function pickFromChart(chartType, px, py) {
    px = Math.max(0, Math.min(1, px));
    py = Math.max(0, Math.min(1, py));
    var L = current.L, C = current.C, H = current.H;
    if (chartType === "hc") { H = px * H_MAX; C = (1 - py) * C_MAX_P3; }
    else if (chartType === "hl") { H = px * H_MAX; L = (1 - py) * L_MAX; }
    else { L = px * L_MAX; C = (1 - py) * C_MAX_P3; }
    if (C > C_MAX) C = C_MAX;
    if (typeof window.setOKLCH === "function") window.setOKLCH(L, C, H);
  }

  Object.keys(charts).forEach(function (key) {
    var c = charts[key];
    if (!c) return;

    c.addEventListener("mousedown", function (e) {
      e.stopPropagation();
      e.preventDefault();
      var rect = c.getBoundingClientRect();

      function onMove(ev) {
        var px = (ev.clientX - rect.left) / rect.width;
        var py = (ev.clientY - rect.top) / rect.height;
        pickFromChart(key, px, py);
      }

      onMove(e); // immediate update on click
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      });
    });
  });

  // ---- init ----

  function init() { resizeCanvases(); redrawAll(); }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else { init(); }
  window.addEventListener("resize", function () { resizeCanvases(); redrawAll(); });
  window.redrawCharts = redrawAll;
})();
