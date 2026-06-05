/* oh-my-oklch — main application logic

   Color math is pure JS (OKLCH.*).  The Python bridge is only
   used for system-level operations: clipboard, screen pick,
   palette I/O, and window control.
*/

(function () {
  "use strict";

  // ====================================================================
  //  State
  // ====================================================================

  var RANGES = { L: [0, 1], C: [0, 0.47], H: [0, 360] };
  var STEPS = { L: 0.001, C: 0.001, H: 0.1 };
  var PRECISIONS = { L: 3, C: 3, H: 1 };
  var SLIDER_SAMPLES = 160;
  var SNAP_THRESHOLD_PX = 6;
  var PICK_STATUS = {
    CANCELLED: "__CANCELLED__",
    ERROR: "__ERROR__",
  };
  var sliderSnapPoints = { L: [], C: [], H: [] };

  var state = {
    L: 0.92,
    C: 0.05,
    H: 320,
    hex: "#F3DCF7",
    gamut: "srgb",
    lockL: false,
    lockC: false,
    lockH: false,
  };

  // ====================================================================
  //  Bridge helper (only for system calls)
  // ====================================================================

  function api(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (window.pywebview && window.pywebview.api) {
      return window.pywebview.api[method].apply(null, args);
    }
    return Promise.resolve(null);
  }

  // ====================================================================
  //  DOM helpers
  // ====================================================================

  var $ = function (sel) { return document.querySelector(sel); };
  var currentPreview = $(".current-preview");
  var swatchHex = $(".swatch-hex");
  var swatchSubhex = $(".swatch-subhex");
  var gamutWarn = $(".gamut-warning");
  var topmostButton = document.getElementById("btn-toggle-topmost");

  function roundToStep(value, step) {
    return Math.round(value / step) * step;
  }

  function clampAxisValue(axis, value) {
    var range = RANGES[axis];
    return Math.max(range[0], Math.min(range[1], value));
  }

  function sanitizeAxisValue(axis, value) {
    var rounded = roundToStep(clampAxisValue(axis, value), STEPS[axis]);
    return parseFloat(rounded.toFixed(PRECISIONS[axis]));
  }

  function formatAxisValue(axis, value) {
    return sanitizeAxisValue(axis, value)
      .toFixed(PRECISIONS[axis])
      .replace(/\.0+$/, "")
      .replace(/(\.\d*?)0+$/, "$1");
  }

  function formatOklch() {
    return "oklch(" +
      formatAxisValue("L", state.L) + " " +
      formatAxisValue("C", state.C) + " " +
      formatAxisValue("H", state.H) + ")";
  }

  // ====================================================================
  //  UI updates (all pure JS, no bridge)
  // ====================================================================

  function updateSwatch() {
    state.hex = OKLCH.oklchToHex(state.L, state.C, state.H);
    state.gamut = OKLCH.gamutCheck(state.L, state.C, state.H);
    document.documentElement.style.setProperty("--slider-thumb-color", state.hex);
    if (currentPreview) currentPreview.style.backgroundColor = state.hex;
    swatchHex.textContent = formatOklch();
    if (swatchSubhex) swatchSubhex.textContent = state.hex;
    gamutWarn.classList.toggle("show", state.gamut !== "srgb");
    gamutWarn.textContent =
      state.gamut === "p3" ? "超出 sRGB (P3)" :
      state.gamut === "out" ? "超出 P3" : "";
  }

  function updateSliderUI(axis) {
    var row = $(".slider-" + axis.toLowerCase());
    if (!row) return;
    var thumb = row.querySelector(".slider-thumb");
    var input = row.querySelector(".slider-input");
    var range = RANGES[axis];
    thumb.style.left = ((state[axis] - range[0]) / (range[1] - range[0])) * 100 + "%";
    input.value = formatAxisValue(axis, state[axis]);
  }

  function updateLockButtons() {
    ["L", "C", "H"].forEach(function (k) {
      var btn = document.getElementById("btn-lock-" + k.toLowerCase());
      if (btn) {
        btn.textContent = state["lock" + k] ? "🔒" : "🔓";
        btn.title = (state["lock" + k] ? "取消锁定 " : "锁定 ") + k;
        btn.classList.toggle("active", state["lock" + k]);
      }
    });
  }

  function updateTopmostButton(isOnTop) {
    if (!topmostButton) return;
    topmostButton.classList.toggle("active", !!isOnTop);
    topmostButton.textContent = isOnTop ? "📌" : "📍";
    topmostButton.title = isOnTop ? "当前已置顶，点击取消置顶" : "当前未置顶，点击开启置顶";
  }

  function syncTopmostState() {
    api("get_on_top").then(function (isOnTop) {
      updateTopmostButton(Boolean(isOnTop));
    });
  }

  function refreshUI() {
    updateSwatch();
    updateSliderUI("L");
    updateSliderUI("C");
    updateSliderUI("H");
    updateLockButtons();
    renderSliderGradients();
  }

  // ====================================================================
  //  Core: set OKLCH (pure JS)
  // ====================================================================

  function setOKLCH(L, C, H) {
    if (!state.lockL) state.L = sanitizeAxisValue("L", L);
    if (!state.lockC) state.C = sanitizeAxisValue("C", C);
    if (!state.lockH) state.H = sanitizeAxisValue("H", H);
    refreshUI();
    if (typeof window.onColorChanged === "function") {
      window.onColorChanged(state.L, state.C, state.H);
    }
  }

  window.setOKLCH = setOKLCH;

  // ====================================================================
  //  Screen pick callback (called from Python)
  // ====================================================================

  window.onScreenPick = function (hex) {
    if (!hex) return;
    var c = OKLCH.hexToOklch(hex);
    setOKLCH(c.L, c.C, c.H);
  };

  // ====================================================================
  //  Slider gradient strips (pure JS)
  // ====================================================================

  function renderSliderGradients() {
    ["L", "C", "H"].forEach(function (axis) { renderSliderGradient(axis); });
  }

  function renderSliderGradient(axis) {
    var row = $(".slider-" + axis.toLowerCase());
    if (!row) return;
    var canvas = row.querySelector(".slider-track canvas");
    var track = row.querySelector(".slider-track");
    if (!canvas || !track) return;

    var W = track.clientWidth, H = track.clientHeight;
    if (W === 0 || H === 0) return;
    canvas.width = W;
    canvas.height = H;

    var range = RANGES[axis];
    var samples = SLIDER_SAMPLES;
    var triples = [];
    var gamutStates = [];
    for (var i = 0; i <= samples; i++) {
      var val = range[0] + (i / samples) * (range[1] - range[0]);
      var triple = [
        axis === "L" ? val : state.L,
        axis === "C" ? val : state.C,
        axis === "H" ? val : state.H,
      ];
      triples.push(triple);
      gamutStates.push(OKLCH.gamutCheck(triple[0], triple[1], triple[2]));
    }
    updateSliderSnapPoints(axis, gamutStates, range, samples);

    var rgbs = OKLCH.batchPanelOklchToRgb(triples);
    var ctx = canvas.getContext("2d");
    var imageData = ctx.createImageData(W, H);
    var data = imageData.data;

    for (var x = 0; x < W; x++) {
      var idx = Math.min(Math.round((x / W) * samples), rgbs.length - 1);
      var rgb = rgbs[idx];
      for (var y = 0; y < H; y++) {
        var off = (y * W + x) * 4;
        data[off] = Math.round(rgb[0] * 255);
        data[off + 1] = Math.round(rgb[1] * 255);
        data[off + 2] = Math.round(rgb[2] * 255);
        data[off + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
    renderGamutOverlay(ctx, W, H, gamutStates, samples);
  }

  function updateSliderSnapPoints(axis, gamutStates, range, samples) {
    var snapPoints = [];
    var previousIsSrgb = gamutStates[0] === "srgb";
    for (var i = 1; i < gamutStates.length; i++) {
      var isSrgb = gamutStates[i] === "srgb";
      if (isSrgb !== previousIsSrgb) {
        var pct = i / samples;
        snapPoints.push({
          pct: pct,
          value: sanitizeAxisValue(axis, range[0] + pct * (range[1] - range[0])),
        });
      }
      previousIsSrgb = isSrgb;
    }
    sliderSnapPoints[axis] = snapPoints;
  }

  function applyAxisValue(axis, value) {
    var sanitized = sanitizeAxisValue(axis, value);
    setOKLCH(
      axis === "L" ? sanitized : state.L,
      axis === "C" ? sanitized : state.C,
      axis === "H" ? sanitized : state.H
    );
  }

  function getSnappedAxisValue(axis, value, trackWidth) {
    var snapPoints = sliderSnapPoints[axis] || [];
    var range = RANGES[axis];
    var pct = (value - range[0]) / (range[1] - range[0]);
    var best = null;

    snapPoints.forEach(function (point) {
      var pxDistance = Math.abs(point.pct - pct) * trackWidth;
      if (pxDistance <= SNAP_THRESHOLD_PX && (!best || pxDistance < best.distance)) {
        best = { distance: pxDistance, value: point.value };
      }
    });

    return best ? best.value : value;
  }

  function getAxisStepDelta(axis, direction, event) {
    var step = STEPS[axis];
    if (event && event.shiftKey) step *= 0.1;
    if (event && (event.ctrlKey || event.metaKey)) step *= 10;
    return direction * step;
  }

  function renderGamutOverlay(ctx, W, H, gamutStates, samples) {
    var boundaryXs = [];
    var previousGamut = null;

    for (var x = 0; x < W; x++) {
      var idx = Math.min(Math.round((x / W) * samples), gamutStates.length - 1);
      var gamut = gamutStates[idx];
      var isOut = gamut !== "srgb";
      var previousIsOut = previousGamut !== null && previousGamut !== "srgb";

      if (gamut !== previousGamut) {
        if (previousGamut !== null && isOut !== previousIsOut) {
          boundaryXs.push(x);
        }
      }

      previousGamut = gamut;
      if (!isOut) continue;

      ctx.clearRect(x, 0, 1, H);
    }

    boundaryXs.forEach(function (x) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 1);
      ctx.lineTo(x + 0.5, H - 1);
      ctx.strokeStyle = "rgba(148, 115, 171, 0.72)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    });
  }

  // ====================================================================
  //  Slider interactions (stopPropagation blocks window drag)
  // ====================================================================

  Object.keys(RANGES).forEach(function (axis) {
    var row = $(".slider-" + axis.toLowerCase());
    if (!row) return;
    var track = row.querySelector(".slider-track");
    var input = row.querySelector(".slider-input");

    track.addEventListener("mousedown", function (e) {
      e.stopPropagation(); // block window drag
      e.preventDefault();
      var rect = track.getBoundingClientRect();
      function onMove(ev) {
        var pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        var range = RANGES[axis];
        var rawVal = range[0] + pct * (range[1] - range[0]);
        var snappedVal = getSnappedAxisValue(axis, rawVal, rect.width);
        applyAxisValue(axis, snappedVal);
      }
      onMove(e);
      function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    input.addEventListener("change", function () {
      try {
        var val = evaluateExpr(input.value);
        applyAxisValue(axis, val);
      } catch (_) { input.value = formatAxisValue(axis, state[axis]); }
    });

    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        var delta = getAxisStepDelta(axis, e.key === "ArrowUp" ? 1 : -1, e);
        applyAxisValue(axis, state[axis] + delta);
      }
    });

    input.addEventListener("wheel", function (e) {
      e.preventDefault();
      e.stopPropagation();
      var direction = e.deltaY < 0 ? 1 : -1;
      var delta = getAxisStepDelta(axis, direction, e);
      applyAxisValue(axis, state[axis] + delta);
    }, { passive: false });
  });

  function evaluateExpr(expr) {
    var safe = expr.replace(/[^0-9+\-*/.() ]/g, "");
    var result = Function('"use strict"; return (' + safe + ")")();
    if (typeof result !== "number" || isNaN(result)) throw new Error("invalid");
    return result;
  }

  // ====================================================================
  //  Toolbar buttons
  // ====================================================================

  document.getElementById("btn-copy").addEventListener("click", function (e) {
    e.stopPropagation();
    var text = formatOklch();
    api("copy_to_clipboard", text);
    var btn = this;
    btn.textContent = "✅ 已复制";
    setTimeout(function () { btn.textContent = "📋 复制 OKLCH"; }, 1500);
  });

  var pickPollTimer = null;
  var pickPollTimeout = null;

  function stopPickPolling() {
    if (pickPollTimer) {
      clearInterval(pickPollTimer);
      pickPollTimer = null;
    }
    if (pickPollTimeout) {
      clearTimeout(pickPollTimeout);
      pickPollTimeout = null;
    }
  }

  function startPick() {
    stopPickPolling();
    api("start_screen_pick").then(function () {
      // Poll for result every 200ms
      pickPollTimer = setInterval(function () {
        api("get_pending_pick").then(function (result) {
          if (!result) return;

          stopPickPolling();

          if (result === PICK_STATUS.CANCELLED) {
            return;
          }

          if (result === PICK_STATUS.ERROR) {
            alert("屏幕取色启动失败。建议先检查 Pillow、tkinter 与多显示器取色环境。");
            return;
          }

          window.onScreenPick(result);
        });
      }, 200);

      // Timeout after 30s
      pickPollTimeout = setTimeout(function () {
        stopPickPolling();
        alert("屏幕取色超时，已自动结束。");
      }, 30000);
    });
  }

  document.getElementById("btn-pick").addEventListener("click", function (e) {
    e.stopPropagation();
    startPick();
  });

  ["L", "C", "H"].forEach(function (k) {
    var btn = document.getElementById("btn-lock-" + k.toLowerCase());
    if (!btn) return;
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      state["lock" + k] = !state["lock" + k];
      updateLockButtons();
    });
  });

  // ====================================================================
  //  Window controls (bridge)
  // ====================================================================

  document.getElementById("btn-close").addEventListener("click", function (e) {
    e.stopPropagation();
    api("close_window");
  });

  document.getElementById("btn-min").addEventListener("click", function (e) {
    e.stopPropagation();
    api("minimize_window");
  });

  if (topmostButton) {
    topmostButton.addEventListener("click", function (e) {
      e.stopPropagation();
      api("toggle_on_top").then(function (isOnTop) {
        updateTopmostButton(Boolean(isOnTop));
      });
    });
  }

  // ====================================================================
  //  Init
  // ====================================================================

  syncTopmostState();
  setOKLCH(state.L, state.C, state.H);

  console.log("[oh-my-oklch] ready (pure JS color math)");
})();
